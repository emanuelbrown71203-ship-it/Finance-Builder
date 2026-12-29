import { and, desc, eq, gt, gte, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, events, incomeStreamRules, incomeStreams, transactions } from "@/db/schema";
import { addDays } from "@/lib/dates";
import { cleanName } from "@/lib/finance/names";
import { merchantKey } from "@/lib/finance/recurring";
import { incomeByYear, incomeSummary, payerCanFile, payersOf, type IncomeRow } from "@/lib/income";
import type { IncomePayload, StreamDetail } from "@/lib/types";
import type { Ctx } from "./auth";
import { isUsableCategory } from "./categories";
import { takeBack, win } from "./game";
import { HttpError } from "./http";
import { loadNamer } from "./names";
import { eventJoin, streamJoin, txColumns, txView } from "./queries";

/*
 * Streams of income the owner names ("Job", "Content creation"), to see what each one brings in. A deposit
 * carries at most one (`transactions.stream_id`), and giving it one files it as income: that's what a
 * stream is. A payer can be remembered for a stream (`income_stream_rules`, money in only), so the next
 * deposit from them arrives labelled. Every change here is limited to the person's own streams and deposits.
 */

/** The most streams one person keeps. */
export const MAX_STREAMS = 30;
/** The most payers remembered, across all of a person's streams. */
const MAX_PAYERS = 200;
/** The most deposits one label, or its Undo, changes. */
const MAX_LABELLED = 2_000;
/** The most deposits listed inside one stream (its totals always cover every one). */
const MAX_LISTED = 500;
/** How far back "other money in" looks, and how many it shows. */
const OTHER_DAYS = 90;
const OTHER_SHOWN = 20;

const NOT_FOUND = "That income stream wasn’t found.";
const isStreamId = (id: string) => /^s_[0-9a-f]{12}$/.test(id);

type Scope = Pick<Ctx, "db" | "userId">;

/** The stream, only if it's this person's own. */
export async function ownStream(ctx: Scope, id: string): Promise<{ id: string; name: string } | null> {
  if (!isStreamId(id)) return null;
  const [row] = await ctx.db.select({ id: incomeStreams.id, name: incomeStreams.name }).from(incomeStreams).where(and(eq(incomeStreams.id, id), eq(incomeStreams.userId, ctx.userId))).limit(1);
  return row ?? null;
}

const named = (ctx: Scope) => ctx.db.select({ id: incomeStreams.id, name: incomeStreams.name }).from(incomeStreams).where(eq(incomeStreams.userId, ctx.userId));

const newId = () => `s_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
const taken = (name: string) => new HttpError(400, `There’s already a stream called ${name}.`);
const full = () => new HttpError(400, `That’s the most income streams Passbook keeps (${MAX_STREAMS}). Remove one first.`);
/** The database refusing a second stream of the same name (two arriving at once get past the check below). */
function duplicate(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return (e?.code ?? e?.cause?.code) === "23505";
}

/** A tidy name that no other stream of theirs has (ignoring capitals), or a plain refusal. */
function checkedName(input: string, existing: { id: string; name: string }[], id?: string): string {
  const name = input.replace(/\s+/g, " ").trim();
  if (!name || name.length > 40) throw new HttpError(400, "Give it a name of up to 40 letters.");
  if (existing.some((e) => e.id !== id && e.name.toLowerCase() === name.toLowerCase())) throw taken(name);
  return name;
}

/** A deposit counted as income. */
const isIncome = (ctx: Scope) => and(eq(transactions.userId, ctx.userId), eq(transactions.category, "income"), gt(transactions.amount, 0));
const incomeColumns = { id: transactions.id, date: transactions.date, amount: transactions.amount, name: transactions.name, streamId: transactions.streamId };

/** The Income screen: every stream with what it has brought in, who still has no label, and other money in. */
export async function loadIncome(ctx: Ctx): Promise<IncomePayload> {
  const [streams, rows, nameFor, other] = await Promise.all([
    named(ctx),
    ctx.db.select(incomeColumns).from(transactions).where(isIncome(ctx)),
    loadNamer(ctx),
    // Money into a bank account that isn't income or the person's own money moving: a refund, money back.
    ctx.db
      .select(txColumns)
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(events, eventJoin)
      .leftJoin(incomeStreams, streamJoin)
      .where(and(eq(transactions.userId, ctx.userId), gt(transactions.amount, 99), notInArray(transactions.category, ["income", "transfer"]), eq(accounts.type, "depository"), gte(transactions.date, addDays(ctx.today, -OTHER_DAYS))))
      .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
      .limit(OTHER_SHOWN),
  ]);
  const shown = (name: string) => nameFor.base(name, true).name;
  const summary = incomeSummary(rows, streams, ctx.today);
  const ids = new Set(streams.map((s) => s.id));
  const by = new Map<string, IncomeRow[]>();
  const loose: IncomeRow[] = [];
  for (const r of rows) {
    if (r.streamId && ids.has(r.streamId)) by.set(r.streamId, [...(by.get(r.streamId) ?? []), r]);
    else loose.push(r);
  }
  return {
    today: ctx.today,
    months: summary.months,
    total: summary.total,
    streams: summary.streams.map((s) => ({ ...s, payers: [...new Set(payersOf(by.get(s.id) ?? [], shown).map((p) => p.name))] })),
    unlabelled: { ...summary.unlabelled, payers: payersOf(loose, shown).slice(0, 40) },
    other: other.map((r) => txView(r, nameFor)),
  };
}

/** One stream: its totals, each year, who pays it and its deposits. */
export async function loadStream(ctx: Ctx, id: string): Promise<StreamDetail> {
  const stream = await ownStream(ctx, id);
  if (!stream) throw new HttpError(404, NOT_FOUND);
  const mine = and(isIncome(ctx), eq(transactions.streamId, id));
  const [rows, listed, remembered, nameFor] = await Promise.all([
    ctx.db.select(incomeColumns).from(transactions).where(mine),
    ctx.db
      .select(txColumns)
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(events, eventJoin)
      .leftJoin(incomeStreams, streamJoin)
      .where(mine)
      .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
      .limit(MAX_LISTED),
    ctx.db.select({ key: incomeStreamRules.merchantKey }).from(incomeStreamRules).where(and(eq(incomeStreamRules.userId, ctx.userId), eq(incomeStreamRules.streamId, id))),
    loadNamer(ctx),
  ]);
  const keys = new Set(remembered.map((r) => r.key));
  const from = payersOf(rows, (name) => nameFor.base(name, true).name);
  const [totals] = incomeSummary(rows, [stream], ctx.today).streams;
  return {
    ...totals,
    payers: [...new Set(from.map((p) => p.name))],
    byYear: incomeByYear(rows),
    from: from.map((p) => ({ ...p, remembered: p.key !== "" && keys.has(p.key) })),
    transactions: listed.map((r) => txView(r, nameFor)),
  };
}

export async function createStream(ctx: Scope, input: string): Promise<{ id: string; name: string }> {
  const existing = await named(ctx);
  if (existing.length >= MAX_STREAMS) throw full();
  const made = { id: newId(), name: checkedName(input, existing) };
  try {
    await ctx.db.insert(incomeStreams).values({ ...made, userId: ctx.userId });
  } catch (error) {
    throw duplicate(error) ? taken(made.name) : error;
  }
  return made;
}

export async function renameStream(ctx: Scope, id: string, input: string): Promise<{ previous: string }> {
  const existing = await named(ctx);
  const was = existing.find((e) => e.id === id);
  if (!was) throw new HttpError(404, NOT_FOUND);
  const name = checkedName(input, existing, id);
  try {
    await ctx.db.update(incomeStreams).set({ name }).where(and(eq(incomeStreams.id, id), eq(incomeStreams.userId, ctx.userId)));
  } catch (error) {
    throw duplicate(error) ? taken(name) : error;
  }
  return { previous: was.name };
}

const StreamId = z.string().regex(/^s_[0-9a-f]{12}$/);
const TxId = z.string().min(1).max(100);
const PayerKey = z.string().max(200);

/** What removing a stream changed, so Undo can put it, its labels and its remembered payers back (`id` is the one removed). */
export const streamUndoSchema = z.object({ id: StreamId, name: z.string().min(1).max(80), createdAt: z.string().max(40), transactionIds: z.array(TxId).max(5_000), payers: z.array(PayerKey).max(MAX_PAYERS) });
export type StreamUndo = z.infer<typeof streamUndoSchema>;

/** Removes a stream. Its deposits stay income, exactly as they are, only without the label. */
export async function removeStream(ctx: Scope, id: string): Promise<StreamUndo> {
  if (!isStreamId(id)) throw new HttpError(404, NOT_FOUND);
  const [was] = await ctx.db.select({ id: incomeStreams.id, name: incomeStreams.name, createdAt: incomeStreams.createdAt }).from(incomeStreams).where(and(eq(incomeStreams.id, id), eq(incomeStreams.userId, ctx.userId))).limit(1);
  if (!was) throw new HttpError(404, NOT_FOUND);
  return ctx.db.transaction(async (tx) => {
    const unlabelled = await tx.update(transactions).set({ streamId: null }).where(and(eq(transactions.userId, ctx.userId), eq(transactions.streamId, id))).returning({ id: transactions.id });
    const forgotten = await tx.delete(incomeStreamRules).where(and(eq(incomeStreamRules.userId, ctx.userId), eq(incomeStreamRules.streamId, id))).returning({ key: incomeStreamRules.merchantKey });
    await tx.delete(incomeStreams).where(and(eq(incomeStreams.id, id), eq(incomeStreams.userId, ctx.userId)));
    return { id: was.id, name: was.name, createdAt: was.createdAt.toISOString(), transactionIds: unlabelled.map((t) => t.id), payers: forgotten.map((r) => r.key).sort() };
  });
}

/** How many payers the person has remembered, across all their streams. */
async function payerCount(ctx: Scope): Promise<number> {
  const [{ count }] = await ctx.db.select({ count: sql<number>`count(*)::int` }).from(incomeStreamRules).where(eq(incomeStreamRules.userId, ctx.userId));
  return count;
}

/** A payer's key as a stream remembers it, or nothing when what was sent isn't one. */
const payerKey = (key: string) => (key && key.length <= 200 && merchantKey(key) === key ? key : "");

/**
 * Undo of removing a stream: it comes back, with its labels on deposits that have none since and its payers
 * where nothing else remembers them. It comes back under a new id made here, never the one sent in: an id from
 * the request says nothing about whose it is, so someone else's id and one nobody has are answered alike.
 */
export async function restoreStream(ctx: Scope, undo: StreamUndo): Promise<{ id: string; name: string }> {
  const existing = await named(ctx);
  const sameName = (list: { id: string; name: string }[]) => list.find((e) => e.name.toLowerCase() === undo.name.replace(/\s+/g, " ").trim().toLowerCase());
  // Already back (Undo pressed twice), or the person has made one by that name since: that's the stream.
  let stream = sameName(existing) ?? null;
  if (!stream) {
    if (existing.length >= MAX_STREAMS) throw full();
    const made = new Date(undo.createdAt);
    stream = { id: newId(), name: checkedName(undo.name, existing) };
    try {
      await ctx.db.insert(incomeStreams).values({ ...stream, userId: ctx.userId, ...(Number.isNaN(made.getTime()) || made.getTime() > Date.now() ? {} : { createdAt: made }) });
    } catch (error) {
      // The same Undo arriving twice at once: the other one made it.
      const other = duplicate(error) ? sameName(await named(ctx)) : undefined;
      if (!other) throw error;
      stream = other;
    }
  }
  const ids = undo.transactionIds.slice(0, 5000);
  for (let i = 0; i < ids.length; i += 500) {
    // Only money in that is still this person's, and still without a label.
    await ctx.db.update(transactions).set({ streamId: stream.id }).where(and(eq(transactions.userId, ctx.userId), isNull(transactions.streamId), gt(transactions.amount, 0), inArray(transactions.id, ids.slice(i, i + 500))));
  }
  // Only as many payers as there's still room for: an Undo is no way past the limit.
  const room = Math.max(0, MAX_PAYERS - (await payerCount(ctx)));
  const keys = [...new Set(undo.payers.slice(0, MAX_PAYERS).map(payerKey).filter(Boolean))].slice(0, room);
  if (keys.length > 0) {
    // A payer remembered for another stream since keeps that one.
    await ctx.db
      .insert(incomeStreamRules)
      .values(keys.map((key) => ({ id: crypto.randomUUID(), userId: ctx.userId, merchantKey: key, streamId: stream.id })))
      .onConflictDoNothing();
  }
  return stream;
}

const Was = z.object({ streamId: StreamId.nullable(), category: z.string().max(40), locked: z.boolean() });
/** What labelling changed: the stream the deposits went to (null when the label came off), what each had before, and the payer's rule. */
export const labelUndoSchema = z.object({
  streamId: StreamId.nullable(),
  rows: z.array(z.object({ id: TxId, was: Was })).max(MAX_LABELLED),
  rule: z.object({ key: PayerKey, was: StreamId.nullable() }).nullable(),
});
export type LabelUndo = z.infer<typeof labelUndoSchema>;

/**
 * Puts a deposit in a stream (or takes it out, with null). With `every`, every deposit from the same payer goes
 * too and the payer is remembered, so new ones arrive labelled: money in only, so what's paid *to* that company
 * is never touched. A labelled deposit is filed as income, and that's locked so a bank update can't move it.
 */
export async function labelIncome(ctx: Ctx, txId: string, streamId: string | null, every: boolean): Promise<{ labelled: number; undo: LabelUndo }> {
  const columns = { id: transactions.id, name: transactions.name, rawName: transactions.rawName, amount: transactions.amount, customName: transactions.customName, streamId: transactions.streamId, category: transactions.category, locked: transactions.categoryLocked, accountType: accounts.type };
  const mineOnly = and(eq(accounts.id, transactions.accountId), eq(accounts.userId, transactions.userId));
  const [tx] = await ctx.db.select(columns).from(transactions).innerJoin(accounts, mineOnly).where(and(eq(transactions.id, txId), eq(transactions.userId, ctx.userId))).limit(1);
  if (!tx) throw new HttpError(404, "That deposit wasn’t found.");
  if (tx.amount <= 0) throw new HttpError(400, "Only money coming in can go in an income stream.");
  if (streamId !== null && !(await ownStream(ctx, streamId))) throw new HttpError(404, NOT_FOUND);

  const key = every ? merchantKey(tx.name) : "";
  const rows = [tx];
  if (key) {
    const others = await ctx.db.select(columns).from(transactions).innerJoin(accounts, mineOnly).where(and(eq(transactions.userId, ctx.userId), gt(transactions.amount, 0), ne(transactions.id, tx.id)));
    // One the person filed somewhere else themselves (money back from the same company) stays where they put it.
    // And going in, only what a payer can file: never a round-up, a vault move or money back (`payerCanFile`).
    const fits = (t: (typeof others)[number]) => streamId === null || payerCanFile({ amount: t.amount, accountType: t.accountType, category: t.category, name: t.name, bankText: t.rawName ?? "" });
    rows.push(...others.filter((t) => merchantKey(t.name) === key && !(t.locked && t.category !== "income") && fits(t)));
  }
  const [rule] = key ? await ctx.db.select({ streamId: incomeStreamRules.streamId }).from(incomeStreamRules).where(and(eq(incomeStreamRules.userId, ctx.userId), eq(incomeStreamRules.merchantKey, key))).limit(1) : [];
  // Taking a payer out is taking it out of one stream: the one this deposit is in (or the one remembering the
  // payer). Its deposits the person put in another stream, and that stream's rule, are left alone.
  const leaving = streamId === null ? (tx.streamId ?? rule?.streamId ?? null) : null;
  const changing = rows.filter((r) => (streamId === null ? r.streamId !== null && r.streamId === leaving : r.streamId !== streamId || r.category !== "income")).slice(0, MAX_LABELLED);
  const forgets = Boolean(key) && streamId === null && Boolean(rule) && rule?.streamId === leaving;
  if (key && streamId !== null && !rule) {
    if ((await payerCount(ctx)) >= MAX_PAYERS) throw new HttpError(400, "That’s the most payers Passbook remembers. Label just this one, or remove a stream you don’t use.");
  }

  await ctx.db.transaction(async (db) => {
    const set = streamId === null ? { streamId: null } : { streamId, category: "income", categoryLocked: true };
    for (let i = 0; i < changing.length; i += 500) {
      const ids = changing.slice(i, i + 500).map((r) => r.id);
      await db.update(transactions).set(set).where(and(eq(transactions.userId, ctx.userId), gt(transactions.amount, 0), inArray(transactions.id, ids)));
    }
    if (!key) return;
    const mine = and(eq(incomeStreamRules.userId, ctx.userId), eq(incomeStreamRules.merchantKey, key));
    if (streamId === null) {
      if (forgets) await db.delete(incomeStreamRules).where(mine);
    } else {
      await db
        .insert(incomeStreamRules)
        .values({ id: crypto.randomUUID(), userId: ctx.userId, merchantKey: key, streamId })
        .onConflictDoUpdate({ target: [incomeStreamRules.userId, incomeStreamRules.merchantKey], set: { streamId } });
    }
  });

  // A small win for saying where money came from, once per deposit.
  if (streamId !== null && tx.streamId !== streamId) await win(ctx, "stream", `tx:${tx.id}`, tx.customName ?? cleanName(tx.name));
  return {
    labelled: changing.length,
    // The payer's rule is only part of the Undo when this changed it.
    undo: { streamId, rows: changing.map((r) => ({ id: r.id, was: { streamId: r.streamId, category: r.category, locked: r.locked } })), rule: key && (streamId !== null || forgets) ? { key, was: rule?.streamId ?? null } : null },
  };
}

/** Undo of labelling: each deposit goes back to what it had, and the payer's rule too, unless either has been moved on since. */
export async function restoreLabels(ctx: Ctx, undo: LabelUndo): Promise<void> {
  const own = new Map<string, boolean>();
  const mine = async (id: string | null) => {
    if (id === null) return null;
    if (!own.has(id)) own.set(id, Boolean(await ownStream(ctx, id)));
    return own.get(id) ? id : null;
  };
  // Deposits that go back to the same place move together.
  const groups = new Map<string, { was: LabelUndo["rows"][number]["was"]; ids: string[] }>();
  for (const r of undo.rows.slice(0, MAX_LABELLED)) {
    const sig = `${r.was.streamId}|${r.was.category}|${r.was.locked}`;
    const g = groups.get(sig) ?? { was: r.was, ids: [] };
    g.ids.push(r.id);
    groups.set(sig, g);
  }
  // Only a deposit still as this change left it: in that stream (or still without one), and still income.
  const asLeft = undo.streamId === null ? isNull(transactions.streamId) : and(eq(transactions.streamId, undo.streamId), eq(transactions.category, "income"));
  const unlabelled: string[] = [];
  for (const { was, ids } of groups.values()) {
    const back = await mine(was.streamId);
    // Labelling filed it as income: its earlier category comes back too, if that's still one the person has.
    const category = undo.streamId !== null && (await isUsableCategory(ctx, was.category)) ? { category: was.category, categoryLocked: was.locked } : {};
    for (let i = 0; i < ids.length; i += 500) {
      const done = await ctx.db
        .update(transactions)
        .set({ streamId: back, ...category })
        .where(and(eq(transactions.userId, ctx.userId), gt(transactions.amount, 0), asLeft, inArray(transactions.id, ids.slice(i, i + 500))))
        .returning({ id: transactions.id });
      if (back === null) unlabelled.push(...done.map((d) => d.id));
    }
  }

  const key = undo.rule ? payerKey(undo.rule.key) : "";
  if (undo.rule && key) {
    const where = and(eq(incomeStreamRules.userId, ctx.userId), eq(incomeStreamRules.merchantKey, key));
    const [now] = await ctx.db.select({ streamId: incomeStreamRules.streamId }).from(incomeStreamRules).where(where).limit(1);
    if (undo.streamId === null ? !now : now?.streamId === undo.streamId) {
      const back = await mine(undo.rule.was);
      if (back === null) await ctx.db.delete(incomeStreamRules).where(where);
      else if (now || (await payerCount(ctx)) < MAX_PAYERS) {
        await ctx.db
          .insert(incomeStreamRules)
          .values({ id: crypto.randomUUID(), userId: ctx.userId, merchantKey: key, streamId: back })
          .onConflictDoUpdate({ target: [incomeStreamRules.userId, incomeStreamRules.merchantKey], set: { streamId: back } });
      }
    }
  }
  // Only what this Undo really left without a label gives its win back.
  await takeBack(
    ctx,
    "stream",
    unlabelled.map((id) => `tx:${id}`),
  );
}
