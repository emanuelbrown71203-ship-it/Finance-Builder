import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb, type DB } from "@/db";
import { payRates, paySetup, workHours } from "@/db/schema";
import { seedDemo } from "@/db/seed";
import { DEMO_USER_ID } from "@/lib/config";
import type { Ctx } from "@/server/auth";
import { setPaycheck } from "@/server/mutations";
import { getBudget } from "@/server/queries";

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
  await clearHoursRows();
});

const coming = async () => (await getBudget(ctx, "2026-11")).paychecks.find((p) => p.date === "2026-11-27")!;

describe("coming paychecks planned from hours", () => {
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
