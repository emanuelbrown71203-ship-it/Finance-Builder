import { isOwnVaultMove } from "./categories";
import { addMonthsToMonth, diffDays, monthOf, type ISODate } from "./dates";
import { isRoundUp } from "./finance/names";
import { merchantKey } from "./finance/recurring";

/*
 * Streams of income the owner names ("Job", "Content creation"): what each has brought in this month,
 * this year and month by month, worked out from the deposits filed as income. Pure, so it's tested.
 */

/** A deposit counted as income, with the stream the owner put it in (if any). */
export type IncomeRow = { id: string; date: ISODate; amount: number; name: string; streamId: string | null };

export type IncomeTotals = {
  /** This calendar month. */
  month: number;
  /** This calendar year, and the one before. */
  year: number;
  lastYear: number;
  /** Everything on record. */
  all: number;
  count: number;
  last: ISODate | null;
  /** One total for each of `IncomeSummary.months`. */
  months: number[];
};

export type IncomeSummary = {
  /** The last twelve months ("2026-01"), oldest first, ending with this one. */
  months: string[];
  total: IncomeTotals;
  /** Every stream, the one that has brought in most this year first. One with nothing in it yet is still listed. */
  streams: ({ id: string; name: string } & IncomeTotals)[];
  /** Income with no stream (or one that has been removed since). */
  unlabelled: IncomeTotals;
};

/** The last twelve months ("2026-01"), oldest first, ending with this one. */
export const lastTwelveMonths = (today: ISODate): string[] => Array.from({ length: 12 }, (_, i) => addMonthsToMonth(monthOf(today), i - 11));

export function incomeSummary(rows: IncomeRow[], streams: { id: string; name: string }[], today: ISODate): IncomeSummary {
  const thisMonth = monthOf(today);
  const year = today.slice(0, 4);
  const lastYear = String(Number(year) - 1);
  const months = lastTwelveMonths(today);
  const at = new Map(months.map((m, i) => [m, i]));
  const empty = (): IncomeTotals => ({ month: 0, year: 0, lastYear: 0, all: 0, count: 0, last: null, months: months.map(() => 0) });
  const add = (t: IncomeTotals, r: IncomeRow) => {
    const month = r.date.slice(0, 7);
    if (month === thisMonth) t.month += r.amount;
    if (r.date.startsWith(year)) t.year += r.amount;
    if (r.date.startsWith(lastYear)) t.lastYear += r.amount;
    t.all += r.amount;
    t.count += 1;
    if (!t.last || r.date > t.last) t.last = r.date;
    const i = at.get(month);
    if (i !== undefined) t.months[i] += r.amount;
  };

  const total = empty();
  const unlabelled = empty();
  const by = new Map(streams.map((s) => [s.id, { ...s, ...empty() }]));
  for (const r of rows) {
    if (r.amount <= 0) continue;
    add(total, r);
    add((r.streamId ? by.get(r.streamId) : undefined) ?? unlabelled, r);
  }
  return { months, total, unlabelled, streams: [...by.values()].sort((a, b) => b.year - a.year || b.all - a.all || a.name.localeCompare(b.name)) };
}

/** Each calendar year's total, newest first. */
export function incomeByYear(rows: IncomeRow[]): { year: string; total: number; count: number }[] {
  const by = new Map<string, { total: number; count: number }>();
  for (const r of rows) {
    if (r.amount <= 0) continue;
    const y = by.get(r.date.slice(0, 4)) ?? { total: 0, count: 0 };
    by.set(r.date.slice(0, 4), { total: y.total + r.amount, count: y.count + 1 });
  }
  return [...by].map(([year, y]) => ({ year, ...y })).sort((a, b) => b.year.localeCompare(a.year));
}

/**
 * Who paid: deposits grouped by the bank's name for the payer, the latest first. `key` is what a stream
 * remembers a payer by (empty when the name has no letters to go by: that one can only be labelled alone),
 * and `txId` is the latest deposit, to label from.
 */
export type Payer = { key: string; name: string; count: number; total: number; last: ISODate; txId: string };

export function payersOf(rows: IncomeRow[], shown: (name: string) => string): Payer[] {
  const by = new Map<string, Payer>();
  for (const r of rows) {
    if (r.amount <= 0) continue;
    const key = merchantKey(r.name);
    const group = key || `=${r.name}`;
    const p = by.get(group);
    if (!p) by.set(group, { key, name: shown(r.name), count: 1, total: r.amount, last: r.date, txId: r.id });
    else {
      p.count += 1;
      p.total += r.amount;
      if (r.date > p.last) Object.assign(p, { last: r.date, txId: r.id, name: shown(r.name) });
    }
  }
  return [...by.values()].sort((a, b) => b.last.localeCompare(a.last) || b.total - a.total || a.name.localeCompare(b.name));
}

const SAYS_REFUND = /\b(refund(ed|s)?|return(ed|s)?|reversal|reversed|rebate)\b/i;
/** How far back a purchase can be for money from the same place to be taken for a refund of it. */
const REFUND_DAYS = 90;

/**
 * Whether money in that isn't income or a transfer reads as a refund: it came back on a card, the bank's
 * text says so, or at least that much was spent at the same place in the last ninety days. Anything else is
 * only "money in": a company the person pays can pay them too (a subscription and a creator payout).
 */
export function looksLikeRefund(deposit: { name: string; amount: number; date: ISODate; onCard: boolean; bankText: string }, spent: { name: string; amount: number; date: ISODate }[]): boolean {
  if (deposit.onCard) return true;
  if (SAYS_REFUND.test(`${deposit.name} ${deposit.bankText}`)) return true;
  const key = merchantKey(deposit.name);
  if (!key) return false;
  return spent.some((s) => {
    const ago = diffDays(deposit.date, s.date);
    return s.amount < 0 && -s.amount >= deposit.amount && ago >= 0 && ago <= REFUND_DAYS && merchantKey(s.name) === key;
  });
}

/**
 * Whether "every deposit from this payer" may take this one: money into a bank account from them, whatever the
 * bank filed it under. Never the person's own money moving (the savings side of a round-up is named after the
 * store; money to or from a vault), and never money back (on a card, or what the bank calls a refund). The
 * person can still put any one of those in a stream by hand.
 */
export function payerCanFile(t: { amount: number; accountType: string; category: string; name: string; bankText: string }): boolean {
  if (t.amount <= 0 || t.accountType !== "depository") return false;
  if (isOwnVaultMove(t.name) || isOwnVaultMove(t.bankText)) return false;
  if (isRoundUp({ amount: t.amount, category: t.category, name: t.name, rawName: t.bankText || null, accountType: t.accountType })) return false;
  return !SAYS_REFUND.test(`${t.name} ${t.bankText}`);
}

/** "3 deposits" */
export const deposits = (count: number) => (count === 0 ? "No deposits" : count === 1 ? "1 deposit" : `${count} deposits`);

/** What the Undo message says after a deposit, or every deposit from a payer, is put in a stream (or taken out: null). */
export function labelledMessage(stream: { name: string } | null, payer: string, every: boolean, labelled: number): string {
  if (!stream) return every ? `Stopped adding ${payer}. Those deposits still count as income.` : "Income stream removed.";
  if (!every) return `Counted as ${stream.name}.`;
  return `Every deposit from ${payer} counts as ${stream.name} now${labelled > 1 ? ` (${labelled} so far)` : ""}.`;
}
