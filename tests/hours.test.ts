import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PUT as hoursRoute, DELETE as startOverRoute } from "@/app/api/hours/route";
import { PUT as rateRoute } from "@/app/api/hours/rate/route";
import { getDb, type DB } from "@/db";
import { payRates, paySetup, playerWins, transactions, users, workHours } from "@/db/schema";
import { seedDemo } from "@/db/seed";
import { DEMO_USER_ID } from "@/lib/config";
import { weekStartOf } from "@/lib/finance/paycheck-hours";
import { demoToday, ensureDemo } from "@/server/demo";
import type { Ctx } from "@/server/auth";
import { clearHours, setPaycheck, setPayRate, setupHours, setWeekHours } from "@/server/mutations";
import { askNickel } from "@/server/nickel";
import { getBudget, getRecap } from "@/server/queries";

/*
 * Paychecks from hours, on the sample household: paid $2,846.32 every other Friday (Oct 30, Nov 13, Nov 27).
 * With Sunday–Saturday weeks and paychecks 6 days after a pay period ends, Nov 13 pays for the weeks of
 * Oct 25 and Nov 1, and Nov 27 for the weeks of Nov 8 and Nov 15.
 */
const today = "2026-11-19";
const KEY = "in:halden studio payroll";
const PAY = 284_632;
let db: DB;
let ctx: Ctx;
let incomeBefore = 0;

async function clearHoursRows() {
  await db.delete(workHours).where(eq(workHours.userId, DEMO_USER_ID));
  await db.delete(payRates).where(eq(payRates.userId, DEMO_USER_ID));
  await db.delete(paySetup).where(eq(paySetup.userId, DEMO_USER_ID));
}

beforeAll(async () => {
  db = await getDb();
  await seedDemo(db, today, new Date("2026-11-19T20:00:00Z"));
  ctx = { db, userId: DEMO_USER_ID, user: { id: DEMO_USER_ID, name: "Sam", email: "demo@passbook.local" }, today, demo: true };
});

describe("the sample household", () => {
  it("comes paid by the hour, 40 hours a week, so its numbers stay as they were", async () => {
    const b = await getBudget(ctx, "2026-11");
    expect(b.hours).toMatchObject({ setup: { seriesKey: KEY, weekStartDay: 0, gapDays: 6 }, rate: { cents: 4400 }, usual: 40 });
    expect(b.paychecks.find((p) => p.date === "2026-11-27")).toMatchObject({ source: "hours", amount: PAY });
    // This week is left for the visitor to fill in.
    expect(b.hours.weeks.find((w) => w.weekStart === "2026-11-15")?.hours).toBeNull();
  });
});

const coming = async () => (await getBudget(ctx, "2026-11")).paychecks.find((p) => p.date === "2026-11-27")!;

describe("coming paychecks planned from hours", () => {
  beforeAll(clearHoursRows);

  it("without a setup, plans on the usual and offers the regular paycheck to set up", async () => {
    const b = await getBudget(ctx, "2026-11");
    incomeBefore = b.plan.income;
    const p = b.paychecks.find((x) => x.date === "2026-11-27")!;
    expect(p).toMatchObject({ source: "usual", amount: PAY, estimate: null });
    expect(b.paychecks.find((x) => x.date === "2026-11-13")).toMatchObject({ source: "in", estimate: null });
    expect(b.hours.setup).toBeNull();
    expect(b.hours.candidate).toMatchObject({ seriesKey: KEY, seriesName: "Halden Studio Payroll" });
    expect(b.hours.candidate!.paychecks.slice(0, 2)).toEqual([
      { date: "2026-11-13", amount: PAY },
      { date: "2026-10-30", amount: PAY },
    ]);
  });

  it("plans a coming paycheck on the hours behind it, with usual hours for a week not in yet", async () => {
    await db.insert(paySetup).values({ userId: DEMO_USER_ID, seriesKey: KEY, weekStartDay: 0, gapDays: 6 });
    await db.insert(payRates).values({ id: "rate-1", userId: DEMO_USER_ID, fromWeek: "2026-10-04", cents: 4500 });
    const hours: [string, number][] = [
      ["2026-10-11", 40],
      ["2026-10-18", 40],
      ["2026-10-25", 40],
      ["2026-11-01", 40],
      ["2026-11-08", 30],
    ];
    await db.insert(workHours).values(hours.map(([weekStart, h]) => ({ id: `hours-${weekStart}`, userId: DEMO_USER_ID, weekStart, hundredths: h * 100 })));

    // Two paychecks learned from: 80 h at $45 = $3,600 gross each, $2,846.32 landed.
    const expected = Math.round((PAY / 360_000) * (70 * 4500));
    const b = await getBudget(ctx, "2026-11");
    const p = b.paychecks.find((x) => x.date === "2026-11-27")!;
    expect(p).toMatchObject({ source: "hours", amount: expected, usual: PAY });
    expect(p.estimate!.weeks).toEqual([
      { weekStart: "2026-11-08", hours: 30, usual: false },
      { weekStart: "2026-11-15", hours: 40, usual: true },
    ]);
    // The month is planned on it.
    expect(b.plan.income - incomeBefore).toBe(expected - PAY);
    expect(b.hours).toMatchObject({
      setup: { seriesKey: KEY, seriesName: "Halden Studio Payroll", weekStartDay: 0, gapDays: 6 },
      rate: { fromWeek: "2026-10-04", cents: 4500 },
      usual: 40,
      model: { points: 2, within: 0 },
      candidate: null,
    });
    // The weeks behind paychecks still to come that have started, and those behind the latest paychecks in.
    expect(b.hours.weeks).toEqual([
      { weekStart: "2026-11-08", hours: 30, payday: "2026-11-27" },
      { weekStart: "2026-11-15", hours: null, payday: "2026-11-27" },
    ]);
    expect(b.hours.earlier.slice(0, 2)).toEqual([
      { weekStart: "2026-10-25", hours: 40, payday: "2026-11-13" },
      { weekStart: "2026-11-01", hours: 40, payday: "2026-11-13" },
    ]);
  });

  it("lets the owner's own amount win, and clearing it goes back to the hours", async () => {
    const estimate = (await coming()).amount;
    await setPaycheck(ctx, KEY, "2026-11-27", 200_000);
    expect(await coming()).toMatchObject({ source: "set", amount: 200_000, adjusted: true, estimate: { amount: estimate } });
    await setPaycheck(ctx, KEY, "2026-11-27", null);
    expect(await coming()).toMatchObject({ source: "hours", amount: estimate });
  });

  it("plans on the usual hours for a coming paycheck with none of its weeks in", async () => {
    await db.delete(workHours).where(eq(workHours.id, "hours-2026-11-08"));
    const p = await coming();
    expect(p.source).toBe("hours");
    expect(p.estimate!.weeks.every((w) => w.usual && w.hours === 40)).toBe(true);
    expect(p.amount).toBe(PAY);
  });
});

describe("saving hours, the setup and the rate", () => {
  const setup = { seriesKey: KEY, weekStartDay: 0 as const, gapDays: 6 };
  const hoursWins = async (ref: string) => (await db.select().from(playerWins).where(and(eq(playerWins.userId, DEMO_USER_ID), eq(playerWins.kind, "hours"), eq(playerWins.ref, ref)))).length;
  const stored = async (weekStart: string) => (await db.select().from(workHours).where(and(eq(workHours.userId, DEMO_USER_ID), eq(workHours.weekStart, weekStart))))[0]?.hundredths;

  beforeAll(clearHoursRows);

  it("sets up from the weeks behind past paychecks, and the estimate follows", async () => {
    await setupHours(ctx, { ...setup, rates: [{ fromWeek: "2026-10-25", cents: 4500 }], weeks: [{ weekStart: "2026-10-25", hours: 40 }, { weekStart: "2026-11-01", hours: 40 }] });
    const b = await getBudget(ctx, "2026-11");
    expect(b.hours).toMatchObject({ setup: { seriesKey: KEY, weekStartDay: 0, gapDays: 6 }, rate: { fromWeek: "2026-10-25", cents: 4500 }, model: { points: 1, within: null } });
    expect(b.paychecks.find((p) => p.date === "2026-11-27")!.source).toBe("hours");
  });

  it("saves a week's hours with what was there before (for Undo), and counts the win once a week", async () => {
    expect(await setWeekHours(ctx, "2026-11-08", 34.5)).toEqual({ previous: null });
    expect(await stored("2026-11-08")).toBe(3450);
    expect(await setWeekHours(ctx, "2026-11-08", 30)).toEqual({ previous: 34.5 });
    expect(await hoursWins("week:2026-11-08")).toBe(1);
    expect((await coming()).estimate!.weeks[0]).toEqual({ weekStart: "2026-11-08", hours: 30, usual: false });
    expect(await setWeekHours(ctx, "2026-11-08", null)).toEqual({ previous: 30 });
    expect(await stored("2026-11-08")).toBeUndefined();
    expect(await hoursWins("week:2026-11-08")).toBe(0);
  });

  it("refuses hours, weeks, paychecks and rates it can't use", async () => {
    await expect(setWeekHours(ctx, "2026-11-08", 101)).rejects.toThrow(/hours/i);
    await expect(setWeekHours(ctx, "2026-11-08", 30.125)).rejects.toThrow(/hours/i);
    await expect(setWeekHours(ctx, "2026-11-08", -1)).rejects.toThrow(/hours/i);
    await expect(setWeekHours(ctx, "2026-11-11", 30)).rejects.toThrow(/week/i);
    await expect(setWeekHours(ctx, "2026-04-05", 30)).rejects.toThrow(/week/i);
    await expect(setWeekHours(ctx, "2026-12-13", 30)).rejects.toThrow(/week/i);
    await expect(setupHours(ctx, { ...setup, seriesKey: "in:someone elses payroll", rates: [], weeks: [] })).rejects.toThrow(/paycheck/i);
    await expect(setupHours(ctx, { ...setup, gapDays: 40, rates: [], weeks: [] })).rejects.toThrow(/weeks/i);
    await expect(setPayRate(ctx, 50, "2026-11-15")).rejects.toThrow(/rate/i);
    await expect(setPayRate(ctx, 60_000, "2026-11-15")).rejects.toThrow(/rate/i);
  });

  it("changes the rate from a week on, with Undo", async () => {
    expect(await setPayRate(ctx, 5000, "2026-11-15")).toEqual({ previous: null });
    expect((await getBudget(ctx, "2026-11")).hours.rate).toEqual({ fromWeek: "2026-11-15", cents: 5000 });
    expect(await setPayRate(ctx, null, "2026-11-15")).toEqual({ previous: 5000 });
    expect((await getBudget(ctx, "2026-11")).hours.rate).toEqual({ fromWeek: "2026-10-25", cents: 4500 });
  });

  it("starts over with Undo: clearing hands back everything, and setting up with it restores it", async () => {
    await setWeekHours(ctx, "2026-11-08", 36);
    const removed = await clearHours(ctx);
    expect(removed).toMatchObject({ ...setup, rates: [{ fromWeek: "2026-10-25", cents: 4500 }] });
    expect(removed!.weeks).toHaveLength(3);
    expect((await getBudget(ctx, "2026-11")).hours.setup).toBeNull();
    expect((await coming()).source).toBe("usual");
    await setupHours(ctx, removed!);
    expect((await coming()).estimate!.weeks[0]).toEqual({ weekStart: "2026-11-08", hours: 36, usual: false });
    expect(await clearHours(ctx)).not.toBeNull();
    expect(await clearHours(ctx)).toBeNull();
    await setupHours(ctx, removed!);
  });

  it("only ever touches the person's own hours", async () => {
    await db.insert(users).values({ id: "hours-other", email: "hours-other@example.com", name: "Other" }).onConflictDoNothing();
    await db.insert(workHours).values({ id: "other-week", userId: "hours-other", weekStart: "2026-11-08", hundredths: 1000 }).onConflictDoNothing();
    await setWeekHours(ctx, "2026-11-08", 20);
    await clearHours(ctx);
    expect((await db.select().from(workHours).where(eq(workHours.userId, "hours-other")))[0]?.hundredths).toBe(1000);
    await db.delete(users).where(eq(users.id, "hours-other"));
  });
});

describe("the weekly review and Nickel", () => {
  beforeAll(() => setupHours(ctx, { seriesKey: KEY, weekStartDay: 0, gapDays: 6, rates: [{ fromWeek: "2026-10-25", cents: 4500 }], weeks: [{ weekStart: "2026-10-25", hours: 40 }, { weekStart: "2026-11-01", hours: 40 }] }));

  it("asks for last week's hours in the check-in until they're in", async () => {
    // Today is Thu Nov 19: last week started Sun Nov 8.
    expect((await getRecap(ctx)).ahead!.hours).toEqual({ lastWeek: "2026-11-08", done: false });
    await setWeekHours(ctx, "2026-11-08", 32);
    expect((await getRecap(ctx)).ahead!.hours).toEqual({ lastWeek: "2026-11-08", done: true });
  });

  it("has Nickel answer at the end of the month too, when the next paycheck is next month's", async () => {
    // Nov 28, with the Nov 27 paycheck in: November's are all in, so the next is Dec 11 (the 30th's interest isn't a paycheck).
    await db.insert(transactions).values({ id: "hours-test-pay-1127", userId: DEMO_USER_ID, accountId: "demo-checking", date: "2026-11-27", name: "Halden Studio Payroll", amount: PAY, category: "income" });
    try {
      const answer = await askNickel({ ...ctx, today: "2026-11-28" }, "how much will my next paycheck be?");
      expect(answer?.text).toMatch(/^About \$[\d,.]+ on Dec 11, from your hours \(40 usual and 40 usual\)\.$/);
    } finally {
      await db.delete(transactions).where(eq(transactions.id, "hours-test-pay-1127"));
    }
  });

  it("has Nickel say what the next paycheck should be, from the hours", async () => {
    const answer = await askNickel(ctx, "how much will my next paycheck be?");
    expect(answer?.text).toMatch(/^About \$[\d,.]+ on Nov 27, from your hours \(32 and 40 usual\)\.$/);
  });
});

describe("the hours routes", () => {
  // In sample mode every request first readies the sample household for the real today, so these go by it.
  const none = { params: Promise.resolve({}) };
  const realToday = demoToday();
  const week = weekStartOf(realToday, 0);
  let live: Ctx;
  // The routes go by the sample household here, even when the suite runs against real Postgres in real-accounts mode.
  const mode = process.env.DEMO_MODE;
  afterAll(() => {
    if (mode === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = mode;
  });
  beforeAll(async () => {
    process.env.DEMO_MODE = "1";
    await ensureDemo(db);
    live = { ...ctx, today: realToday };
    await setupHours(live, { seriesKey: KEY, weekStartDay: 0, gapDays: 6, rates: [], weeks: [] });
  });
  const call = (method: string, path: string, body?: unknown) =>
    new Request(`http://localhost${path}`, { method, headers: { origin: "http://localhost", host: "localhost", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  it("saves a week's hours and a rate, and turns junk away", async () => {
    const saved = await hoursRoute(call("PUT", "/api/hours", { weekStart: week, hours: 31.25 }), none);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ previous: null });
    expect((await db.select().from(workHours).where(and(eq(workHours.userId, DEMO_USER_ID), eq(workHours.weekStart, week))))[0]?.hundredths).toBe(3125);
    expect((await hoursRoute(call("PUT", "/api/hours", { weekStart: week, hours: "lots" }), none)).status).toBe(400);
    expect((await rateRoute(call("PUT", "/api/hours/rate", { fromWeek: week, cents: 4800 }), none)).status).toBe(200);
    expect((await rateRoute(call("PUT", "/api/hours/rate", { fromWeek: week, cents: 10 }), none)).status).toBe(400);
  });

  it("starts over and hands back what it removed", async () => {
    const res = await startOverRoute(call("DELETE", "/api/hours"), none);
    expect(res.status).toBe(200);
    expect((await res.json()).removed).toMatchObject({ seriesKey: KEY, rates: [{ fromWeek: week, cents: 4800 }], weeks: [{ weekStart: week, hours: 31.25 }] });
  });
});
