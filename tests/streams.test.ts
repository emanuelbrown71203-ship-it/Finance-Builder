import { and, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb, type DB } from "@/db";
import { accounts, categoryRules, incomeStreamRules, incomeStreams, playerWins, transactions, users } from "@/db/schema";
import { seedDemo } from "@/db/seed";
import { DEMO_USER_ID } from "@/lib/config";
import type { Ctx } from "@/server/auth";
import { updateTransaction } from "@/server/mutations";
import { askNickel } from "@/server/nickel";
import { getBudget, getTransactions } from "@/server/queries";
import { createStream, labelIncome, labelUndoSchema, loadIncome, loadStream, MAX_STREAMS, removeStream, renameStream, restoreLabels, restoreStream, streamUndoSchema, type LabelUndo } from "@/server/streams";

/** Streams of income on the sample household, with made-up payers ("Gigco", "Vidco") added for the test. */
const today = "2026-11-19";
const OTHER = "streams-other";
const IDS = ["stream-test-pay1", "stream-test-pay2", "stream-test-old", "stream-test-misc", "stream-test-pending", "stream-test-vidsub", "stream-test-shop", "stream-test-loose"];
let db: DB;
let ctx: Ctx;
let other: Ctx;
let gigs = "";
let videos = "";
let firstVideoLabel: LabelUndo | null = null;

const tx = (id: string) => db.select().from(transactions).where(eq(transactions.id, id)).then((r) => r[0]);
const wins = () => db.select({ ref: playerWins.ref }).from(playerWins).where(and(eq(playerWins.userId, DEMO_USER_ID), eq(playerWins.kind, "stream")));
const rules = (userId = DEMO_USER_ID) => db.select({ key: incomeStreamRules.merchantKey, streamId: incomeStreamRules.streamId }).from(incomeStreamRules).where(and(eq(incomeStreamRules.userId, userId), like(incomeStreamRules.merchantKey, "stream test%")));
const shown = async (id: string) => (await getTransactions(ctx, { q: "Stream test", limit: 50, offset: 0 })).transactions.find((t) => t.id === id)!;

beforeAll(async () => {
  db = await getDb();
  await seedDemo(db, today, new Date("2026-11-19T20:00:00Z"));
  ctx = { db, userId: DEMO_USER_ID, user: { id: DEMO_USER_ID, name: "Sam", email: "demo@passbook.local" }, today, demo: true };
  const [mine] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, DEMO_USER_ID), eq(accounts.type, "depository"))).limit(1);
  const row = (id: string, date: string, name: string, amount: number, category: string, pending = false) => ({ id, userId: DEMO_USER_ID, accountId: mine.id, date, name: `Stream test ${name}`, amount, category, pending });
  await db.insert(transactions).values([
    row("stream-test-pay1", "2026-11-06", "Gigco", 100_000, "income"),
    row("stream-test-pay2", "2026-10-06", "Gigco", 80_000, "income"),
    row("stream-test-old", "2025-12-12", "Gigco", 70_000, "income"),
    // The bank filed a payout from a company the person also pays under "Everything else".
    row("stream-test-misc", "2026-11-10", "Vidco", 10_058, "other"),
    row("stream-test-pending", "2026-11-18", "Vidco", 5_000, "other", true),
    row("stream-test-vidsub", "2026-11-02", "Vidco", -1_399, "entertainment"),
    row("stream-test-shop", "2026-11-03", "Shop", -2_500, "shopping"),
    row("stream-test-loose", "2026-11-12", "Tipjar", 1_500, "income"),
  ]);
  // Someone else, with a deposit and a stream of their own.
  await db.delete(users).where(eq(users.id, OTHER));
  await db.insert(users).values({ id: OTHER, email: "streams-other@example.com", name: "Riley" });
  await db.insert(accounts).values({ id: "streams-other-acct", userId: OTHER, name: "Checking", institutionName: "Bank", type: "depository" });
  await db.insert(transactions).values({ id: "streams-other-tx", userId: OTHER, accountId: "streams-other-acct", date: "2026-11-05", name: "Stream test Gigco", amount: 9_900, category: "income" });
  other = { db, userId: OTHER, user: { id: OTHER, name: "Riley", email: "streams-other@example.com" }, today, demo: false };
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, OTHER));
  await db.delete(transactions).where(and(eq(transactions.userId, DEMO_USER_ID), inArray(transactions.id, IDS)));
  await db.delete(incomeStreams).where(and(eq(incomeStreams.userId, DEMO_USER_ID), inArray(incomeStreams.name, ["Gig work", "Side gigs test", "Video money", "Twin stream", "Borrowed stream", "Empty stream"])));
  await db.delete(categoryRules).where(and(eq(categoryRules.userId, DEMO_USER_ID), like(categoryRules.merchantKey, "stream test%")));
  await db.delete(playerWins).where(and(eq(playerWins.userId, DEMO_USER_ID), eq(playerWins.kind, "stream")));
});

describe("income streams", () => {
  it("makes a stream with a tidy name, and refuses an empty, long or taken one", async () => {
    const made = await createStream(ctx, "  Gig   work ");
    expect(made.name).toBe("Gig work");
    expect(made.id).toMatch(/^s_[0-9a-f]{12}$/);
    gigs = made.id;
    await expect(createStream(ctx, "   ")).rejects.toThrow(/name/i);
    await expect(createStream(ctx, "x".repeat(41))).rejects.toThrow(/40/);
    await expect(createStream(ctx, "gig WORK")).rejects.toThrow(/already/i);
    // Someone else may use the same name.
    expect((await createStream(other, "Gig work")).name).toBe("Gig work");
  });

  it("keeps at most thirty", async () => {
    const have = (await loadIncome(ctx)).streams.length;
    const made: string[] = [];
    for (let i = have; i < MAX_STREAMS; i++) made.push((await createStream(ctx, `Filler ${i}`)).id);
    await expect(createStream(ctx, "One too many")).rejects.toThrow(/most/i);
    await db.delete(incomeStreams).where(and(eq(incomeStreams.userId, DEMO_USER_ID), inArray(incomeStreams.id, made)));
  });

  it("labels one deposit, shows the label in lists, and counts as a small win once", async () => {
    const done = await labelIncome(ctx, "stream-test-loose", gigs, false);
    expect(done.labelled).toBe(1);
    expect(await tx("stream-test-loose")).toMatchObject({ streamId: gigs, category: "income", categoryLocked: true });
    expect(await shown("stream-test-loose")).toMatchObject({ streamId: gigs, streamName: "Gig work" });
    expect(await shown("stream-test-pay1")).toMatchObject({ streamId: null, streamName: null });
    expect((await wins()).map((w) => w.ref)).toEqual(["tx:stream-test-loose"]);
    // Only this one: nothing is remembered for the payer.
    expect(await rules()).toEqual([]);
    // Taking it off and putting it back earns nothing more.
    await labelIncome(ctx, "stream-test-loose", null, false);
    expect(await tx("stream-test-loose")).toMatchObject({ streamId: null, category: "income" });
    await labelIncome(ctx, "stream-test-loose", gigs, false);
    expect(await wins()).toHaveLength(1);
  });

  it("only labels money coming in, and never with someone else's stream or on someone else's deposit", async () => {
    await expect(labelIncome(ctx, "stream-test-shop", gigs, false)).rejects.toThrow(/coming in/i);
    expect((await tx("stream-test-shop")).streamId).toBeNull();
    const [theirs] = await db.select({ id: incomeStreams.id }).from(incomeStreams).where(eq(incomeStreams.userId, OTHER));
    await expect(labelIncome(ctx, "stream-test-pay1", theirs.id, true)).rejects.toThrow(/found/i);
    await expect(labelIncome(ctx, "streams-other-tx", gigs, true)).rejects.toThrow(/found/i);
    await expect(labelIncome(ctx, "no-such-deposit", gigs, false)).rejects.toThrow(/found/i);
    await expect(loadStream(ctx, theirs.id)).rejects.toThrow(/found/i);
    await expect(renameStream(ctx, theirs.id, "Mine now")).rejects.toThrow(/found/i);
    await expect(removeStream(ctx, theirs.id)).rejects.toThrow(/found/i);
    expect((await tx("streams-other-tx")).streamId).toBeNull();
    expect((await tx("stream-test-pay1")).streamId).toBeNull();
  });

  it("labels every deposit from a payer and remembers the payer, leaving the other person's alone", async () => {
    const done = await labelIncome(ctx, "stream-test-pay1", gigs, true);
    expect(done.labelled).toBe(3);
    for (const id of ["stream-test-pay1", "stream-test-pay2", "stream-test-old"]) expect((await tx(id)).streamId).toBe(gigs);
    expect(await rules()).toEqual([{ key: "stream test gigco", streamId: gigs }]);
    // The same payer name in someone else's Passbook is theirs.
    expect((await tx("streams-other-tx")).streamId).toBeNull();
    expect(await rules(OTHER)).toEqual([]);
    // Doing it again changes nothing.
    expect((await labelIncome(ctx, "stream-test-pay2", gigs, true)).labelled).toBe(0);
  });

  it("files a labelled deposit as income, and never touches what's paid to the same company", async () => {
    const before = (await getBudget(ctx, "2026-11")).plan;
    videos = (await createStream(ctx, "Video money")).id;
    const done = await labelIncome(ctx, "stream-test-misc", videos, true);
    firstVideoLabel = done.undo;
    // What labelling hands back is exactly what the Undo route takes.
    expect(labelUndoSchema.parse(JSON.parse(JSON.stringify(done.undo)))).toEqual(done.undo);
    expect(done.labelled).toBe(2);
    expect(await tx("stream-test-misc")).toMatchObject({ streamId: videos, category: "income", categoryLocked: true });
    expect(await tx("stream-test-pending")).toMatchObject({ streamId: videos, category: "income" });
    // The subscription paid to the same company is still a subscription.
    expect(await tx("stream-test-vidsub")).toMatchObject({ streamId: null, category: "entertainment", categoryLocked: false });
    // The month now counts it as money in rather than as money back against spending; what's free is the same.
    const after = (await getBudget(ctx, "2026-11")).plan;
    expect(after.incomeReceived - before.incomeReceived).toBe(15_058);
    expect(after.leftToSpend).toBe(before.leftToSpend);
  });

  it("every deposit from a payer leaves round-ups and money back alone, and the plan doesn't move for them", async () => {
    const [bank] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, DEMO_USER_ID), eq(accounts.type, "depository"))).limit(1);
    const [card] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, DEMO_USER_ID), eq(accounts.type, "credit"))).limit(1);
    const extra = { userId: DEMO_USER_ID, date: "2026-11-11", name: "Stream test Vidco", pending: false };
    await db.insert(transactions).values([
      // The savings side of a round-up on a Vidco purchase, money back on a card, and what the bank calls a refund.
      { ...extra, id: "stream-test-roundup", accountId: bank.id, amount: 42, category: "transfer" },
      { ...extra, id: "stream-test-cardback", accountId: card.id, amount: 1_399, category: "entertainment" },
      { ...extra, id: "stream-test-saysrefund", accountId: bank.id, amount: 500, category: "other", rawName: "VIDCO REFUND 8841" },
    ]);
    try {
      const before = await getBudget(ctx, "2026-11");
      const done = await labelIncome(ctx, "stream-test-misc", videos, true);
      expect(done.undo.rows.map((r) => r.id)).not.toEqual(expect.arrayContaining(["stream-test-roundup"]));
      expect(await tx("stream-test-roundup")).toMatchObject({ category: "transfer", streamId: null, categoryLocked: false });
      expect(await tx("stream-test-cardback")).toMatchObject({ category: "entertainment", streamId: null, categoryLocked: false });
      expect(await tx("stream-test-saysrefund")).toMatchObject({ category: "other", streamId: null, categoryLocked: false });
      expect((await getBudget(ctx, "2026-11")).totalSpent).toBe(before.totalSpent);
      // One of them can still be put in a stream by hand: it's the person's call.
      await labelIncome(ctx, "stream-test-saysrefund", videos, false);
      expect(await tx("stream-test-saysrefund")).toMatchObject({ category: "income", streamId: videos });
    } finally {
      await db.delete(transactions).where(and(eq(transactions.userId, DEMO_USER_ID), inArray(transactions.id, ["stream-test-roundup", "stream-test-cardback", "stream-test-saysrefund"])));
    }
  });

  it("Undo puts every deposit back where it was, forgets the payer and takes the win back", async () => {
    expect((await wins()).map((w) => w.ref)).toContain("tx:stream-test-misc");
    await restoreLabels(ctx, firstVideoLabel!);
    // Back to how the bank filed them, free for a bank update to move again, and nothing remembered.
    expect(await tx("stream-test-misc")).toMatchObject({ streamId: null, category: "other", categoryLocked: false });
    expect(await tx("stream-test-pending")).toMatchObject({ streamId: null, category: "other", categoryLocked: false });
    expect((await rules()).some((r) => r.key === "stream test vidco")).toBe(false);
    expect((await wins()).map((w) => w.ref)).not.toContain("tx:stream-test-misc");
    // Undo twice changes nothing more.
    await restoreLabels(ctx, firstVideoLabel!);
    expect(await tx("stream-test-misc")).toMatchObject({ streamId: null, category: "other" });

    // Moved from one stream to another, Undo puts them back in the first and remembers the payer for it again.
    await labelIncome(ctx, "stream-test-misc", videos, true);
    const extra = await createStream(ctx, "Side gigs test");
    const moved = await labelIncome(ctx, "stream-test-misc", extra.id, true);
    expect(moved.labelled).toBe(2);
    expect(await rules()).toContainEqual({ key: "stream test vidco", streamId: extra.id });
    await restoreLabels(ctx, moved.undo);
    expect(await tx("stream-test-misc")).toMatchObject({ streamId: videos, category: "income" });
    expect(await rules()).toContainEqual({ key: "stream test vidco", streamId: videos });

    // The label taken off every deposit from the payer, and put back.
    const off = await labelIncome(ctx, "stream-test-misc", null, true);
    expect(off.labelled).toBe(2);
    expect(await tx("stream-test-misc")).toMatchObject({ streamId: null, category: "income" });
    expect((await rules()).some((r) => r.key === "stream test vidco")).toBe(false);
    await restoreLabels(ctx, off.undo);
    expect(await tx("stream-test-misc")).toMatchObject({ streamId: videos, category: "income" });
    expect(await rules()).toContainEqual({ key: "stream test vidco", streamId: videos });
    await removeStream(ctx, extra.id);
  });

  it("Undo leaves alone a deposit that has been moved on since, and someone else's", async () => {
    const tips = await createStream(ctx, "Twin stream");
    const done = await labelIncome(ctx, "stream-test-loose", tips.id, false);
    await labelIncome(ctx, "stream-test-loose", gigs, false);
    await restoreLabels(ctx, done.undo);
    expect((await tx("stream-test-loose")).streamId).toBe(gigs);
    // An Undo naming someone else's deposit, stream or a made-up payer changes nothing of theirs.
    const [theirs] = await db.select({ id: incomeStreams.id }).from(incomeStreams).where(eq(incomeStreams.userId, OTHER));
    await labelIncome(other, "streams-other-tx", theirs.id, true);
    await restoreLabels(ctx, { streamId: theirs.id, rows: [{ id: "streams-other-tx", was: { streamId: null, category: "other", locked: false } }], rule: { key: "stream test gigco", was: theirs.id } });
    expect(await tx("streams-other-tx")).toMatchObject({ streamId: theirs.id, category: "income" });
    expect(await rules(OTHER)).toEqual([{ key: "stream test gigco", streamId: theirs.id }]);
    expect(await rules()).toContainEqual({ key: "stream test gigco", streamId: gigs });
    await removeStream(ctx, tips.id);
  });

  it("a category remembered for a company never moves its labelled deposits", async () => {
    await updateTransaction(ctx, "stream-test-vidsub", { category: "shopping", remember: true });
    expect((await tx("stream-test-vidsub")).category).toBe("shopping");
    expect(await tx("stream-test-misc")).toMatchObject({ streamId: videos, category: "income" });
    expect(await tx("stream-test-pending")).toMatchObject({ streamId: videos, category: "income" });
  });

  it("a label is quiet while the deposit isn't filed as income, and back when it is", async () => {
    await updateTransaction(ctx, "stream-test-loose", { category: "other" });
    expect(await shown("stream-test-loose")).toMatchObject({ streamId: null, streamName: null });
    expect((await loadStream(ctx, gigs)).transactions.some((t) => t.id === "stream-test-loose")).toBe(false);
    await updateTransaction(ctx, "stream-test-loose", { category: "income" });
    expect(await shown("stream-test-loose")).toMatchObject({ streamId: gigs, streamName: "Gig work" });
  });

  it("stopping a payer in one stream leaves its deposits in another stream, and that stream's rule, alone", async () => {
    // One Gigco deposit was really a video payout: it sits in Videos on its own, while Gigco is remembered for Gig work.
    const moved = await labelIncome(ctx, "stream-test-pay2", videos, false);
    const gigco = (await rules()).find((r) => r.key === "stream test gigco");
    expect(gigco).toMatchObject({ streamId: gigs });

    // Stopping Gigco from the Videos side only takes that one deposit out: Gig work keeps its deposits and its rule.
    const fromVideos = await labelIncome(ctx, "stream-test-pay2", null, true);
    expect(fromVideos.labelled).toBe(1);
    expect(await tx("stream-test-pay2")).toMatchObject({ streamId: null, category: "income" });
    expect(await tx("stream-test-pay1")).toMatchObject({ streamId: gigs });
    expect((await rules()).find((r) => r.key === "stream test gigco")).toMatchObject({ streamId: gigs });
    await restoreLabels(ctx, fromVideos.undo);
    expect(await tx("stream-test-pay2")).toMatchObject({ streamId: videos });

    // Stopping Gigco in Gig work takes its deposits out of Gig work and forgets the payer, not the one in Videos.
    const fromGigs = await labelIncome(ctx, "stream-test-pay1", null, true);
    expect(fromGigs.undo.rows.map((r) => r.id).sort()).toEqual(["stream-test-old", "stream-test-pay1"]);
    expect(await tx("stream-test-pay2")).toMatchObject({ streamId: videos });
    expect((await rules()).some((r) => r.key === "stream test gigco")).toBe(false);
    await restoreLabels(ctx, fromGigs.undo);
    expect(await tx("stream-test-pay1")).toMatchObject({ streamId: gigs });
    expect((await rules()).find((r) => r.key === "stream test gigco")).toMatchObject({ streamId: gigs });
    await restoreLabels(ctx, moved.undo);
    expect(await tx("stream-test-pay2")).toMatchObject({ streamId: gigs, category: "income" });
  });

  it("adds each stream up: this month, this year, last year and month by month", async () => {
    const income = await loadIncome(ctx);
    expect(income.months).toHaveLength(12);
    expect(income.months[11]).toBe("2026-11");
    const g = income.streams.find((s) => s.id === gigs)!;
    expect(g).toMatchObject({ name: "Gig work", month: 101_500, year: 181_500, lastYear: 70_000, count: 4, last: "2026-11-12" });
    expect(g.months[10]).toBe(80_000);
    expect(g.payers.sort()).toEqual(["Stream test Gigco", "Stream test Tipjar"].sort());
    // A pending deposit counts.
    expect(income.streams.find((s) => s.id === videos)).toMatchObject({ month: 15_058, count: 2 });
    // Streams and the unlabelled add up to everything that came in.
    expect(income.total.year).toBe(income.unlabelled.year + income.streams.reduce((sum, s) => sum + s.year, 0));
    // Nothing of the test's is left without a label, and nothing of the other person's is here.
    expect(income.unlabelled.payers.some((p) => p.key.startsWith("stream test"))).toBe(false);
  });

  it("lists payers that have no label yet, and recent money in that isn't income", async () => {
    await labelIncome(ctx, "stream-test-pay1", null, true);
    await db.update(transactions).set({ category: "other", streamId: null }).where(eq(transactions.id, "stream-test-pending"));
    const income = await loadIncome(ctx);
    const gigco = income.unlabelled.payers.find((p) => p.key === "stream test gigco")!;
    expect(gigco).toMatchObject({ name: "Stream test Gigco", count: 3, total: 250_000, last: "2026-11-06", txId: "stream-test-pay1" });
    expect(income.other.map((t) => t.id)).toContain("stream-test-pending");
    // Money out, income and transfers are never offered there.
    expect(income.other.every((t) => t.amount > 0 && t.category !== "income" && t.category !== "transfer")).toBe(true);
    await labelIncome(ctx, "stream-test-pay1", gigs, true);
    await labelIncome(ctx, "stream-test-pending", videos, false);
  });

  it("opens one stream: its totals, each year, who pays it and its deposits", async () => {
    const s = await loadStream(ctx, gigs);
    expect(s).toMatchObject({ id: gigs, name: "Gig work", year: 181_500, lastYear: 70_000, count: 4 });
    expect(s.byYear).toEqual([
      { year: "2026", total: 181_500, count: 3 },
      { year: "2025", total: 70_000, count: 1 },
    ]);
    expect(s.from.find((p) => p.key === "stream test gigco")).toMatchObject({ count: 3, total: 250_000, remembered: true });
    expect(s.from.find((p) => p.key === "stream test tipjar")).toMatchObject({ count: 1, remembered: false });
    expect(s.transactions.map((t) => t.id)).toEqual(["stream-test-loose", "stream-test-pay1", "stream-test-pay2", "stream-test-old"]);
  });

  it("renames, refusing another stream's name but allowing its own in another case", async () => {
    await expect(renameStream(ctx, gigs, "video MONEY")).rejects.toThrow(/already/i);
    expect(await renameStream(ctx, gigs, "GIG work")).toEqual({ previous: "Gig work" });
    expect(await renameStream(ctx, gigs, "Gig work")).toEqual({ previous: "GIG work" });
  });

  it("removes a stream leaving its deposits as income, and Undo brings it, its labels and its payers back", async () => {
    const undo = await removeStream(ctx, gigs);
    expect(undo).toMatchObject({ id: gigs, name: "Gig work", payers: ["stream test gigco"] });
    expect(undo.transactionIds.sort()).toEqual(["stream-test-loose", "stream-test-old", "stream-test-pay1", "stream-test-pay2"]);
    expect(await tx("stream-test-pay1")).toMatchObject({ streamId: null, category: "income", amount: 100_000 });
    expect((await rules()).some((r) => r.key === "stream test gigco")).toBe(false);
    expect((await loadIncome(ctx)).streams.some((s) => s.id === gigs)).toBe(false);
    // One of them is labelled for something else before Undo: it keeps the newer label.
    await labelIncome(ctx, "stream-test-loose", videos, false);
    // What removing hands back is exactly what the Undo route takes.
    expect(streamUndoSchema.parse(JSON.parse(JSON.stringify(undo)))).toEqual(undo);
    const back = await restoreStream(ctx, undo);
    expect(back.id).toMatch(/^s_[0-9a-f]{12}$/);
    expect(back.id).not.toBe(undo.id);
    gigs = back.id;
    expect(await loadStream(ctx, gigs)).toMatchObject({ name: "Gig work", count: 3 });
    expect((await tx("stream-test-loose")).streamId).toBe(videos);
    expect(await rules()).toContainEqual({ key: "stream test gigco", streamId: gigs });
    // Undo twice changes nothing more.
    expect(await restoreStream(ctx, undo)).toEqual(back);
    expect((await loadIncome(ctx)).streams.filter((s) => s.name === "Gig work")).toHaveLength(1);
  });

  it("Undo of a removal can't take over someone else's stream or deposits, or tell whose an id is", async () => {
    const [theirs] = await db.select().from(incomeStreams).where(eq(incomeStreams.userId, OTHER));
    const taken = await restoreStream(ctx, { id: theirs.id, name: "Borrowed stream", createdAt: new Date().toISOString(), transactionIds: ["streams-other-tx"], payers: [] });
    const free = await restoreStream(ctx, { id: "s_0123456789ab", name: "Empty stream", createdAt: "not a date", transactionIds: ["streams-other-tx", "stream-test-shop"], payers: [] });
    for (const made of [taken, free]) {
      expect(made.id).toMatch(/^s_[0-9a-f]{12}$/);
      expect([theirs.id, "s_0123456789ab"]).not.toContain(made.id);
    }
    expect(await db.select().from(incomeStreams).where(eq(incomeStreams.id, "s_0123456789ab"))).toHaveLength(0);
    expect((await db.select().from(incomeStreams).where(eq(incomeStreams.id, theirs.id)))[0]).toMatchObject({ userId: OTHER, name: theirs.name });
    // Theirs keeps its own label, and money out is never labelled even by an Undo.
    expect((await tx("streams-other-tx")).streamId).toBe(theirs.id);
    expect((await tx("stream-test-shop")).streamId).toBeNull();
    await expect(restoreStream(ctx, { id: "s_0123456789ab", name: "   ", createdAt: "x", transactionIds: [], payers: [] })).rejects.toThrow(/name/i);
    await removeStream(ctx, taken.id);
    await removeStream(ctx, free.id);
  });

  it("an Undo can't be used to remember more payers than the limit", async () => {
    const count = async () => (await db.select({ id: incomeStreamRules.id }).from(incomeStreamRules).where(eq(incomeStreamRules.userId, DEMO_USER_ID))).length;
    const start = await count();
    const made = await createStream(ctx, "Empty stream");
    // Keys shaped like real ones: lower-case letters only.
    const word = (i: number) => [i % 26, Math.floor(i / 26) % 26, Math.floor(i / 676) % 26].map((n) => String.fromCharCode(97 + n)).join("");
    const payers = (from: number) => Array.from({ length: 200 }, (_, i) => `made up payer q${word(from + i)}`);
    for (const from of [0, 200, 400]) {
      await restoreStream(ctx, streamUndoSchema.parse({ id: made.id, name: "Empty stream", createdAt: new Date().toISOString(), transactionIds: [], payers: payers(from) }));
    }
    expect(await count()).toBe(200);
    // Nor one at a time through the Undo of a label.
    await restoreLabels(ctx, labelUndoSchema.parse({ streamId: null, rows: [], rule: { key: "one more made up payer", was: made.id } }));
    expect(await count()).toBe(200);
    // A payer already remembered can still be moved back by an Undo at the limit.
    const [first] = await db.select({ key: incomeStreamRules.merchantKey }).from(incomeStreamRules).where(and(eq(incomeStreamRules.userId, DEMO_USER_ID), eq(incomeStreamRules.streamId, made.id))).limit(1);
    await db.delete(incomeStreamRules).where(and(eq(incomeStreamRules.userId, DEMO_USER_ID), eq(incomeStreamRules.merchantKey, first.key)));
    await restoreLabels(ctx, labelUndoSchema.parse({ streamId: null, rows: [], rule: { key: first.key, was: made.id } }));
    expect(await count()).toBe(200);
    await removeStream(ctx, made.id);
    expect(await count()).toBe(start);
  });

  it("a removed stream leaves no label or remembered payer behind", async () => {
    const made = await createStream(other, "Going away");
    await labelIncome(other, "streams-other-tx", made.id, true);
    await db.delete(incomeStreams).where(eq(incomeStreams.id, made.id));
    expect((await tx("streams-other-tx")).streamId).toBeNull();
    expect(await rules(OTHER)).toEqual([]);
  });
});

describe("the sample household's income", () => {
  it("has two made-up streams and leaves interest without a label", async () => {
    const income = await loadIncome(ctx);
    const names = income.streams.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(["Studio job", "Side gigs"]));
    const job = income.streams.find((s) => s.name === "Studio job")!;
    expect(job.count).toBeGreaterThan(10);
    expect(job.payers).toEqual(["Halden Studio Payroll"]);
    expect(income.unlabelled.payers.some((p) => /interest/i.test(p.name))).toBe(true);
  });

  it("Nickel says what a stream has brought in, and where income comes from", async () => {
    const income = await loadIncome(ctx);
    const side = income.streams.find((s) => s.name === "Side gigs")!;
    const one = (await askNickel(ctx, "how much did I make from side gigs?"))!;
    expect(one.text).toContain("Side gigs");
    expect(one.text).toContain("this year");
    expect(one.href).toBe(`/income?open=${side.id}`);
    const all = (await askNickel(ctx, "where does my income come from?"))!;
    expect(all.text).toContain("Studio job");
    expect(all.text).toContain("Side gigs");
    expect(all.href).toBe("/income");
  });
});
