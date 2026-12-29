import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { accounts, events, incomeStreams, transactions } from "@/db/schema";
import { cleanName } from "@/lib/finance/names";
import { WINS } from "@/lib/game/progress";
import type { EventDetail, EventView } from "@/lib/types";
import type { Ctx } from "./auth";
import { takeBack, win } from "./game";
import { HttpError } from "./http";
import { loadNamer } from "./names";
import { eventJoin, streamJoin, txColumns, txView } from "./queries";

/*
 * Events and holidays ("DreamCon", "Christmas") the owner tags purchases with, to see later what each
 * cost. A tag is only a label on the purchase (`transactions.event_id`): budgets, "Free to spend",
 * forecasts and the no-spend week never read it. Every change here is limited to the person's own
 * events and their own purchases.
 */

/** The most events one person keeps. */
export const MAX_EVENTS = 60;
/** The most purchases tagged in one go. */
export const MAX_TAGGED = 200;
/** The most purchases listed inside one event (its totals always cover every one). */
const MAX_LISTED = 500;

const NOT_FOUND = "That event wasn’t found.";
const isEventId = (id: string) => /^e_[0-9a-f]{12}$/.test(id);

type Scope = Pick<Ctx, "db" | "userId">;

/** The event, only if it's this person's own. */
export async function ownEvent(ctx: Scope, id: string): Promise<{ id: string; name: string } | null> {
  if (!isEventId(id)) return null;
  const [row] = await ctx.db.select({ id: events.id, name: events.name }).from(events).where(and(eq(events.id, id), eq(events.userId, ctx.userId))).limit(1);
  return row ?? null;
}

const named = (ctx: Scope) => ctx.db.select({ id: events.id, name: events.name }).from(events).where(eq(events.userId, ctx.userId));

const newId = () => `e_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
const taken = (name: string) => new HttpError(400, `There’s already an event called ${name}.`);
/** The database refusing a second event of the same name (two arriving at once get past the check below). */
function duplicate(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return (e?.code ?? e?.cause?.code) === "23505";
}

/** A tidy name that no other event of theirs has (ignoring capitals), or a plain refusal. */
function checkedName(input: string, existing: { id: string; name: string }[], id?: string): string {
  const name = input.replace(/\s+/g, " ").trim();
  if (!name || name.length > 40) throw new HttpError(400, "Give it a name of up to 40 letters.");
  if (existing.some((e) => e.id !== id && e.name.toLowerCase() === name.toLowerCase())) throw taken(name);
  return name;
}

/** Every event with what it has cost: the latest activity first (a new one with nothing in it yet counts as today's). */
export async function loadEvents(ctx: Scope): Promise<EventView[]> {
  const rows = await ctx.db
    .select({
      id: events.id,
      name: events.name,
      createdAt: events.createdAt,
      total: sql<number>`coalesce(sum(-${transactions.amount}), 0)::float8`,
      count: sql<number>`count(${transactions.id})::int`,
      first: sql<string | null>`min(${transactions.date})`,
      last: sql<string | null>`max(${transactions.date})`,
    })
    .from(events)
    .leftJoin(transactions, and(eq(transactions.eventId, events.id), eq(transactions.userId, ctx.userId)))
    .where(eq(events.userId, ctx.userId))
    .groupBy(events.id, events.name, events.createdAt);
  const when = (r: (typeof rows)[number]) => r.last ?? r.createdAt.toISOString().slice(0, 10);
  return rows
    .sort((a, b) => when(b).localeCompare(when(a)) || b.createdAt.getTime() - a.createdAt.getTime() || a.name.localeCompare(b.name))
    .map((r) => ({ id: r.id, name: r.name, total: Math.round(r.total), count: r.count, first: r.first, last: r.last }));
}

/** One event: its total, the split by category and by year, and its purchases. */
export async function loadEvent(ctx: Ctx, id: string): Promise<EventDetail> {
  const event = await ownEvent(ctx, id);
  if (!event) throw new HttpError(404, NOT_FOUND);
  const mine = and(eq(transactions.userId, ctx.userId), eq(transactions.eventId, id));
  const [all, listed, nameFor] = await Promise.all([
    ctx.db.select({ date: transactions.date, amount: transactions.amount, category: transactions.category }).from(transactions).where(mine),
    ctx.db
      .select(txColumns)
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(events, eventJoin)
      .leftJoin(incomeStreams, streamJoin)
      .where(mine)
      .orderBy(desc(transactions.date), desc(transactions.createdAt), desc(transactions.id))
      .limit(MAX_LISTED),
    loadNamer(ctx),
  ]);
  // Money out counts up; anything tagged that came back (a refund) counts down.
  const groups = (key: (r: (typeof all)[number]) => string) => {
    const by = new Map<string, { total: number; count: number }>();
    for (const r of all) {
      const g = by.get(key(r)) ?? { total: 0, count: 0 };
      by.set(key(r), { total: g.total - r.amount, count: g.count + 1 });
    }
    return [...by].map(([k, g]) => ({ key: k, ...g }));
  };
  const dates = all.map((r) => r.date).sort();
  return {
    id: event.id,
    name: event.name,
    total: all.reduce((sum, r) => sum - r.amount, 0),
    count: all.length,
    first: dates[0] ?? null,
    last: dates[dates.length - 1] ?? null,
    byCategory: groups((r) => r.category)
      .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))
      .map(({ key, ...g }) => ({ category: key, ...g })),
    byYear: groups((r) => r.date.slice(0, 4))
      .sort((a, b) => b.key.localeCompare(a.key))
      .map(({ key, ...g }) => ({ year: key, ...g })),
    transactions: listed.map((r) => txView(r, nameFor)),
  };
}

export async function createEvent(ctx: Scope, input: string): Promise<{ id: string; name: string }> {
  const existing = await named(ctx);
  if (existing.length >= MAX_EVENTS) throw new HttpError(400, `That’s the most events Passbook keeps (${MAX_EVENTS}). Remove one first.`);
  const made = { id: newId(), name: checkedName(input, existing) };
  try {
    await ctx.db.insert(events).values({ ...made, userId: ctx.userId });
  } catch (error) {
    throw duplicate(error) ? taken(made.name) : error;
  }
  return made;
}

export async function renameEvent(ctx: Scope, id: string, input: string): Promise<{ previous: string }> {
  const existing = await named(ctx);
  const was = existing.find((e) => e.id === id);
  if (!was) throw new HttpError(404, NOT_FOUND);
  const name = checkedName(input, existing, id);
  try {
    await ctx.db.update(events).set({ name }).where(and(eq(events.id, id), eq(events.userId, ctx.userId)));
  } catch (error) {
    throw duplicate(error) ? taken(name) : error;
  }
  return { previous: was.name };
}

const EventId = z.string().regex(/^e_[0-9a-f]{12}$/);
/** What removing an event changed, so Undo can put it and its tags back (`id` is the one that was removed). */
export const eventUndoSchema = z.object({ id: EventId, name: z.string().min(1).max(80), createdAt: z.string().max(40), transactionIds: z.array(z.string().max(100)).max(5_000) });
export type EventUndo = z.infer<typeof eventUndoSchema>;

/** Removes an event. Its purchases stay exactly as they are, only without the tag. */
export async function removeEvent(ctx: Scope, id: string): Promise<EventUndo> {
  if (!isEventId(id)) throw new HttpError(404, NOT_FOUND);
  const [was] = await ctx.db.select({ id: events.id, name: events.name, createdAt: events.createdAt }).from(events).where(and(eq(events.id, id), eq(events.userId, ctx.userId))).limit(1);
  if (!was) throw new HttpError(404, NOT_FOUND);
  return ctx.db.transaction(async (tx) => {
    const untagged = await tx.update(transactions).set({ eventId: null }).where(and(eq(transactions.userId, ctx.userId), eq(transactions.eventId, id))).returning({ id: transactions.id });
    await tx.delete(events).where(and(eq(events.id, id), eq(events.userId, ctx.userId)));
    return { id: was.id, name: was.name, createdAt: was.createdAt.toISOString(), transactionIds: untagged.map((t) => t.id) };
  });
}

/**
 * Undo of removing an event: it comes back, and so do its tags on purchases that have none since.
 * It comes back under a new id made here, never the one sent in: an id from the request says nothing about whose
 * it is, so someone else's id and one nobody has are answered alike, and nobody can sit on an id to block an Undo.
 */
export async function restoreEvent(ctx: Scope, undo: EventUndo): Promise<{ id: string; name: string }> {
  const existing = await named(ctx);
  const sameName = (list: { id: string; name: string }[]) => list.find((e) => e.name.toLowerCase() === undo.name.replace(/\s+/g, " ").trim().toLowerCase());
  // Already back (Undo pressed twice), or the person has made one by that name since: that's the event.
  let event = sameName(existing) ?? null;
  if (!event) {
    if (existing.length >= MAX_EVENTS) throw new HttpError(400, `That’s the most events Passbook keeps (${MAX_EVENTS}). Remove one first.`);
    const made = new Date(undo.createdAt);
    event = { id: newId(), name: checkedName(undo.name, existing) };
    try {
      await ctx.db.insert(events).values({ ...event, userId: ctx.userId, ...(Number.isNaN(made.getTime()) || made.getTime() > Date.now() ? {} : { createdAt: made }) });
    } catch (error) {
      // The same Undo arriving twice at once: the other one made it.
      const other = duplicate(error) ? sameName(await named(ctx)) : undefined;
      if (!other) throw error;
      event = other;
    }
  }
  const ids = undo.transactionIds.slice(0, 5000);
  for (let i = 0; i < ids.length; i += 500) {
    // Only rows that are still this person's, and still without a tag.
    await ctx.db.update(transactions).set({ eventId: event.id }).where(and(eq(transactions.userId, ctx.userId), isNull(transactions.eventId), inArray(transactions.id, ids.slice(i, i + 500))));
  }
  return event;
}

/** What tagging many purchases changed: the event they went to, and what each had before. */
export const tagUndoSchema = z.object({ eventId: EventId, rows: z.array(z.object({ id: z.string().max(100), was: EventId.nullable() })).max(MAX_TAGGED) });
export type TagUndo = z.infer<typeof tagUndoSchema>;

/** Tags many purchases with one event. Ones that aren't the person's, or already have this tag, are left alone. */
export async function tagTransactions(ctx: Ctx, eventId: string, ids: string[]): Promise<{ tagged: number; undo: TagUndo }> {
  if (ids.length > MAX_TAGGED) throw new HttpError(400, `Tag up to ${MAX_TAGGED} purchases at a time.`);
  if (!(await ownEvent(ctx, eventId))) throw new HttpError(404, NOT_FOUND);
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return { tagged: 0, undo: { eventId, rows: [] } };
  const rows = await ctx.db
    .select({ id: transactions.id, eventId: transactions.eventId, name: transactions.name, customName: transactions.customName })
    .from(transactions)
    .where(and(eq(transactions.userId, ctx.userId), inArray(transactions.id, wanted)));
  const changing = rows.filter((r) => r.eventId !== eventId);
  if (changing.length > 0) {
    await ctx.db
      .update(transactions)
      .set({ eventId })
      .where(
        and(
          eq(transactions.userId, ctx.userId),
          inArray(
            transactions.id,
            changing.map((r) => r.id),
          ),
        ),
      );
  }
  // Small wins, once per purchase; the day's limit means only the first few can count.
  for (const r of changing.slice(0, WINS.tag.perDay)) await win(ctx, "tag", `tx:${r.id}`, r.customName ?? cleanName(r.name));
  return { tagged: changing.length, undo: { eventId, rows: changing.map((r) => ({ id: r.id, was: r.eventId })) } };
}

/** Undo of tagging many: each goes back to what it had, unless it has been moved on since. */
export async function restoreTags(ctx: Ctx, undo: TagUndo): Promise<void> {
  const rows = undo.rows.slice(0, MAX_TAGGED);
  const before = new Map<string | null, string[]>();
  for (const r of rows) before.set(r.was, [...(before.get(r.was) ?? []), r.id]);
  const untagged: string[] = [];
  for (const [was, ids] of before) {
    // An earlier tag only goes back if that event is still the person's own; otherwise the purchase ends up with none.
    const back = was !== null && (await ownEvent(ctx, was)) ? was : null;
    const done = await ctx.db.update(transactions).set({ eventId: back }).where(and(eq(transactions.userId, ctx.userId), eq(transactions.eventId, undo.eventId), inArray(transactions.id, ids))).returning({ id: transactions.id });
    if (was === null) untagged.push(...done.map((d) => d.id));
  }
  // Only what this Undo really untagged gives its win back: one tagged for something else since keeps it, and so
  // does one that had a tag before (that tag earned it).
  await takeBack(
    ctx,
    "tag",
    untagged.map((id) => `tx:${id}`),
  );
}
