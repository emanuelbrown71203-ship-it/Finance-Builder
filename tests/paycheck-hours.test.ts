import { describe, expect, it } from "vitest";
import { estimatePaycheck, learnPay, paidHours, parseHours, payWeeks, periodEndChoices, rateFor, rateWeekChoices, usualHours, weekStartOf, type PayRate, type PaySetup, type WorkWeek } from "@/lib/finance/paycheck-hours";

// Paid every other Wednesday, for the two Sunday–Saturday weeks ending the Saturday before (4 days earlier).
const setup: PaySetup = { seriesKey: "in:team members", weekStartDay: 0, gapDays: 4 };

/** Both weeks behind a payday, as work weeks with these hours. */
function weeksOf(payday: string, a: number, b: number): WorkWeek[] {
  const [w1, w2] = payWeeks(payday, setup);
  return [
    { weekStart: w1, hours: a },
    { weekStart: w2, hours: b },
  ];
}

describe("hours and weeks", () => {
  it("counts hours past 40 in a week at time and a half", () => {
    expect(paidHours(38)).toBe(38);
    expect(paidHours(40)).toBe(40);
    expect(paidHours(44)).toBe(46);
    expect(paidHours(0)).toBe(0);
  });

  it("finds the first day of a work week, Sunday or Monday", () => {
    expect(weekStartOf("2026-11-25", 0)).toBe("2026-11-22");
    expect(weekStartOf("2026-11-22", 0)).toBe("2026-11-22");
    expect(weekStartOf("2026-11-25", 1)).toBe("2026-11-23");
    expect(weekStartOf("2026-11-22", 1)).toBe("2026-11-16");
  });

  it("offers the week end just before payday, and the one a week earlier", () => {
    expect(periodEndChoices("2026-11-25", 0)).toEqual(["2026-11-21", "2026-11-14"]);
    expect(periodEndChoices("2026-11-25", 1)).toEqual(["2026-11-22", "2026-11-15"]);
  });

  it("knows which two weeks a paycheck pays for", () => {
    expect(payWeeks("2026-11-25", setup)).toEqual(["2026-11-08", "2026-11-15"]);
    expect(payWeeks("2026-12-09", setup)).toEqual(["2026-11-22", "2026-11-29"]);
  });

  it("payWeeks snaps an early or late deposit to the same pay period", () => {
    expect(payWeeks("2026-11-24", setup)).toEqual(["2026-11-08", "2026-11-15"]);
    expect(payWeeks("2026-11-27", setup)).toEqual(["2026-11-08", "2026-11-15"]);
  });

  it("uses the rate in effect each week, and the earliest rate for weeks before any", () => {
    const rates: PayRate[] = [
      { fromWeek: "2026-11-01", cents: 1700 },
      { fromWeek: "2026-11-15", cents: 1800 },
    ];
    expect(rateFor("2026-11-08", rates)).toBe(1700);
    expect(rateFor("2026-11-15", rates)).toBe(1800);
    expect(rateFor("2026-12-06", rates)).toBe(1800);
    expect(rateFor("2026-10-04", rates)).toBe(1700);
    expect(rateFor("2026-11-08", [])).toBeNull();
  });

  it("takes usual hours as the middle of the six latest weeks", () => {
    const weeks = ["2026-10-04", "2026-10-11", "2026-10-18", "2026-10-25", "2026-11-01", "2026-11-08", "2026-11-15"].map((weekStart, i) => ({ weekStart, hours: [10, 30, 32, 34, 36, 38, 40][i] }));
    // The oldest week (10 h) is past the six latest; the middle of 30–40 is 35.
    expect(usualHours(weeks)).toBe(35);
    expect(usualHours([])).toBeNull();
  });

  it("offers this week and the eight before it for when a rate starts, newest first", () => {
    const weeks = rateWeekChoices("2026-11-25", 0);
    expect(weeks).toHaveLength(9);
    expect(weeks[0]).toBe("2026-11-22");
    expect(weeks[1]).toBe("2026-11-15");
    expect(weeks[8]).toBe("2026-09-27");
    expect(rateWeekChoices("2026-11-25", 1)[0]).toBe("2026-11-23");
  });

  it("reads hours as typed on a phone", () => {
    expect(parseHours("34")).toBe(34);
    expect(parseHours(" 34.5 ")).toBe(34.5);
    expect(parseHours("34,5")).toBe(34.5);
    expect(parseHours("0")).toBe(0);
    expect(parseHours("101")).toBeNull();
    expect(parseHours("34.125")).toBeNull();
    expect(parseHours("")).toBeNull();
    expect(parseHours("abc")).toBeNull();
    expect(parseHours("-2")).toBeNull();
  });
});

describe("learning take-home from past paychecks", () => {
  const rates: PayRate[] = [{ fromWeek: "2026-01-04", cents: 2000 }];

  it("with one or two paychecks, keeps the simple share of gross", () => {
    // 80 h at $20 = $1,600 gross; $1,200 landed: 75% kept.
    const model = learnPay({ setup, paychecks: [{ date: "2026-11-25", amount: 120_000 }], weeks: weeksOf("2026-11-25", 40, 40), rates });
    expect(model).toMatchObject({ unit: "dollars", fixed: 0, points: 1, within: null });
    expect(model!.keep).toBeCloseTo(0.75, 6);
  });

  it("with three spread paychecks, learns a share kept and a fixed amount taken", () => {
    // take-home = 0.8 × gross − $50.
    const paydays = [
      ["2026-10-28", 30, 30],
      ["2026-11-10", 40, 40],
      ["2026-11-25", 35, 25],
    ] as const;
    const weeks = paydays.flatMap(([d, a, b]) => weeksOf(d, a, b));
    const paychecks = paydays.map(([date, a, b]) => ({ date, amount: Math.round(0.8 * (a + b) * 2000 - 5000) }));
    const model = learnPay({ setup, paychecks, weeks, rates })!;
    expect(model.points).toBe(3);
    expect(model.keep).toBeCloseTo(0.8, 4);
    expect(model.fixed).toBeCloseTo(5000, 0);
  });

  it("falls back to the simple share when the fit says something is added, not taken", () => {
    // take-home = 0.6 × gross + $100: a negative fixed amount isn't believable.
    const paydays = [
      ["2026-10-28", 30, 30],
      ["2026-11-10", 40, 40],
      ["2026-11-25", 35, 25],
    ] as const;
    const weeks = paydays.flatMap(([d, a, b]) => weeksOf(d, a, b));
    const paychecks = paydays.map(([date, a, b]) => ({ date, amount: Math.round(0.6 * (a + b) * 2000 + 10_000) }));
    const model = learnPay({ setup, paychecks, weeks, rates })!;
    expect(model.fixed).toBe(0);
    const net = paychecks.reduce((s, p) => s + p.amount, 0);
    expect(model.keep).toBeCloseTo(net / (200 * 2000), 6);
  });

  it("measures how sure it is by predicting each paycheck from the others", () => {
    const paydays = [
      ["2026-11-10", 40, 40],
      ["2026-11-25", 30, 30],
    ] as const;
    const weeks = paydays.flatMap(([d, a, b]) => weeksOf(d, a, b));
    // $1,200 from 80 h, $960 from 60 h would fit exactly; $1,000 makes them disagree.
    const paychecks = [
      { date: "2026-11-10", amount: 120_000 },
      { date: "2026-11-25", amount: 100_000 },
    ];
    const model = learnPay({ setup, paychecks, weeks, rates })!;
    // From the first alone (75%), the second would be $900 (off $100); from the second (83.3%), the first $1,333.33 (off $133.33).
    expect(model.within).toBe(11_700);
  });

  it("skips a paycheck that's missing a week's hours", () => {
    const weeks = [...weeksOf("2026-11-10", 40, 40), { weekStart: payWeeks("2026-11-25", setup)[0], hours: 30 }];
    const model = learnPay({ setup, paychecks: [{ date: "2026-11-10", amount: 120_000 }, { date: "2026-11-25", amount: 50_000 }], weeks, rates })!;
    expect(model.points).toBe(1);
    expect(model.keep).toBeCloseTo(0.75, 6);
  });

  it("learns take-home per paid hour when there's no rate", () => {
    const model = learnPay({ setup, paychecks: [{ date: "2026-11-25", amount: 120_000 }], weeks: weeksOf("2026-11-25", 40, 40), rates: [] })!;
    expect(model.unit).toBe("hours");
    expect(model.keep).toBeCloseTo(1500, 6);
  });

  it("earliest rate covers earlier weeks, so a rate added later turns every paycheck into dollars together", () => {
    const weeks = [...weeksOf("2026-11-10", 40, 40), ...weeksOf("2026-11-25", 40, 40)];
    const paychecks = [
      { date: "2026-11-10", amount: 120_000 },
      { date: "2026-11-25", amount: 120_000 },
    ];
    // The rate was only entered from the most recent week, but it covers the weeks before it too.
    const model = learnPay({ setup, paychecks, weeks, rates: [{ fromWeek: "2026-11-29", cents: 2000 }] })!;
    expect(model.unit).toBe("dollars");
    expect(model.points).toBe(2);
    expect(model.keep).toBeCloseTo(0.75, 6);
  });

  it("doesn't learn from a paycheck with no hours behind it (paid leave entered as 0)", () => {
    const weeks = [...weeksOf("2026-11-10", 40, 40), ...weeksOf("2026-11-25", 0, 0)];
    const paychecks = [
      { date: "2026-11-10", amount: 120_000 },
      { date: "2026-11-25", amount: 110_000 },
    ];
    const model = learnPay({ setup, paychecks, weeks, rates })!;
    expect(model.points).toBe(1);
    expect(model.keep).toBeCloseTo(0.75, 6);
  });

  it("has nothing to learn from without any paycheck's hours", () => {
    expect(learnPay({ setup, paychecks: [{ date: "2026-11-25", amount: 120_000 }], weeks: [], rates })).toBeNull();
  });

  it("uses only the six latest paychecks", () => {
    const paydays = ["2026-08-19", "2026-09-02", "2026-09-16", "2026-09-30", "2026-10-14", "2026-10-28", "2026-11-10"];
    const weeks = paydays.flatMap((d) => weeksOf(d, 40, 40));
    // The oldest landed at a very different share; it's left out.
    const paychecks = paydays.map((date, i) => ({ date, amount: i === 0 ? 10_000 : 120_000 }));
    const model = learnPay({ setup, paychecks, weeks, rates })!;
    expect(model.points).toBe(6);
    expect(model.keep).toBeCloseTo(0.75, 6);
  });
});

describe("a coming paycheck's estimate", () => {
  const rates: PayRate[] = [{ fromWeek: "2026-01-04", cents: 2000 }];
  const model = { unit: "dollars" as const, keep: 0.75, fixed: 0, points: 2, within: 2500 };

  it("uses the hours entered, and usual hours for a week not in yet", () => {
    const past = [...weeksOf("2026-11-10", 36, 38), ...weeksOf("2026-11-25", 36, 38)];
    const [w1, w2] = payWeeks("2026-12-09", setup);
    const est = estimatePaycheck({ date: "2026-12-09", setup, model, weeks: [...past, { weekStart: w1, hours: 30 }], rates })!;
    // Usual is the middle of 36, 38, 36, 38, 30 = 36; 30 h + 36 h at $20, 75% kept = $990.
    expect(est.weeks).toEqual([
      { weekStart: w1, hours: 30, usual: false },
      { weekStart: w2, hours: 36, usual: true },
    ]);
    expect(est.amount).toBe(99_000);
    expect(est.within).toBe(2500);
    expect(est.points).toBe(2);
  });

  it("pays overtime past 40 in a week", () => {
    const [w1, w2] = payWeeks("2026-12-09", setup);
    const est = estimatePaycheck({ date: "2026-12-09", setup, model, weeks: [{ weekStart: w1, hours: 44 }, { weekStart: w2, hours: 40 }], rates })!;
    // 46 + 40 paid hours × $20 × 75% = $1,290.
    expect(est.amount).toBe(129_000);
  });

  it("is never below nothing, even after fixed deductions on a week off", () => {
    const [w1, w2] = payWeeks("2026-12-09", setup);
    const est = estimatePaycheck({ date: "2026-12-09", setup, model: { ...model, fixed: 20_000 }, weeks: [{ weekStart: w1, hours: 0 }, { weekStart: w2, hours: 4 }], rates })!;
    expect(est.amount).toBe(0);
  });

  it("has no estimate with no hours at all to go by", () => {
    expect(estimatePaycheck({ date: "2026-12-09", setup, model, weeks: [], rates })).toBeNull();
  });
});
