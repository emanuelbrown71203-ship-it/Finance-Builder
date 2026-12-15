import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb, type DB } from "@/db";
import { accounts, events as eventsTable, playerWins, transactions, users } from "@/db/schema";
import { seedDemo } from "@/db/seed";
import { DEMO_USER_ID } from "@/lib/config";
import type { Ctx } from "@/server/auth";
import { createEvent, eventUndoSchema, loadEvent, loadEvents, MAX_EVENTS, removeEvent, renameEvent, restoreEvent, restoreTags, tagTransactions, tagUndoSchema } from "@/server/events";
import { updateTransaction } from "@/server/mutations";
import { askNickel } from "@/server/nickel";
import { getBudget, getOverview, getTransactions } from "@/server/queries";

/** Event tags ("DreamCon", "Christmas") on the sample household: only a label, with a total. */
const today = "2026-11-19";
const OTHER = "events-other";
let db: DB;
let ctx: Ctx;
let other: Ctx;
let dreamcon = "";

const tx = (id: string) => db.select().from(transactions).where(eq(transactions.id, id)).then((r) => r[0]);
const tagWins = () => db.select({ ref: playerWins.ref }).from(playerWins).where(and(eq(playerWins.userId, DEMO_USER_ID), eq(playerWins.kind, "tag")));
const shown = async (id: string) => (await getTransactions(ctx, { q: "Event test", limit: 50, offset: 0 })).transactions.find((t) => t.id === id)!;

beforeAll(async () => {
  db = await getDb();
  await seedDemo(db, today, new Date("2026-11-19T20:00:00Z"));
  ctx = { db, userId: DEMO_USER_ID, user: { id: DEMO_USER_ID, name: "Sam", email: "demo@passbook.local" }, today, demo: true };
  const [mine] = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.userId, DEMO_USER_ID), eq(accounts.type, "depository"))).limit(1);
  const row = (id: string, date: string, amount: number, category: string, pending = false) => ({ id, userId: DEMO_USER_ID, accountId: mine.id, date, name: `Event test ${id}`, amount, category, pending });
  await db.insert(transactions).values([
    row("event-test-hotel", "2026-11-06", -2_000, "travel"),
    row("event-test-food", "2026-11-07", -1_000, "dining"),
    row("event-test-refund", "2026-11-09", 500, "travel"),
    row("event-test-lastyear", "2025-12-20", -4_000, "shopping"),
    row("event-test-pending", "2026-11-18", -700, "dining", true),
    row("event-test-loose", "2026-11-10", -300, "dining"),
  ]);
  // Someone else, with a purchase and an event of their own.
  await db.delete(users).where(eq(users.id, OTHER));
  await db.insert(users).values({ id: OTHER, email: "events-other@example.com", name: "Riley" });
  await db.insert(accounts).values({ id: "events-other-acct", userId: OTHER, name: "Checking", institutionName: "Bank", type: "depository" });
  await db.insert(transactions).values({ id: "events-other-tx", userId: OTHER, accountId: "events-other-acct", date: "2026-11-05", name: "Theirs", amount: -9_900, category: "dining" });
  other = { db, userId: OTHER, user: { id: OTHER, name: "Riley", email: "events-other@example.com" }, today, demo: false };
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, OTHER));
  await db.delete(transactions).where(and(eq(transactions.userId, DEMO_USER_ID), inArray(transactions.id, ["event-test-hotel", "event-test-food", "event-test-refund", "event-test-lastyear", "event-test-pending", "event-test-loose"])));
  await db.delete(eventsTable).where(and(eq(eventsTable.userId, DEMO_USER_ID), inArray(eventsTable.name, ["DreamCon 2026", "Christmas", "Empty one", "Twin", "twin", "Borrowed", "Empty two", "Gone soon"])));
  await db.delete(playerWins).where(and(eq(playerWins.userId, DEMO_USER_ID), eq(playerWins.kind, "tag")));
});

describe("events", () => {
  it("makes an event with a tidy name, and refuses an empty, long or taken one", async () => {
    const made = await createEvent(ctx, "  DreamCon  ");
    expect(made.name).toBe("DreamCon");
    expect(made.id).toMatch(/^e_[0-9a-f]{12}$/);
    dreamcon = made.id;
    await expect(createEvent(ctx, "   ")).rejects.toThrow(/name/i);
    await expect(createEvent(ctx, "x".repeat(41))).rejects.toThrow(/40/);
    await expect(createEvent(ctx, "dreamcon")).rejects.toThrow(/already/i);
    // Someone else may use the same name: names are only unique for one person.
    expect((await createEvent(other, "DreamCon")).name).toBe("DreamCon");
  });

  it("keeps at most sixty", async () => {
    const have = (await loadEvents(ctx)).length;
    const made: string[] = [];
    for (let i = have; i < MAX_EVENTS; i++) made.push((await createEvent(ctx, `Filler ${i}`)).id);
    await expect(createEvent(ctx, "One too many")).rejects.toThrow(/most/i);
    await db.delete(eventsTable).where(and(eq(eventsTable.userId, DEMO_USER_ID), inArray(eventsTable.id, made)));
  });

  it("tags a purchase from its editor, shows the tag in lists, and counts as a small win once", async () => {
    await updateTransaction(ctx, "event-test-hotel", { eventId: dreamcon });
    expect((await tx("event-test-hotel")).eventId).toBe(dreamcon);
    expect(await shown("event-test-hotel")).toMatchObject({ eventId: dreamcon, eventName: "DreamCon" });
    expect(await shown("event-test-loose")).toMatchObject({ eventId: null, eventName: null });
    expect((await tagWins()).map((w) => w.ref)).toEqual(["tx:event-test-hotel"]);
    // Taking the tag off and putting it back earns nothing more.
    await updateTransaction(ctx, "event-test-hotel", { eventId: null });
    expect((await tx("event-test-hotel")).eventId).toBeNull();
    await updateTransaction(ctx, "event-test-hotel", { eventId: dreamcon });
    expect(await tagWins()).toHaveLength(1);
  });

  it("Undo puts the earlier tag back and takes the win back", async () => {
    await updateTransaction(ctx, "event-test-food", { eventId: dreamcon });
    expect(await tagWins()).toHaveLength(2);
    await updateTransaction(ctx, "event-test-food", { eventId: null, undo: true });
    expect((await tx("event-test-food")).eventId).toBeNull();
    expect((await tagWins()).map((w) => w.ref)).toEqual(["tx:event-test-hotel"]);
  });

  it("never tags with someone else's event, or tags someone else's purchase", async () => {
    const [theirs] = await db.select({ id: eventsTable.id }).from(eventsTable).where(eq(eventsTable.userId, OTHER));
    await expect(updateTransaction(ctx, "event-test-loose", { eventId: theirs.id })).rejects.toThrow(/event/i);
    expect((await tx("event-test-loose")).eventId).toBeNull();
    await expect(updateTransaction(ctx, "events-other-tx", { eventId: dreamcon })).rejects.toThrow(/found/i);
    await expect(tagTransactions(ctx, theirs.id, ["event-test-loose"])).rejects.toThrow(/found/i);
    await expect(loadEvent(ctx, theirs.id)).rejects.toThrow(/found/i);
    await expect(renameEvent(ctx, theirs.id, "Mine now")).rejects.toThrow(/found/i);
    await expect(removeEvent(ctx, theirs.id)).rejects.toThrow(/found/i);
    // A list with someone else's purchase in it tags only the person's own.
    const done = await tagTransactions(ctx, dreamcon, ["events-other-tx", "event-test-loose"]);
    expect(done.tagged).toBe(1);
    expect((await tx("events-other-tx")).eventId).toBeNull();
    await restoreTags(ctx, done.undo);
    expect((await tx("event-test-loose")).eventId).toBeNull();
  });

  it("tags many at once, and Undo puts each back where it was", async () => {
    const xmas = await createEvent(ctx, "Christmas");
    await updateTransaction(ctx, "event-test-lastyear", { eventId: xmas.id });
    const before = (await tagWins()).length;
    const done = await tagTransactions(ctx, dreamcon, ["event-test-hotel", "event-test-food", "event-test-refund", "event-test-lastyear", "event-test-pending", "no-such-purchase"]);
    // What tagging hands back is exactly what the Undo route takes.
    expect(tagUndoSchema.parse(JSON.parse(JSON.stringify(done.undo)))).toEqual(done.undo);
    // The hotel was already in DreamCon, so four changed.
    expect(done.tagged).toBe(4);
    expect((await tagWins()).length).toBe(before + 3); // last year's already earned its win
    for (const id of ["event-test-food", "event-test-refund", "event-test-lastyear", "event-test-pending"]) expect((await tx(id)).eventId).toBe(dreamcon);
    await restoreTags(ctx, done.undo);
    expect((await tx("event-test-lastyear")).eventId).toBe(xmas.id);
    expect((await tx("event-test-food")).eventId).toBeNull();
    expect((await tx("event-test-hotel")).eventId).toBe(dreamcon);
    expect((await tagWins()).length).toBe(before);
    // Undo leaves alone a purchase that was moved on since.
    const again = await tagTransactions(ctx, dreamcon, ["event-test-food", "event-test-refund"]);
    await updateTransaction(ctx, "event-test-refund", { eventId: xmas.id });
    await restoreTags(ctx, again.undo);
    expect((await tx("event-test-refund")).eventId).toBe(xmas.id);
    expect((await tx("event-test-food")).eventId).toBeNull();
    await expect(tagTransactions(ctx, dreamcon, Array.from({ length: 201 }, (_, i) => `x${i}`))).rejects.toThrow(/200/);
  });

  it("adds an event up: money out, less what came back, whatever the category, pending too", async () => {
    await tagTransactions(ctx, dreamcon, ["event-test-hotel", "event-test-food", "event-test-refund", "event-test-lastyear", "event-test-pending"]);
    const e = await loadEvent(ctx, dreamcon);
    expect(e).toMatchObject({ id: dreamcon, name: "DreamCon", total: 2_000 + 1_000 - 500 + 4_000 + 700, count: 5, first: "2025-12-20", last: "2026-11-18" });
    expect(e.byCategory).toEqual([
      { category: "shopping", total: 4_000, count: 1 },
      { category: "dining", total: 1_700, count: 2 },
      { category: "travel", total: 1_500, count: 2 },
    ]);
    expect(e.byYear).toEqual([
      { year: "2026", total: 3_200, count: 4 },
      { year: "2025", total: 4_000, count: 1 },
    ]);
    expect(e.transactions.map((t) => t.id)).toEqual(["event-test-pending", "event-test-refund", "event-test-food", "event-test-hotel", "event-test-lastyear"]);
    expect(e.transactions[0]).toMatchObject({ eventId: dreamcon, eventName: "DreamCon", pending: true });
    const listed = (await loadEvents(ctx)).find((v) => v.id === dreamcon)!;
    expect(listed).toEqual({ id: dreamcon, name: "DreamCon", total: 7_200, count: 5, first: "2025-12-20", last: "2026-11-18" });
  });

  it("an event with nothing in it reads as nothing, and one holding only a refund reads as money back", async () => {
    const empty = await createEvent(ctx, "Empty one");
    expect(await loadEvent(ctx, empty.id)).toMatchObject({ total: 0, count: 0, first: null, last: null, byCategory: [], byYear: [], transactions: [] });
    expect((await loadEvents(ctx)).find((v) => v.id === empty.id)).toMatchObject({ total: 0, count: 0, first: null, last: null });
    await updateTransaction(ctx, "event-test-refund", { eventId: empty.id });
    expect(await loadEvent(ctx, empty.id)).toMatchObject({ total: -500, count: 1, first: "2026-11-09" });
    await updateTransaction(ctx, "event-test-refund", { eventId: dreamcon });
  });

  it("lists events with the latest activity first: a new one with nothing yet, then by the last purchase", async () => {
    const xmas = (await loadEvents(ctx)).find((e) => e.name === "Christmas")!;
    await updateTransaction(ctx, "event-test-lastyear", { eventId: xmas.id });
    const names = (await loadEvents(ctx)).map((e) => e.name).filter((n) => ["DreamCon", "Christmas", "Empty one"].includes(n));
    expect(names).toEqual(["Empty one", "DreamCon", "Christmas"]);
    // Never someone else's.
    expect((await loadEvents(other)).map((e) => e.name)).toEqual(["DreamCon"]);
    await updateTransaction(ctx, "event-test-lastyear", { eventId: dreamcon });
  });

  it("is only a label: the budget and what's free to spend don't move", async () => {
    const [budget, overview] = [await getBudget(ctx, "2026-11"), await getOverview(ctx)];
    await updateTransaction(ctx, "event-test-loose", { eventId: dreamcon });
    const [after, overviewAfter] = [await getBudget(ctx, "2026-11"), await getOverview(ctx)];
    expect(after.plan).toEqual(budget.plan);
    expect(after.rows).toEqual(budget.rows);
    expect(after.totalSpent).toBe(budget.totalSpent);
    expect(after.monthPlan).toEqual(budget.monthPlan);
    expect(overviewAfter.plan).toEqual(overview.plan);
    await updateTransaction(ctx, "event-test-loose", { eventId: null, undo: true });
  });

  it("Undo of adding many keeps the win of a purchase that has been tagged for something else since", async () => {
    const xmas = (await loadEvents(ctx)).find((e) => e.name === "Christmas")!;
    const before = (await tagWins()).length;
    const done = await tagTransactions(ctx, dreamcon, ["event-test-loose"]);
    expect((await tagWins()).length).toBe(before + 1);
    await updateTransaction(ctx, "event-test-loose", { eventId: xmas.id });
    await restoreTags(ctx, done.undo);
    // Still tagged (for Christmas now), so the win it earned stays.
    expect((await tx("event-test-loose")).eventId).toBe(xmas.id);
    expect((await tagWins()).length).toBe(before + 1);
    await updateTransaction(ctx, "event-test-loose", { eventId: null, undo: true });
    expect((await tagWins()).length).toBe(before);
  });

  it("Undo of an edit still puts the rest back when the earlier event has gone", async () => {
    const gone = await createEvent(ctx, "Gone soon");
    await updateTransaction(ctx, "event-test-loose", { eventId: gone.id });
    // Edited: a new tag and a note. Then the earlier event is removed (on another device).
    await updateTransaction(ctx, "event-test-loose", { eventId: dreamcon, note: "merch" });
    await removeEvent(ctx, gone.id);
    await updateTransaction(ctx, "event-test-loose", { undo: true, eventId: gone.id, note: "" });
    expect(await tx("event-test-loose")).toMatchObject({ eventId: null, note: null });
    // Someone else's event on an Undo is treated the same: no tag, never theirs.
    const [theirs] = await db.select().from(eventsTable).where(eq(eventsTable.userId, OTHER));
    await updateTransaction(ctx, "event-test-loose", { undo: true, eventId: theirs.id });
    expect((await tx("event-test-loose")).eventId).toBeNull();
    // Outside an Undo, an event that isn't theirs is still refused.
    await expect(updateTransaction(ctx, "event-test-loose", { eventId: gone.id })).rejects.toThrow(/found/i);
  });

  it("never keeps two events with the same name, even when both arrive at once", async () => {
    const both = await Promise.allSettled([createEvent(ctx, "Twin"), createEvent(ctx, "twin")]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = both.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(String(refused.reason.message)).toMatch(/already an event called twin/i);
    const twins = (await loadEvents(ctx)).filter((e) => e.name.toLowerCase() === "twin");
    expect(twins).toHaveLength(1);
    // Renaming two into one name at once: one wins, the other is told.
    const a = await createEvent(ctx, "Twin A");
    const b = await createEvent(ctx, "Twin B");
    const renames = await Promise.allSettled([renameEvent(ctx, a.id, "Twin C"), renameEvent(ctx, b.id, "twin c")]);
    expect(renames.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((renames.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message)).toMatch(/already an event called twin c/i);
    // Someone else can have the same name.
    const theirs = await createEvent(other, "Twin");
    for (const id of [twins[0].id, a.id, b.id]) await removeEvent(ctx, id);
    await removeEvent(other, theirs.id);
  });

  it("renames, refusing another event's name but allowing its own in another case", async () => {
    await expect(renameEvent(ctx, dreamcon, "christmas")).rejects.toThrow(/already/i);
    expect(await renameEvent(ctx, dreamcon, "DREAMCON")).toEqual({ previous: "DreamCon" });
    expect(await renameEvent(ctx, dreamcon, " DreamCon 2026 ")).toEqual({ previous: "DREAMCON" });
    expect((await loadEvent(ctx, dreamcon)).name).toBe("DreamCon 2026");
    await expect(renameEvent(ctx, dreamcon, "")).rejects.toThrow(/name/i);
  });

  it("removes an event leaving its purchases, and Undo brings it and its tags back", async () => {
    const xmas = (await loadEvents(ctx)).find((e) => e.name === "Christmas")!;
    const undo = await removeEvent(ctx, dreamcon);
    expect(undo).toMatchObject({ id: dreamcon, name: "DreamCon 2026" });
    expect(undo.transactionIds.sort()).toEqual(["event-test-food", "event-test-hotel", "event-test-lastyear", "event-test-pending", "event-test-refund"].sort());
    expect((await tx("event-test-hotel")).eventId).toBeNull();
    expect((await tx("event-test-hotel")).amount).toBe(-2_000);
    expect((await loadEvents(ctx)).some((e) => e.id === dreamcon)).toBe(false);
    // One of them is tagged to something else before Undo: it keeps the newer tag.
    await updateTransaction(ctx, "event-test-lastyear", { eventId: xmas.id });
    // What removing hands back is exactly what the Undo route takes.
    expect(eventUndoSchema.parse(JSON.parse(JSON.stringify(undo)))).toEqual(undo);
    // It comes back as the person's own event under a new id of the server's making, never the id sent in.
    const back = await restoreEvent(ctx, undo);
    expect(back.id).toMatch(/^e_[0-9a-f]{12}$/);
    expect(back.id).not.toBe(undo.id);
    dreamcon = back.id;
    expect(await loadEvent(ctx, dreamcon)).toMatchObject({ name: "DreamCon 2026", count: 4 });
    expect((await tx("event-test-lastyear")).eventId).toBe(xmas.id);
    expect((await tx("event-test-hotel")).eventId).toBe(dreamcon);
    // Undo twice changes nothing more.
    expect(await restoreEvent(ctx, undo)).toEqual(back);
    expect((await loadEvents(ctx)).filter((e) => e.name === "DreamCon 2026")).toHaveLength(1);
    expect((await loadEvent(ctx, dreamcon)).count).toBe(4);
  });

  it("Undo of a removal can't take over someone else's event or purchases, or tell whose an id is", async () => {
    const [theirs] = await db.select().from(eventsTable).where(eq(eventsTable.userId, OTHER));
    // Someone else's id and an id nobody has are answered alike: the person's own new event, under a fresh id.
    const taken = await restoreEvent(ctx, { id: theirs.id, name: "Borrowed", createdAt: new Date().toISOString(), transactionIds: ["events-other-tx"] });
    const free = await restoreEvent(ctx, { id: "e_0123456789ab", name: "Empty two", createdAt: "not a date", transactionIds: ["events-other-tx", "event-test-loose"] });
    for (const made of [taken, free]) {
      expect(made.id).toMatch(/^e_[0-9a-f]{12}$/);
      expect([theirs.id, "e_0123456789ab"]).not.toContain(made.id);
    }
    expect((await db.select().from(eventsTable).where(eq(eventsTable.id, "e_0123456789ab")))).toHaveLength(0);
    // Theirs is untouched, and only the person's own purchases were tagged.
    expect((await db.select().from(eventsTable).where(eq(eventsTable.id, theirs.id)))[0]).toMatchObject({ userId: OTHER, name: theirs.name });
    expect((await tx("events-other-tx")).eventId).toBeNull();
    expect((await tx("event-test-loose")).eventId).toBe(free.id);
    // The other person's own Undo still works on their event, whatever this person sent.
    const undo = await removeEvent(other, theirs.id);
    await restoreEvent(ctx, { ...undo, transactionIds: [] }).then((mine) => removeEvent(ctx, mine.id));
    const back = await restoreEvent(other, undo);
    expect((await loadEvents(other)).map((e) => e.name)).toEqual([theirs.name]);
    expect(back.id).not.toBe(undo.id);
    await expect(restoreEvent(ctx, { id: "e_0123456789ab", name: "   ", createdAt: "x", transactionIds: [] })).rejects.toThrow(/name/i);
    await removeEvent(ctx, taken.id);
    await removeEvent(ctx, free.id);
  });

  it("a removed account's event, or a removed person's, leaves nothing behind", async () => {
    const made = await createEvent(other, "Going away");
    await updateTransaction(other, "events-other-tx", { eventId: made.id });
    await db.delete(eventsTable).where(eq(eventsTable.id, made.id));
    expect((await tx("events-other-tx")).eventId).toBeNull();
  });
});

describe("the sample household's events", () => {
  it("has two made-up trips, each adding up its tagged purchases across categories", async () => {
    const list = (await loadEvents(ctx)).filter((e) => e.name.endsWith(" trip"));
    expect(list.map((e) => e.name)).toEqual(["Lake Tahoe trip", "San Francisco trip"]);
    for (const e of list) {
      const rows = await db.select().from(transactions).where(and(eq(transactions.userId, DEMO_USER_ID), eq(transactions.eventId, e.id)));
      expect(rows.length).toBeGreaterThanOrEqual(2);
      expect(e.count).toBe(rows.length);
      expect(e.total).toBe(rows.reduce((sum, r) => sum - r.amount, 0));
      const detail = await loadEvent(ctx, e.id);
      expect(detail.byCategory[0].category).toBe("travel");
      expect(detail.byCategory.reduce((sum, c) => sum + c.total, 0)).toBe(e.total);
    }
    // The flight and the stay are in it.
    const sf = await loadEvent(ctx, list[1].id);
    expect(sf.transactions.filter((t) => t.category === "travel").map((t) => t.bankName).sort()).toEqual(["Alaska Airlines", "Hotel Zephyr"]);
  });

  it("Nickel says what one cost", async () => {
    const tahoe = (await loadEvents(ctx)).find((e) => e.name === "Lake Tahoe trip")!;
    const answer = await askNickel(ctx, "How much did I spend on the Lake Tahoe trip?");
    expect(answer).toMatchObject({ href: `/events?open=${tahoe.id}`, link: "See it" });
    expect(answer!.text).toMatch(/^You spent \$[\d,.]+ on Lake Tahoe trip: \d+ purchases, Aug \d+ to \d+\.$/);
    expect(answer!.text).toContain(`$${(tahoe.total / 100).toLocaleString("en-US", { minimumFractionDigits: tahoe.total % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`);
    // A store still answers as a store.
    expect((await askNickel(ctx, "how much did I spend at Trader Joe's?"))!.href).not.toContain("/events");
  });
});

describe("how an event's dates and count read", () => {
  it("says when it was, as shortly as it can", async () => {
    const { eventWhen, purchases } = await import("@/lib/events");
    expect(eventWhen(null, null, "2026-12-15")).toBe("No purchases yet");
    expect(eventWhen("2026-07-24", "2026-07-24", "2026-12-15")).toBe("Jul 24");
    expect(eventWhen("2026-07-24", "2026-07-27", "2026-12-15")).toBe("Jul 24 to 27");
    expect(eventWhen("2026-07-30", "2026-08-02", "2026-12-15")).toBe("Jul 30 to Aug 2");
    // Another year says which.
    expect(eventWhen("2025-12-20", "2025-12-20", "2026-12-15")).toBe("Dec 20, 2025");
    expect(eventWhen("2025-12-20", "2025-12-26", "2026-12-15")).toBe("Dec 20 to 26, 2025");
    expect(eventWhen("2025-11-28", "2025-12-26", "2026-12-15")).toBe("Nov 28 to Dec 26, 2025");
    expect(eventWhen("2025-12-20", "2026-01-03", "2026-12-15")).toBe("Dec 20, 2025 to Jan 3, 2026");
    expect(purchases(0)).toBe("No purchases");
    expect(purchases(1)).toBe("1 purchase");
    expect(purchases(9)).toBe("9 purchases");
  });
});
