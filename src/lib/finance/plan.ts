import { addDays, dayOfMonth, diffDays, eachDay, monthEnd, monthStart, type ISODate } from "../dates";
import { isPay, seriesKeyFor, upcomingBetween, type RecurringSeries, type TxLike } from "./recurring";

/**
 * The month plan answers "how much can I still spend this month?" and lays
 * the month out day by day: what came in, what went out, and what is still
 * expected before the month ends.
 */

export type DayEvent = {
  name: string;
  amount: number;
  /** income | bill | everyday */
  type: "income" | "bill" | "everyday";
  /** False for projected events that haven’t happened yet. */
  settled: boolean;
};

export type PlanDay = {
  date: ISODate;
  income: number;
  bills: number;
  everyday: number;
  /** True for days after today: values are expectations, not history. */
  projected: boolean;
  events: DayEvent[];
};

export type MonthPlan = {
  month: string;
  today: ISODate;
  /** Income received so far plus paychecks still expected this month. */
  incomeExpected: number;
  incomeReceived: number;
  /** Of what's come in, the paychecks. The rest is other money in: a tax refund, interest, a gift. */
  incomePay: number;
  /** Bills (necessities) paid so far plus those still due this month. Extras are everyday spending. */
  billsExpected: number;
  billsPaid: number;
  /** What goals are set to put aside each month. */
  savingsPlanned: number;
  /** Spending this month that isn’t a bill (Extras like Netflix count here). */
  everydaySpent: number;
  /** incomeExpected − billsExpected − savingsPlanned − everydaySpent */
  leftToSpend: number;
  daysLeft: number;
  /** leftToSpend spread over the days remaining, including today. */
  perDay: number;
  days: PlanDay[];
};

export function buildMonthPlan(args: {
  month: string;
  today: ISODate;
  /** All non-transfer transactions dated inside the month. */
  transactions: TxLike[];
  recurring: RecurringSeries[];
  savingsPlanned: number;
  /** Every bill payment: repeating bills, and anything else spent on a necessity (rent, insurance…). */
  billIds?: ReadonlySet<string>;
  /**
   * What usually comes in a month (recent months' income). A budget goes by what's expected this month,
   * not only what's arrived: with no regular paycheck recognised, the rest of the usual is expected by
   * the month's end.
   */
  usualIncome?: number;
  /** What the owner expects particular coming paychecks to be ("this one's lighter"), keyed "seriesKey|date". */
  incomeAdjust?: ReadonlyMap<string, number>;
}): MonthPlan {
  const { month, today, transactions, recurring, savingsPlanned, billIds, usualIncome = 0, incomeAdjust } = args;
  const start = monthStart(month);
  const end = monthEnd(month);

  const recurringTxIds = new Map<string, RecurringSeries>();
  for (const s of recurring) for (const h of s.history) recurringTxIds.set(h.id, s);
  // A paycheck is known by the bank's name for it: a series keeps only its latest payments to hand.
  const payKeys = new Set(recurring.filter(isPay).map((s) => s.key));

  const days = new Map<ISODate, PlanDay>(
    eachDay(start, end).map((date) => [date, { date, income: 0, bills: 0, everyday: 0, projected: date > today, events: [] }]),
  );

  let incomeReceived = 0;
  let incomePay = 0;
  let billsPaid = 0;
  let everydaySpent = 0;

  for (const t of transactions) {
    const day = days.get(t.date);
    if (!day || t.category === "transfer") continue;
    const series = recurringTxIds.get(t.id);
    if (t.category === "income") {
      incomeReceived += t.amount;
      if (payKeys.has(seriesKeyFor(t.name, t.amount))) incomePay += t.amount;
      day.income += t.amount;
      day.events.push({ name: t.name, amount: t.amount, type: "income", settled: true });
    } else if ((series && series.kind !== "income") || billIds?.has(t.id)) {
      billsPaid += -t.amount;
      day.bills += -t.amount;
      day.events.push({ name: t.name, amount: t.amount, type: "bill", settled: true });
    } else {
      // A refund lands here with a positive amount and lowers the total.
      everydaySpent += -t.amount;
      day.everyday += -t.amount;
      day.events.push({ name: t.name, amount: t.amount, type: "everyday", settled: true });
    }
  }

  // Still to come this month. A bill that was due earlier this month but hasn’t
  // shown up yet is treated as due today rather than silently dropped.
  let incomeUpcoming = 0;
  let billsUpcoming = 0;
  const from = today < start ? start : today;
  for (const s of recurring) {
    if (!s.active) continue;
    const lateFrom = addDays(from, -10) < start ? start : addDays(from, -10);
    for (const due of upcomingBetween(s, lateFrom, end)) {
      const date = due < from ? from : due;
      const day = days.get(date);
      if (!day) continue;
      if (s.kind === "income") {
        const amount = incomeAdjust?.get(`${s.key}|${due}`) ?? s.amount;
        incomeUpcoming += amount;
        day.income += amount;
        day.events.push({ name: s.name, amount, type: "income", settled: false });
      } else {
        billsUpcoming += -s.amount;
        day.bills += -s.amount;
        day.events.push({ name: s.name, amount: s.amount, type: "bill", settled: false });
      }
    }
  }

  // No regular paycheck recognised (yet), but money usually comes in: the rest of the usual is expected.
  if (today <= end && usualIncome > incomeReceived + incomeUpcoming && !recurring.some((s) => s.kind === "income" && s.active)) {
    const rest = usualIncome - incomeReceived - incomeUpcoming;
    const day = days.get(end);
    if (day) {
      incomeUpcoming += rest;
      day.income += rest;
      day.events.push({ name: "Usual income", amount: rest, type: "income", settled: false });
    }
  }
  const incomeExpected = incomeReceived + incomeUpcoming;
  const billsExpected = billsPaid + billsUpcoming;
  const leftToSpend = incomeExpected - billsExpected - savingsPlanned - everydaySpent;
  const daysLeft = today > end ? 0 : today < start ? dayOfMonth(end) : diffDays(end, today) + 1;

  return {
    month,
    today,
    incomeExpected,
    incomeReceived,
    incomePay,
    billsExpected,
    billsPaid,
    savingsPlanned,
    everydaySpent,
    leftToSpend,
    daysLeft,
    perDay: daysLeft > 0 ? Math.round(leftToSpend / daysLeft) : 0,
    days: [...days.values()],
  };
}

export type CategoryTotal = { category: string; spent: number };

/** Spending per category (positive cents), largest first. Ignores transfers and income. */
export function spendingByCategory(transactions: Pick<TxLike, "amount" | "category">[]): CategoryTotal[] {
  const totals = new Map<string, number>();
  for (const t of transactions) {
    if (t.category === "transfer" || t.category === "income") continue;
    // Refunds reduce the category they came from.
    totals.set(t.category, (totals.get(t.category) ?? 0) - t.amount);
  }
  return [...totals.entries()]
    .map(([category, spent]) => ({ category, spent }))
    .filter((c) => c.spent > 0)
    .sort((a, b) => b.spent - a.spent);
}

/**
 * What's come in, split into paychecks and other money (a tax refund, money someone sent, interest), so a
 * lighter month of pay still shows when something else fills the gap. Null when there's nothing to tell
 * apart: no paycheck recognised, or under $20 of other money.
 */
export function incomeSplit(received: number, pay: number | undefined): { pay: number; other: number } | null {
  if (!pay || pay <= 0) return null;
  const other = received - pay;
  return other >= 2000 ? { pay, other } : null;
}
