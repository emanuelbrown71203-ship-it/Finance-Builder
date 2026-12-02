import { addDays, weekday, type ISODate } from "../dates";

/*
 * A paycheck worked out from the hours behind it. The bank only shows what lands (take-home), so what
 * comes out for taxes and benefits is learned: the hours behind past paychecks are paired with what those
 * paychecks deposited, and fitted as take-home = keep × gross − fixed (a share kept after taxes, less fixed
 * deductions like benefits). Gross is hours × the hourly rate, or just paid hours with no rate given.
 * Pure: worked out on read, never stored.
 */

/** The work week's first day: 0 = Sunday, 1 = Monday. */
export type WeekStartDay = 0 | 1;
/** Which paycheck the hours are for, when the work week starts, and how many days after a pay period ends its paycheck comes. */
export type PaySetup = { seriesKey: string; weekStartDay: WeekStartDay; gapDays: number };
/** One work week's hours, keyed by the week's first day. */
export type WorkWeek = { weekStart: ISODate; hours: number };
/** An hourly rate in cents, from the week it starts. */
export type PayRate = { fromWeek: ISODate; cents: number };
/** What's been learned: take-home = keep × gross − fixed, gross in cents ("dollars") or paid hours ("hours"). */
export type PayModel = { unit: "dollars" | "hours"; keep: number; fixed: number; points: number; within: number | null };
export type HoursEstimate = { date: ISODate; amount: number; weeks: { weekStart: ISODate; hours: number; usual: boolean }[]; within: number | null; points: number };

const MAX_POINTS = 6;

/** Hours over 40 in a week count time and a half. */
export function paidHours(hours: number): number {
  return Math.min(hours, 40) + 1.5 * Math.max(0, hours - 40);
}

export function weekStartOf(date: ISODate, day: WeekStartDay): ISODate {
  return addDays(date, -((weekday(date) - day + 7) % 7));
}

/** The weekday a work week ends on: Saturday for Sunday weeks, Sunday for Monday weeks. */
const lastDayOf = (day: WeekStartDay) => (day + 6) % 7;

/** The week end just before payday, and the one a week earlier: what a paycheck might pay up to. */
export function periodEndChoices(payday: ISODate, day: WeekStartDay): [ISODate, ISODate] {
  let end = addDays(payday, -1);
  while (weekday(end) !== lastDayOf(day)) end = addDays(end, -1);
  return [end, addDays(end, -7)];
}

/**
 * The first days of the two weeks a paycheck pays for, earlier first. A deposit a day or two early or late
 * (a holiday) still lands on the same pay period: the period end is the week end nearest payday − gap.
 */
export function payWeeks(payday: ISODate, setup: PaySetup): [ISODate, ISODate] {
  const target = addDays(payday, -setup.gapDays);
  let end = target;
  for (let shift = -3; shift <= 3; shift++) {
    const d = addDays(target, shift);
    if (weekday(d) === lastDayOf(setup.weekStartDay)) end = d;
  }
  return [addDays(end, -13), addDays(end, -6)];
}

/** The rate in effect for a week: the latest one from that week or before it, or the earliest one for weeks before any. */
export function rateFor(weekStart: ISODate, rates: PayRate[]): number | null {
  if (rates.length === 0) return null;
  const sorted = [...rates].sort((a, b) => (a.fromWeek < b.fromWeek ? -1 : a.fromWeek > b.fromWeek ? 1 : 0));
  let rate = sorted[0].cents;
  for (const r of sorted) if (r.fromWeek <= weekStart) rate = r.cents;
  return rate;
}

/** When a rate can start: this week, or one of the eight before it (a raise is often noticed late). Newest first. */
export function rateWeekChoices(today: ISODate, day: WeekStartDay): ISODate[] {
  const thisWeek = weekStartOf(today, day);
  return Array.from({ length: 9 }, (_, i) => addDays(thisWeek, -7 * i));
}

/** Usual hours: the middle of the six latest weeks entered. */
export function usualHours(weeks: WorkWeek[]): number | null {
  const latest = [...weeks].sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1)).slice(0, MAX_POINTS).map((w) => w.hours).sort((a, b) => a - b);
  if (latest.length === 0) return null;
  const mid = Math.floor(latest.length / 2);
  return latest.length % 2 ? latest[mid] : (latest[mid - 1] + latest[mid]) / 2;
}

/** Hours as typed on a phone: "34", "34.5" or "34,5"; 0 to 100, at most two decimals. */
export function parseHours(text: string): number | null {
  const t = text.trim().replace(",", ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n <= 100 ? n : null;
}

/** A paycheck's gross: rate × paid hours each week (in cents), or just the paid hours with no rate. */
function grossOf(weeks: { weekStart: ISODate; hours: number }[], rates: PayRate[]): number {
  return weeks.reduce((sum, w) => sum + paidHours(w.hours) * (rates.length ? rateFor(w.weekStart, rates)! : 1), 0);
}

type Point = { gross: number; net: number };

/** keep and fixed from these points: the straight-line fit when it's believable, else the simple share. */
function fit(points: Point[], unit: PayModel["unit"]): { keep: number; fixed: number } {
  const totalGross = points.reduce((s, p) => s + p.gross, 0);
  const simple = { keep: totalGross > 0 ? points.reduce((s, p) => s + p.net, 0) / totalGross : 0, fixed: 0 };
  if (points.length < 3) return simple;
  const grosses = points.map((p) => p.gross);
  if (Math.min(...grosses) <= 0 || Math.max(...grosses) / Math.min(...grosses) < 1.1) return simple;
  const g = totalGross / points.length;
  const n = points.reduce((s, p) => s + p.net, 0) / points.length;
  const keep = points.reduce((s, p) => s + (p.gross - g) * (p.net - n), 0) / points.reduce((s, p) => s + (p.gross - g) ** 2, 0);
  const fixed = keep * g - n;
  if (fixed < 0 || keep <= 0 || (unit === "dollars" && (keep < 0.4 || keep > 1))) return simple;
  return { keep, fixed };
}

/**
 * What's learned from past paychecks: the six latest that came in with hours for both their weeks. Null
 * when there's none to learn from. "within" is how far off each would have been if predicted from the
 * others, on average, rounded to the dollar (null with only one).
 */
export function learnPay(args: { setup: PaySetup; paychecks: { date: ISODate; amount: number }[]; weeks: WorkWeek[]; rates: PayRate[] }): PayModel | null {
  const { setup, rates } = args;
  const hours = new Map(args.weeks.map((w) => [w.weekStart, w.hours]));
  const unit: PayModel["unit"] = rates.length ? "dollars" : "hours";
  const points: Point[] = [];
  for (const p of [...args.paychecks].filter((x) => x.amount > 0).sort((a, b) => (a.date < b.date ? 1 : -1))) {
    const weeks = payWeeks(p.date, setup).map((weekStart) => ({ weekStart, hours: hours.get(weekStart) }));
    if (weeks.some((w) => w.hours === undefined)) continue;
    const gross = grossOf(weeks as WorkWeek[], rates);
    // No hours behind it (paid leave entered as 0): it can't say what's kept of anything.
    if (gross <= 0) continue;
    points.push({ gross, net: p.amount });
    if (points.length === MAX_POINTS) break;
  }
  if (points.length === 0) return null;
  const { keep, fixed } = fit(points, unit);
  let within: number | null = null;
  if (points.length >= 2) {
    const gaps = points.map((p, i) => {
      const others = fit(
        points.filter((_, j) => j !== i),
        unit,
      );
      return Math.abs(others.keep * p.gross - others.fixed - p.net);
    });
    within = Math.round(gaps.reduce((s, x) => s + x, 0) / gaps.length / 100) * 100;
  }
  return { unit, keep, fixed, points: points.length, within };
}

/** A coming paycheck from its two weeks' hours (usual hours for a week not in yet). Null with no hours to go by. */
export function estimatePaycheck(args: { date: ISODate; setup: PaySetup; model: PayModel; weeks: WorkWeek[]; rates: PayRate[] }): HoursEstimate | null {
  const { date, setup, model, rates } = args;
  const usual = usualHours(args.weeks);
  if (usual === null) return null;
  const hours = new Map(args.weeks.map((w) => [w.weekStart, w.hours]));
  const weeks = payWeeks(date, setup).map((weekStart) => {
    const h = hours.get(weekStart);
    return { weekStart, hours: h ?? usual, usual: h === undefined };
  });
  const gross = grossOf(weeks, model.unit === "dollars" ? rates : []);
  return { date, amount: Math.max(0, Math.round(model.keep * gross - model.fixed)), weeks, within: model.within, points: model.points };
}
