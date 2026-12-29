import { addDays, addMonths, diffDays, formatShort, monthEnd, monthOf, type ISODate } from "../dates";
import { eventWhen, purchases } from "../events";
import { noSpendWeekOf } from "../finance/nospend";
import { incomeSplit } from "../finance/plan";

/*
 * Answering everyday questions said or typed to Nickel ("what's left to
 * spend?", "when's rent due?", "how much did I spend on dining?", "how's the
 * Japan goal?") from the person's own numbers, with plain rules: no AI
 * service, nothing sent anywhere. Pure, so it's tested.
 *
 * Like the rest of Nickel, it says what the numbers are and never what to do.
 */

export type Snapshot = {
  today: ISODate;
  firstName: string;
  leftToSpend: number;
  perDay: number;
  daysLeft: number;
  incomeReceived: number;
  /** Of what's come in, the paychecks (the rest is other money: a refund, interest). */
  incomePay?: number;
  incomeExpected: number;
  /** Bills and subscriptions that repeat (or were added by hand), with when each is next due. */
  bills: { name: string; nextDate: ISODate; amount: number; active: boolean; category: string }[];
  /** This month's everyday spending by category, its budget (with anything carried over), and bills paid from it. */
  spending: { category: string; label: string; spent: number; limit: number | null; lastMonth?: number; bills?: number; status?: string }[];
  goals: { id: string; name: string; saved: number; target: number; status: string; perMonth: number | null; targetDate: ISODate | null; projectedDate: ISODate | null }[];
  netWorth: number;
  netWorthChange: number;
  latest: { name: string; amount: number; date: ISODate } | null;
  /** Money in checking (what bills come out of), or null when there's no checking account to go by. */
  cash: number | null;
  savings: number;
  nextPayday: ISODate | null;
  priciestDebt: { name: string; apr: number } | null;
  /** Balances: money in checking and savings, and what's owed on cards and loans (as a positive number). */
  accounts?: { name: string; kind: "checking" | "savings" | "card" | "loan"; balance: number }[];
  /** Spending (bills included, transfers not): today, this week from Monday, and all of last week. */
  weeks?: { today: number; thisWeek: number; lastWeek: number };
  /** Extras: subscriptions you could live without, and what each costs a month. */
  extras?: { name: string; monthly: number }[];
  /** What interest and fees have cost: this month and this year. */
  costs?: { thisMonth: number; thisYear: number; interestYear: number; feesYear: number };
  /** The month in the owner's words: already spent (bills paid, everyday) and spoken for (bills still due, savings). */
  month?: { billsPaid: number; everyday: number; billsDue: number; saving: number };
  /** This month's savings to-dos (one per goal per paycheck): planned, put aside, and what's still to do. */
  saving?: { planned: number; saved: number; toDo: number; todos: { goalName: string; date: ISODate; remaining: number; status: string }[] };
  /** Events and holidays purchases are tagged with ("DreamCon"), and what each has cost: the latest first. */
  events?: { id: string; name: string; total: number; count: number; first: ISODate | null; last: ISODate | null }[];
  /** Streams of income the owner named ("Content creation"), and what each has brought in: the biggest this year first. */
  streams?: { id: string; name: string; month: number; year: number; lastYear: number; count: number }[];
  /** Income that has no stream yet: this month and this year. */
  unlabelledIncome?: { month: number; year: number };
  /** The next paycheck still to come: what it's planned at, and the hours behind it when it's worked out from hours. */
  nextPaycheck?: { date: ISODate; amount: number; source: "hours" | "set" | "usual"; hours: { hours: number; usual: boolean }[] | null } | null;
};

export type Verdict = "yes" | "wait" | "no";
/** What Nickel last decided about a purchase, so he can hold his ground when pushed. */
export type LastVerdict = { amount: number; item: string; verdict: Verdict; plan?: PaymentPlan };

export type Answer = { text: string; href?: string; link?: string; verdict?: LastVerdict };

/** Asked about spending at a place rather than a category: the server looks that up. */
export type Lookup = { merchant: string };

/** A steady pick from a few ways of saying something. */
function pick<T>(options: T[], seed: string): T {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return options[Math.abs(h) % options.length];
}

const money = (cents: number) => {
  const abs = Math.abs(cents);
  return `$${(abs / 100).toLocaleString("en-US", { minimumFractionDigits: abs % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
};
const plain = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/[^\p{L}\p{N}'& ]/gu, " ").replace(/\s+/g, " ").trim();

/** Everyday words for each spending category. */
const CATEGORY_WORDS: Record<string, string[]> = {
  housing: ["rent", "home", "housing", "mortgage"],
  utilities: ["utilities", "utility", "electric", "electricity", "power", "internet", "phone", "water"],
  groceries: ["groceries", "grocery", "food shopping", "supermarket"],
  dining: ["dining", "restaurants", "restaurant", "eating out", "takeout", "take out", "coffee", "food", "lunch", "dinner"],
  transport: ["transport", "transportation", "gas", "fuel", "car", "uber", "lyft", "transit", "parking"],
  shopping: ["shopping", "clothes"],
  entertainment: ["entertainment", "fun", "movies", "streaming", "games"],
  health: ["health", "doctor", "pharmacy", "medical", "gym", "fitness"],
  personal: ["personal care", "haircut", "beauty"],
  travel: ["travel", "trips", "hotels", "flights", "vacation"],
  insurance: ["insurance"],
  loans: ["loans", "loan payments", "debt payments"],
  giving: ["gifts", "donations", "giving", "charity"],
  fees: ["fees", "interest"],
  other: ["everything else", "other"],
};

/** Words in an event's name that are about time, or too general, to mean that event ("Lake weekend" isn't "last weekend"). */
const EVENT_COMMON = ["trip", "weekend", "week", "weeks", "month", "year", "today", "yesterday", "tonight", "night", "last", "this", "next", "with", "from", "event", "events", "holiday", "holidays", "vacation", "party", "spent", "spend", "much", "cost", "total", "money", "stuff", "things",
  "january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
];
/** Question words: a name made only of these ("Total", "On") is matched only when it's the whole question. */
const EVENT_ASKING = new Set(["on", "in", "at", "the", "a", "an", "my", "i", "did", "do", "how", "much", "what", "what's", "is", "was", "for", "of", "and", "to", "it", "spend", "spent", "total", "cost", "left"]);
/** Words that make a question about something else (a goal, a bill, the budget, what's left), whatever name it shares with an event. */
const EVENT_ELSE = /\b(saved?|saving|savings|goals?|funds?|left|afford|can i|bills?|due|budgets?|limit|owe|owed|balance|subscriptions?|interest|fees?)\b/;
/** A stretch of time an event's total can't be cut down to. */
const EVENT_WHEN = /\b(this|last) (month|week|year)\b|\b(today|yesterday)\b/;

type Events = NonNullable<Snapshot["events"]>;
const eventGeneral = new Set([...EVENT_COMMON, ...Object.values(CATEGORY_WORDS).flat()]);
const telling = (w: string) => w.length >= 4 && !/^\d+$/.test(w) && !eventGeneral.has(w);
/** An event's name without its year: "Christmas 2026" is also plain "Christmas". Nothing when that leaves only everyday words ("Trip 2026"). */
function yearless(name: string): string {
  const words = plain(name).split(" ");
  const kept = words.filter((w) => !/^\d+$/.test(w));
  return kept.length < words.length && kept.some(telling) ? kept.join(" ") : "";
}

/** The events a question names outright, and the words that did it: the whole name, else the name without its year (each year's "Christmas"). */
function eventsByName(q: string, events: Events): { found: Events; said: string } {
  const t = ` ${q} `;
  const sayable = (name: string) => name === q || name.split(" ").some((w) => /[\p{L}\p{N}]{2}/u.test(w) && !EVENT_ASKING.has(w));
  const whole = events.filter((e) => plain(e.name) && sayable(plain(e.name)) && t.includes(` ${plain(e.name)} `)).sort((a, b) => b.name.length - a.name.length)[0];
  if (whole) return { found: [whole], said: plain(whole.name) };
  const found = events.filter((e) => yearless(e.name) && t.includes(` ${yearless(e.name)} `));
  return { found, said: found.map((e) => yearless(e.name)).sort((a, b) => b.length - a.length)[0] ?? "" };
}

/**
 * What an event or holiday cost ("how much did I spend on DreamCon?"), from the purchases tagged for it.
 * Asked twice: `early` for a question plainly about spending on it, and once more after everything else has had
 * its turn (a goal, a bill, a card or a hello that shares the name answers first) for the bare name or "what did X cost".
 */
function eventAnswer(q: string, s: Snapshot, early: boolean): Answer | null {
  const events = s.events ?? [];
  if (events.length === 0) return null;
  const spending = /\b(spen[dt]|spending|cost me|paid for|pay for)\b/.test(q);
  if (early && !spending) return null;
  const asked = spending || /\b(costs?|total|how much|add(ed)? up|c[ao]me to|tally)\b/.test(q);
  let { found, said } = eventsByName(q, events);
  if (found.length > 0) {
    // About something else by the same name (its savings goal, its bill)? Judged on the words around the name.
    if (EVENT_ELSE.test(` ${q} `.replace(` ${said} `, "  "))) return null;
    // Not asking what it cost: only when it's just the name, give or take a word or two.
    if (!asked && q.split(" ").length > said.split(" ").length + 2) return null;
  } else {
    // A telling word alone ("dreamcon" for "DreamCon weekend") is a weaker sign: only for a question about what it
    // cost, never "at <a store>", over a stretch of time or about investing, and never when a goal or a bill goes by that word.
    if (!asked || EVENT_ELSE.test(q) || EVENT_WHEN.test(q) || INVESTING.test(q) || /\bat \w/.test(q)) return null;
    if (mentioned(q, s.goals) || mentioned(q, s.bills.filter((b) => b.active))) return null;
    const t = ` ${q} `;
    found = events.filter((e) => plain(e.name).split(" ").some((w) => telling(w) && t.includes(` ${w} `)));
    said = "";
  }
  if (found.length === 0) return null;
  if (found.length > 1) {
    const list = found.slice(0, 4).map((e) => `${e.name}: ${money(e.total)} (${purchases(e.count).toLowerCase()})`);
    return { text: `${list.join(". ")}${found.length > 4 ? ", and more" : ""}.`, href: "/events", link: "See events" };
  }
  const [e] = found;
  const href = `/events?open=${e.id}`;
  if (e.count === 0) return { text: `Nothing is tagged for ${e.name} yet. Tag a purchase and I’ll keep the tally.`, href, link: "See it" };
  if (e.total < 0) return { text: `Only money back is tagged for ${e.name}: ${money(e.total)}.`, href, link: "See it" };
  return { text: `You spent ${money(e.total)} on ${e.name}: ${purchases(e.count).toLowerCase()}, ${eventWhen(e.first, e.last, s.today)}.`, href, link: "See it" };
}

/** Words that make a question about something other than what a stream brought in, whatever name it shares with one. */
const STREAM_ELSE = /\b(spen[dt]|spending|costs?|afford|buy|bought|saved?|saving|savings|goals?|budgets?|bills?|due|owed?|when|next|(i|we)( have| ve)? pa(y|id))\b/;
/** Plainly asking what came in: "make", "earned", "paid me". Never "paid" or "how much" alone, which a bill answers. */
const STREAM_EARNING = /\b(make|made|making|earn(ed|ing|s)?|income|revenue|bring(s|ing)?|brought|pa(y|ys|id) (me|us|out)|c[ao]me in|coming in)\b/;

/**
 * What a stream of income has brought in ("how much did I make from content creation?"), and where income comes
 * from, stream by stream. Asked before the month's money in, which answers when no stream is named. A stream can
 * share its name with a bill, a goal or a store ("Netflix", "Rent"): early it only answers a question plainly
 * about earning or "from <its name>"; its bare name waits until everything else has had its turn.
 */
function streamAnswer(q: string, s: Snapshot, early: boolean): Answer | null {
  const streams = s.streams ?? [];
  if (streams.length === 0) return null;
  if (!early) {
    // The bare name, once everything else has had its turn (a bill, a goal, "rent", a store by the same name).
    const bare = streams.find((x) => plain(x.name) === q);
    return bare ? streamLine(bare) : null;
  }
  if (/\b(streams?|sources?) of income\b|\bincome (streams?|sources?)\b|\b(income|money) comes? from\b|\bincome by (stream|source)\b/.test(q)) {
    const list = streams.filter((x) => x.year > 0).map((x) => `${x.name} ${money(x.year)}`);
    const loose = s.unlabelledIncome?.year ?? 0;
    if (list.length === 0) return { text: loose > 0 ? `Nothing is in a stream yet this year: ${money(loose)} has come in with no label.` : "Nothing has come in yet this year.", href: "/income", link: "See income" };
    return { text: `This year: ${list.join(", ")}${loose > 0 ? `, and ${money(loose)} with no label yet` : ""}.`, href: "/income", link: "See income" };
  }
  if (STREAM_ELSE.test(q)) return null;
  const t = ` ${q} `;
  const earning = STREAM_EARNING.test(q);
  const taken = () => Boolean(mentioned(q, s.goals) || mentioned(q, s.bills.filter((b) => b.active)));
  // The whole name first; a telling word alone ("content" for "Content creation") only for a question plainly
  // about earning, and never when a goal or a bill goes by that word.
  let found: (typeof streams)[number] | null = streams.filter((x) => plain(x.name) && t.includes(` ${plain(x.name)} `)).sort((a, b) => b.name.length - a.name.length)[0] ?? null;
  if (found) {
    const name = plain(found.name);
    if (!earning && !t.includes(` from ${name} `) && !t.includes(` from my ${name} `)) return null;
  } else {
    if (!earning || taken()) return null;
    found = streams.find((x) => plain(x.name).split(" ").some((w) => telling(w) && t.includes(` ${w} `))) ?? null;
  }
  return found ? streamLine(found) : null;
}

/** "Content creation has brought in $250 this year, $100.58 of it this month." */
function streamLine(found: NonNullable<Snapshot["streams"]>[number]): Answer {
  const href = `/income?open=${found.id}`;
  if (found.year <= 0) return { text: `Nothing has come in from ${found.name} this year yet.${found.lastYear > 0 ? ` Last year it brought in ${money(found.lastYear)}.` : ""}`, href, link: "See it" };
  const thisMonth = found.month <= 0 ? ", nothing yet this month" : found.month >= found.year ? ", all of it this month" : `, ${money(found.month)} of it this month`;
  return { text: `${found.name} has brought in ${money(found.year)} this year${thisMonth}.`, href, link: "See it" };
}

/** The known name (a bill, a goal) that the question mentions, if any: whole name first, then a telling word. */
function mentioned<T extends { name: string }>(q: string, items: T[]): T | null {
  const t = ` ${q} `;
  const whole = items.filter((i) => plain(i.name) && t.includes(` ${plain(i.name)} `)).sort((a, b) => b.name.length - a.name.length)[0];
  if (whole) return whole;
  const common = new Set(["fund", "goal", "bill", "payment", "loan", "card", "the", "and", "for", "two", "weeks", "account", "savings", "membership"]);
  return items.find((i) => plain(i.name).split(" ").some((w) => w.length >= 4 && !common.has(w) && t.includes(` ${w} `))) ?? null;
}

function goalLine(g: Snapshot["goals"][number]): string {
  const of = `${money(g.saved)} of ${money(g.target)}`;
  switch (g.status) {
    case "reached":
      return `“${g.name}” is fully funded: ${money(g.target)}! *tail helicopter*`;
    case "ahead":
      return `“${g.name}” is ahead of its track: ${of}.`;
    case "on_track":
      return `“${g.name}” is right on track: ${of}${g.perMonth ? `, about ${money(g.perMonth)} a month gets it there by ${formatShort(g.targetDate!)}` : ""}.`;
    case "behind":
      return `“${g.name}” is behind its track: ${of}.${g.perMonth && g.targetDate ? ` About ${money(g.perMonth)} a month from now gets it there by ${formatShort(g.targetDate)}.` : ""}`;
    case "overdue":
      return `“${g.name}” passed its date with ${money(g.target - g.saved)} to go.`;
    default:
      return `“${g.name}”: ${of} saved${g.projectedDate ? `, there around ${formatShort(g.projectedDate)} at the current pace` : ""}.`;
  }
}

/* ---------- straight answers about a purchase ---------- */

/**
 * A price in what was said, in cents: "$1,200", "1200 dollars", "1.2k", "25k", "2 tickets at $45 each".
 * A bare number ("a 65 inch TV", "iPhone 16") is never taken for a price, except as a follow-up
 * ("what about 300?") when `bare` is set.
 */
function amountIn(q: string, bare = false): number | null {
  const each = /\b(\d{1,2})\s+[a-z]+\s+(?:at|for)\s+\$\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:each|apiece|a piece)\b/i.exec(q);
  if (each) return Math.round(Number(each[1]) * Number(each[2].replace(/,/g, "")) * 100);
  const m =
    /\$\s?(\d[\d,]*(?:\.\d{1,2})?)\s?(k)?\b/i.exec(q) ??
    /\b(\d[\d,]*(?:\.\d{1,2})?)\s?(k|grand|thousand)?\s*(?:dollars|bucks)\b/i.exec(q) ??
    /\b(\d[\d,]*(?:\.\d{1,2})?)(k|grand)\b/i.exec(q) ??
    (bare ? /\b(\d{2,}[\d,]*(?:\.\d{1,2})?)\b/.exec(q) : null);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1);
  return Number.isFinite(n) && n > 0 && n < 10_000_000 ? Math.round(n * 100) : null;
}

/** Investing: he doesn't give verdicts on stocks, funds or crypto. */
const INVESTING = /\b(stocks?|shares?|bitcoin|btc|crypto|ethereum|eth|etfs?|index funds?|mutual funds?|invest|investing|investment|options|nfts?|bonds?|gold|forex|day trad\w*)\b/;

const PURCHASE = /\b(can i afford|afford|should i (buy|get|spend|order|book|splurge)|is it (ok|okay|fine|smart|wise|a good idea) to (buy|spend|get|book)|thinking (of|about) (buying|getting|booking)|i want to (buy|get|book)|worth (buying|getting)|ok to spend|okay to spend|good idea to (buy|get|spend))\b/;
const PUSHBACK = /\b(but|please|come on|are you sure|really|just this once|i want it|i need it|on sale|i deserve|treat myself|it'?s fine|trust me|change your mind|reconsider|you'?re wrong|why not|pretty please|i promise|it'?s worth it|i'?ll be fine|let me|seriously)\b/;

const ITEM_STOP = new Set(["on", "for", "at", "in", "this", "next", "today", "tomorrow", "right", "now", "by", "before", "after", "with", "from", "if", "or", "and", "to", "each", "apiece", "off", "until", "when", "because", "over", "can", "could", "should", "would", "will", "is", "are", "do", "does", "but", "so"]);
const ITEM_SKIP = new Set(["a", "an", "the", "some", "this", "that", "those", "these", "my", "new", "it"]);
/** "Can I afford them": the thing was named earlier in what was said. */
const PRONOUN = new Set(["them", "it", "they", "one"]);

/** The few words naming a thing, from the start of `rest`, without prices or filler. Empty when it starts with "them" or "it". */
function wordsFrom(rest: string): string {
  const words: string[] = [];
  for (const w of rest.split(" ").filter(Boolean)) {
    if (PRONOUN.has(w) && words.length === 0) return "";
    if (ITEM_STOP.has(w) && words.length > 0) break;
    // Prices and amounts aren't part of the name ("25 000 car" is a car).
    if (ITEM_SKIP.has(w) || ITEM_STOP.has(w) || /^\d[\d.]*k?$/.test(w) || /^(grand|thousand|dollars?|bucks)$/.test(w)) continue;
    words.push(w);
    if (words.length === 4) break;
  }
  return words.join(" ").slice(0, 40);
}

/** What's being bought: the few words after "buy" / "afford", or after "I need" when it's "can I afford them". */
function itemIn(q: string): string {
  const cleaned = q.replace(/\$\s?\d[\d,]*(?:\.\d{1,2})?\s?k?|\b\d[\d,]*(?:\.\d{1,2})?\s?(?:k|grand|thousand)?\s*(?:dollars|bucks)\b/gi, " ").replace(/\s+/g, " ");
  const bought = /\b(?:afford|buy|get|order|book|spend on|buying|getting|booking|splurge on)\b\s*(.*)$/.exec(cleaned);
  const named = bought ? wordsFrom(bought[1]) : "";
  if (named) return named;
  const wanted = /\b(?:need|want|eyeing|looking at)\b\s*(.*)$/.exec(cleaned);
  return wanted ? wordsFrom(wanted[1]) : "";
}

/* ---------- payment plans ---------- */

/** Paying in parts: "on a payment plan", "pay in 4", "over 6 months", "with Affirm", "12 monthly payments". */
const PLAN = /\b(payment plans?|pay(ing)? (it |them |that )?(off )?(in|over) (installments?|parts|time|\d+|two|three|four|six|twelve)|in (installments?|\d+ payments)|installments?|financ(e|ed|ing)|afterpay|klarna|affirm|sezzle|split (it|them|the cost|the payments?|into)|monthly payments?|buy now pay later|bnpl|\d+ payments|over (\d{1,2}|two|three|four|six|twelve) ?(months?|weeks?))\b/;

export type PaymentPlan = { count: number; everyDays: 14 | 30 };

const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, six: 6, twelve: 12 };
const toCount = (word: string) => {
  const n = NUMBER_WORDS[word] ?? Number(word);
  return Number.isFinite(n) ? Math.min(24, Math.max(2, Math.round(n))) : 4;
};

/** The plan's shape from the words. Pay in 4, every two weeks (the usual "buy now, pay later"), unless said otherwise. */
export function planIn(q: string): PaymentPlan | null {
  if (!PLAN.test(q)) return null;
  const months = /\b(\d{1,2}|two|three|four|six|twelve) ?(?:months?|monthly payments?)\b/.exec(q);
  if (months) return { count: toCount(months[1]), everyDays: 30 };
  const weeks = /\b(\d{1,2}) ?weeks?\b/.exec(q);
  if (weeks) return { count: toCount(String(Number(weeks[1]) / 2)), everyDays: 14 };
  const count = /\b(?:in|into) (\d{1,2}|two|three|four|six|twelve)\b|\b(\d{1,2}|two|three|four|six|twelve) (?:payments|installments|parts)\b/.exec(q);
  return { count: count ? toCount(count[1] ?? count[2]) : 4, everyDays: /\bmonthly\b/.test(q) ? 30 : 14 };
}

/** Whether today is in the month's no-spend week (the last seven days), and when it ends. */
function noSpendNow(today: ISODate): ISODate | null {
  const week = noSpendWeekOf(monthOf(today));
  return today >= week.start && today <= week.end ? week.end : null;
}

/** Bills and Extras due from today until payday (or the month's end, with no payday known). */
function dueBeforePayday(s: Snapshot): number {
  return s.bills.filter((b) => b.active && b.nextDate >= s.today && b.nextDate <= (s.nextPayday ?? s.today.slice(0, 8) + "31")).reduce((sum, b) => sum + Math.abs(b.amount), 0);
}

/**
 * Nickel's straight answer about buying something on a payment plan. He judges the payments, not the
 * whole price: the first one comes out today, the rest on their dates. Bills before payday come first,
 * then the no-spend week (the owner's own goal: the first payment would land in it), then what's left of
 * this month after the payments that fall in it. The same headstrong yes / not yet / no as any purchase.
 */
export function judgePlan(amount: number, item: string, plan: PaymentPlan, s: Snapshot): { verdict: Verdict; reason: string } {
  const what = item ? `the ${item}` : "that";
  const What = `${what[0].toUpperCase()}${what.slice(1)}`;
  const each = Math.ceil(amount / plan.count);
  const dates = Array.from({ length: plan.count }, (_, i) => (plan.everyDays === 30 ? addMonths(s.today, i) : addDays(s.today, i * 14)));
  const schedule = `${money(each)} today, then ${money(each)} every ${plan.everyDays === 30 ? "month" : "two weeks"} until ${formatShort(dates[dates.length - 1])} (${plan.count} payments)`;
  const end = monthEnd(monthOf(s.today));
  const thisMonth = dates.filter((d) => d <= end).length * each;
  const beforePayday = dates.filter((d) => !s.nextPayday || d < s.nextPayday).length * each;
  const due = dueBeforePayday(s);
  const cashAfter = s.cash === null ? Infinity : s.cash - beforePayday - due;
  if (cashAfter < 0) {
    return { verdict: "no", reason: `Even split up, ${what} would leave checking ${money(cashAfter)} short of the ${money(due)} in bills due before ${s.nextPayday ? `payday on ${formatShort(s.nextPayday)}` : "the month ends"}. That puts the household’s bills at risk.` };
  }
  const noSpendEnds = noSpendNow(s.today);
  if (noSpendEnds) {
    return { verdict: "wait", reason: `It’s your no-spend week through ${formatShort(noSpendEnds)}, and the first ${money(each)} would come out today. Start the plan on ${formatShort(addDays(noSpendEnds, 1))} or later and ask me again.` };
  }
  const after = s.leftToSpend - thisMonth;
  const days = Math.max(1, s.daysLeft);
  if (after < 0) {
    return { verdict: "no", reason: `Even the ${money(thisMonth)} due this month would put it ${money(after)} past what’s left after bills and goals.` };
  }
  const perDayAfter = Math.floor(after / days);
  if (perDayAfter < Math.max(1_000, Math.round(s.perDay * 0.4))) {
    return { verdict: "wait", reason: `${What} would cost ${money(thisMonth)} this month, leaving ${money(after)} for ${days} days, about ${money(perDayAfter)} a day.${s.nextPayday ? ` After payday on ${formatShort(s.nextPayday)} it’s an easier yes.` : ""}` };
  }
  const costs = s.costs?.thisMonth ?? 0;
  const careful = costs >= 1_000 ? ` Only take it at 0% interest, paid from checking, not a card: your cards already cost ${money(costs)} in interest and fees this month.` : " Only take it if it’s 0% interest.";
  return { verdict: "yes", reason: `${schedule}. This month that leaves ${money(after)}, about ${money(perDayAfter)} a day.${careful}` };
}

/**
 * Nickel's straight answer about spending `amount`, from the household's own
 * numbers: yes, not yet, or no, with the reason in numbers. He decides on the
 * numbers alone, so asking again or pleading doesn't change it; new numbers do.
 */
export function judgePurchase(amount: number, item: string, s: Snapshot): { verdict: Verdict; reason: string } {
  const what = item ? `the ${item}` : "that";
  const due = dueBeforePayday(s);
  // Without a checking account to go by (cards only, or none linked) there's no cash test, only the month's plan.
  const cashAfter = s.cash === null ? Infinity : s.cash - amount - due;
  const after = s.leftToSpend - amount;
  const days = Math.max(1, s.daysLeft);
  if (cashAfter < 0) {
    return { verdict: "no", reason: `Paying for ${what} would leave checking ${money(cashAfter)} short of the ${money(due)} in bills and Extras due before ${s.nextPayday ? `payday on ${formatShort(s.nextPayday)}` : "the month ends"}. That puts the household’s bills at risk.` };
  }
  const noSpendEnds = noSpendNow(s.today);
  if (noSpendEnds && after >= 0) {
    return { verdict: "wait", reason: `It’s your no-spend week through ${formatShort(noSpendEnds)}: bills only. ${what[0].toUpperCase()}${what.slice(1)} can wait until ${formatShort(addDays(noSpendEnds, 1))}, and whatever’s left of the month goes to savings.` };
  }
  if (after < 0) {
    return { verdict: "no", reason: `${what[0].toUpperCase()}${what.slice(1)} would put this month ${money(after)} past what’s left after bills and goals${s.savings >= amount ? ", and paying from savings would set your goals back" : ""}.` };
  }
  const perDayAfter = Math.floor(after / days);
  const tight = Math.max(1_000, Math.round(s.perDay * 0.4));
  if (perDayAfter < tight) {
    return { verdict: "wait", reason: `${what[0].toUpperCase()}${what.slice(1)} would leave ${money(after)} for ${days} days, about ${money(perDayAfter)} a day.${s.nextPayday ? ` After payday on ${formatShort(s.nextPayday)} it’s an easier yes.` : ""}` };
  }
  const debt = s.priciestDebt && s.priciestDebt.apr >= 15 && amount >= 50_000 ? ` Just know ${s.priciestDebt.name} is charging ${s.priciestDebt.apr.toFixed(2)}% interest.` : "";
  return { verdict: "yes", reason: `You’d still have ${money(after)} left this month, about ${money(perDayAfter)} a day.${debt}` };
}

const OPENERS: Record<Verdict, string[]> = {
  yes: ["Yes, that fits.", "Paws up: that fits.", "Yes. Woof!"],
  wait: ["Not yet.", "Hold that thought: not yet.", "Not this month."],
  no: ["No.", "Paws down: no.", "That’s a no from me."],
};
const HOLDING: Record<Verdict, string[]> = {
  yes: ["Still a yes from me.", "Asking twice won’t make it scarier: still a yes."],
  wait: ["Still not yet. I’m not budging on this one.", "My answer stays “not yet”. The numbers haven’t moved."],
  no: ["Still no. I’m not budging, because the household comes first.", "I hear you, and I wish I could say yes. It’s still a no.", "No again. Pleading doesn’t change the numbers, and the numbers are what I go by."],
};

/**
 * What Nickel says back to a question, or a place to look up (spending at a
 * merchant), or null when he didn't understand. `last` is what he last
 * decided about a purchase in this conversation.
 */
export function answerQuestion(question: string, s: Snapshot, last?: LastVerdict | null): Answer | Lookup | null {
  const q = plain(question);
  if (!q) return null;

  const seed = `${q}:${s.today}`;
  // Investing: no verdicts on stocks, funds or crypto, ever.
  if (INVESTING.test(q) && (PURCHASE.test(q) || /\b(should i|is it|good idea|worth)\b/.test(q))) {
    return { text: `That’s investing, and I don’t pick investments: I’m a robot dog, not a financial advisor. What I can tell you: after bills and goals there’s ${money(s.leftToSpend)} left this month.`, href: "/investing", link: "See investing" };
  }
  // Saving more: can the month (and checking before payday) take it? Asked before purchases, since "afford to save" isn't buying.
  if (/\b(save|saving|put (aside|away)|set aside)\b/.test(q) && /\b(can i|could i|should i|is it ok|afford)\b/.test(q)) {
    const extra = amountIn(question);
    if (extra !== null) {
      const after = s.leftToSpend - extra;
      const cashAfter = s.cash === null ? Infinity : s.cash - extra - dueBeforePayday(s);
      if (cashAfter < 0) return { text: `Not from checking right now: ${money(extra)} more would leave it ${money(cashAfter)} short of the bills due before ${s.nextPayday ? `payday on ${formatShort(s.nextPayday)}` : "the month ends"}. After payday it’s a better time.`, href: "/budget", link: "See savings" };
      if (after < 0) return { text: `Not this month: only ${money(s.leftToSpend)} is free after bills and the savings already planned. ${s.leftToSpend > 0 ? `Saving ${money(s.leftToSpend)} more would keep the month even.` : "Saving what’s planned is the win this month."}`, href: "/budget", link: "See savings" };
      return { text: `Yes: ${money(extra)} more would still leave ${money(after)} free to spend this month, about ${money(Math.floor(after / Math.max(1, s.daysLeft)))} a day. *proud wag*`, href: "/budget", link: "See savings" };
    }
  }
  // This month's savings to-dos.
  if (s.saving && /\b(savings? (to ?do|plan|this month|goals? this month|on track|progress)|(did|have) i (save|saved|put)|how much (should|do) i (save|put aside)|what (should|do) i (save|put aside)|left to save|still to save|save this (paycheck|month)|time to save|how('?s| is| am i doing (on|with)) (my )?savings?)\b/.test(q)) {
    const sv = s.saving;
    if (sv.planned === 0) return { text: "No savings planned this month yet. Give a goal a share of each paycheck, or a monthly amount, and I’ll keep track.", href: "/budget", link: "See savings" };
    const waiting = sv.todos.filter((t) => t.status === "todo" || t.status === "partly");
    if (waiting.length === 0) return { text: `${money(sv.saved)} of ${money(sv.planned)} put aside this month${sv.saved >= sv.planned ? ". All done! *proud wag*" : ". Nothing waiting: the rest comes with paychecks still to come."}`, href: "/budget", link: "See savings" };
    const list = waiting.slice(0, 3).map((t) => `${t.goalName} ${money(t.remaining)} (${formatShort(t.date)} paycheck)`);
    return { text: `${money(sv.saved)} of ${money(sv.planned)} put aside this month. Still to do: ${list.join(", ")}${waiting.length > 3 ? ", and more" : ""}.`, href: "/budget", link: "See savings" };
  }

  // A purchase: a straight answer from the numbers, and he holds to it unless the numbers change.
  const followUp = last !== null && last !== undefined && /\b(what about|how about|and if|if it'?s|if it was|what if)\b/.test(q);
  const asked = planIn(q);
  if (PURCHASE.test(q) || followUp || asked) {
    // "What if I pay it in 4?" after a purchase answer: the same price, on a plan.
    const plan = asked ?? (followUp ? (last?.plan ?? null) : null);
    const amount = amountIn(question, followUp) ?? (asked && last ? last.amount : null);
    if (amount === null && !followUp && (PURCHASE.test(q) || asked)) return { text: asked ? "How much is it? Ask me like “can I afford $250 headphones on a payment plan?”" : "How much is it? Ask me like “can I afford a $300 jacket?”" };
    if (amount !== null) {
      const item = itemIn(q) || last?.item || "";
      const { verdict, reason } = plan ? judgePlan(amount, item, plan, s) : judgePurchase(amount, item, s);
      const changed = last && last.verdict !== verdict ? `${plan && !last.plan ? "On a payment plan" : `At ${money(amount)}`}, that changes things. ` : "";
      return { text: `${changed}${pick(OPENERS[verdict], seed)} ${reason}`, verdict: { amount, item, verdict, ...(plan ? { plan } : {}) }, href: "/", link: "See the month" };
    }
  }

  // What was spent on an event or holiday, by its name. Before stores and categories ("DreamCon" is the owner's own
  // word for it), but never in place of holding his ground on a purchase.
  const pleading = Boolean(last) && PUSHBACK.test(q);
  const event = pleading ? null : eventAnswer(q, s, true);
  if (event) return event;

  if (/^(hi|hey|hello|yo|howdy|hiya|good (morning|afternoon|evening))\b/.test(q) && q.split(" ").length <= 4) {
    return { text: `Hi${s.firstName ? ` ${s.firstName}` : ""}! *wag wag* Ask me what’s left to spend, what’s coming up, or tell me to add a bill.` };
  }
  if (/\b(good (boy|dog|bot|nickel)|thank(s| you)|love you|cute)\b/.test(q)) return { text: "*happy beeps* Anytime! Woof!" };
  if (/\b(who are you|what can you do|what do you do|help|how do you work)\b/.test(q)) {
    return { text: "I’m a robot dog who reads your numbers. Ask me what’s free to spend, what’s spoken for, how much you’re over, what’s due, what you spent on something or at a store (this week, this month or last), how much you owe or have, whether you’re over budget, or “can I afford…?” (on a payment plan too). Or tell me to add a bill or a goal. I’m not a financial advisor, just a very good boy." };
  }

  // Net worth ("is Netflix worth it" isn't about net worth).
  if (/\bnet worth\b|\bwhat am i worth\b|\bhow much am i worth\b/.test(q)) {
    const change = s.netWorthChange === 0 ? "" : `, ${s.netWorthChange > 0 ? "up" : "down"} ${money(s.netWorthChange)} over the last 30 days`;
    return { text: `Your net worth is ${s.netWorth < 0 ? "−" : ""}${money(s.netWorth)}${change}.`, href: "/net-worth", link: "See net worth" };
  }

  // The latest charge.
  // ("What did I spend at Amazon" or "last month" is about spending, below.)
  const justNow = /\bwhat did i (just )?(buy|spend)\b/.test(q) && !/\b(at|on|for|in)\s+\w/.test(q.replace(/^.*?\b(buy|spend)\b/, "")) && !/\b(this|last) (month|week)\b|\btoday\b/.test(q);
  if (/\b(last|latest|recent|newest) (purchase|charge|transaction|payment|thing i bought)\b/.test(q) || justNow) {
    if (!s.latest) return { text: "Nothing’s come through yet." };
    return { text: `The latest is ${money(s.latest.amount)} ${s.latest.amount < 0 ? "at" : "from"} ${s.latest.name} on ${formatShort(s.latest.date)}.`, href: "/transactions", link: "See transactions" };
  }

  // What's owed on cards and loans ("when is the card due" is about bills, below).
  const cardsOnly = /\b(credit )?cards?\b/.test(q) && !/\bloans?\b/.test(q);
  const loansOnly = /\bloans?\b/.test(q) && !/\bcards?\b/.test(q);
  const owed = (s.accounts ?? []).filter((a) => (cardsOnly ? a.kind === "card" : loansOnly ? a.kind === "loan" : a.kind === "card" || a.kind === "loan") && a.balance > 0);
  if ((/\b(owe|owing|debts?|in debt|credit cards?|card balances?|loan balances?|balance on|how much (is|do i have) on)\b/.test(q) || (/\bbill\b/.test(q) && mentioned(q, owed))) && !/\b(due|minimum|when)\b/.test(q)) {
    const one = mentioned(q, owed);
    if (one) return { text: `${one.name} has ${money(one.balance)} on it.`, href: "/debt", link: "See debt payoff" };
    if (owed.length === 0) return { text: `You don’t owe anything on ${cardsOnly ? "a card" : "a card or loan"} that I can see. *proud wag*`, href: "/debt", link: "See debt payoff" };
    const total = owed.reduce((sum, a) => sum + a.balance, 0);
    const top = [...owed].sort((a, b) => b.balance - a.balance).slice(0, 3).map((a) => `${a.name} ${money(a.balance)}`);
    const what = cardsOnly ? (owed.length === 1 ? "1 card" : `${owed.length} cards`) : loansOnly ? (owed.length === 1 ? "1 loan" : `${owed.length} loans`) : owed.length === 1 ? "1 card or loan" : `${owed.length} cards and loans`;
    return { text: `You owe ${money(total)} across ${what}: ${top.join(", ")}${owed.length > 3 ? ", and more" : ""}.`, href: "/debt", link: "See debt payoff" };
  }

  // Money in the bank.
  const banked = (s.accounts ?? []).filter((a) => a.kind === "checking" || a.kind === "savings");
  if (/\b(how much (money|cash)|money (do|have) i (have|got)|cash (do|have) i (have|got)|in (my )?(checking|savings|bank|accounts?)|bank (balance|account)|account balances?|my balance|checking balance|savings balance)\b/.test(q)) {
    if (banked.length === 0) return { text: "I can’t see a checking or savings account yet.", href: "/accounts", link: "See accounts" };
    const checking = banked.filter((a) => a.kind === "checking").reduce((sum, a) => sum + a.balance, 0);
    const savings = banked.filter((a) => a.kind === "savings").reduce((sum, a) => sum + a.balance, 0);
    const one = /\bsavings\b/.test(q) && !/\bchecking\b/.test(q) ? "savings" : /\bchecking\b/.test(q) && !/\bsavings\b/.test(q) ? "checking" : null;
    if (one === "savings") return { text: `${money(savings)} in savings.`, href: "/accounts", link: "See accounts" };
    if (one === "checking") return { text: `${money(checking)} in checking.`, href: "/accounts", link: "See accounts" };
    return { text: `${checking < 0 ? "−" : ""}${money(checking)} in checking${savings ? ` and ${money(savings)} in savings` : ""}.`, href: "/accounts", link: "See accounts" };
  }

  // Interest and fees.
  if (/\b(interest|fees?|late fees?|penalt(y|ies))\b/.test(q) && s.costs && !/\b(rate|apr)\b/.test(q)) {
    const c = s.costs;
    if (c.thisYear <= 0) return { text: "No interest or fees this year. *proud wag*", href: "/debt", link: "See debt payoff" };
    return { text: `${money(c.thisYear)} in interest and fees this year (${money(c.interestYear)} interest, ${money(c.feesYear)} fees), ${money(c.thisMonth)} of it this month.`, href: "/debt", link: "See debt payoff" };
  }

  // Where the money goes.
  if (/\b(where (is|does|did|has) (all )?(my|the) money (go|going|gone|went)|where'?s (all )?my money (going|gone)|biggest (expense|expenses|spending|category)|spend(ing)? (the )?most|most money (on|goes)|top (categories|spending|expenses))\b/.test(q)) {
    const rows = s.spending.map((r) => ({ label: r.label, total: Math.max(0, r.spent) + (r.bills ?? 0) })).filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
    if (rows.length === 0) return { text: "Nothing’s been spent yet this month.", href: "/budget", link: "See budget" };
    return { text: `This month the most has gone to ${rows.slice(0, 3).map((r) => `${r.label} (${money(r.total)})`).join(", ")}.`, href: "/budget", link: "See budget" };
  }

  // Budgets: over, heading over, or fine.
  if (/\b(over (my |the )?budgets?|on budget|under budget|within (my |the )?budget|blown? (my |the )?budget|how'?s (my|the) budget|how is (my|the) budget|budgets? (doing|looking))\b/.test(q)) {
    const limited = s.spending.filter((r) => r.limit !== null);
    if (limited.length === 0) return { text: "You haven’t set any budgets yet. Spending, Budget has a one-tap suggestion.", href: "/budget", link: "See budget" };
    const over = limited.filter((r) => r.spent > (r.limit ?? 0));
    const heading = limited.filter((r) => r.status === "watch" && !over.includes(r)).map((r) => r.label);
    const going = heading.length ? `${heading.join(" and ")} ${heading.length === 1 ? "is" : "are"} on pace to go over.` : "";
    if (over.length) return { text: `${over.map((r) => `${r.label} is ${money(r.spent - (r.limit ?? 0))} over`).join(", ")}.${going ? ` ${going}` : ""}`, href: "/budget", link: "See budget" };
    if (going) return { text: `Nothing’s over yet, but ${going.charAt(0).toLowerCase()}${going.slice(1)}`, href: "/budget", link: "See budget" };
    return { text: `All ${limited.length} of your budgets are on track. *happy wag*`, href: "/budget", link: "See budget" };
  }

  // Saved so far.
  if (/\b(how much (have i|i'?ve|did i) (saved|save)|my savings|total saved|saved up)\b/.test(q)) {
    const inGoals = s.goals.reduce((sum, g) => sum + g.saved, 0);
    const goals = s.goals.length ? ` Your goals have ${money(inGoals)} put toward them.` : " No savings goals yet: tell me “new goal” to start one.";
    return { text: `${money(s.savings)} in savings accounts.${goals}`, href: "/savings", link: "See savings" };
  }

  // How much the next paycheck will be (from hours, an amount the owner set, or the usual).
  if (s.nextPaycheck && /\b(how much|how big|what)\b.*\b(next|coming|upcoming) (paycheck|pay check)\b|\bhow much (will|is|does) (my )?(next )?(paycheck|pay check)\b/.test(q)) {
    const p = s.nextPaycheck;
    if (p.source === "set") return { text: `${money(p.amount)} on ${formatShort(p.date)}, the amount you set for it.`, href: "/budget", link: "See paychecks" };
    if (p.source === "hours" && p.hours) {
      const hours = p.hours.map((h) => `${Number.isInteger(h.hours) ? h.hours : h.hours.toFixed(2).replace(/0$/, "")}${h.usual ? " usual" : ""}`).join(" and ");
      return { text: `About ${money(p.amount)} on ${formatShort(p.date)}, from your hours (${hours}).`, href: "/budget?hours=1", link: "See your hours" };
    }
    return { text: `About ${money(p.amount)} on ${formatShort(p.date)}, your usual paycheck.`, href: "/budget", link: "See paychecks" };
  }

  // Payday.
  if (/\b(when'?s|when is|next) (my )?(payday|pay day|paycheck|pay check)\b|\bwhen do i (next )?get paid\b/.test(q)) {
    if (!s.nextPayday) return { text: "I can’t see a regular paycheck yet, so I don’t know when payday is." };
    const days = diffDays(s.nextPayday, s.today);
    return { text: `Next payday looks like ${days === 0 ? "today" : days === 1 ? "tomorrow" : `${formatShort(s.nextPayday)}, in ${days} days`}.`, href: "/", link: "See the month" };
  }

  // What one stream of income has brought in, or all of them: before the month's money in, which is the answer when none is named.
  const stream = streamAnswer(q, s, true);
  if (stream) return stream;

  // Money in.
  if (/\b(paycheck|pay check|salary|income|get paid|got paid|money in|how much (do|did) i (make|earn|bring in)|i earn(ed)?)\b/.test(q) && !/\bbefore\b/.test(q)) {
    const split = incomeSplit(s.incomeReceived, s.incomePay);
    return { text: `${money(s.incomeReceived)} has come in this month, of about ${money(s.incomeExpected)} expected.${split ? ` ${money(split.pay)} of it was paychecks; ${money(split.other)} was other money.` : ""}`, href: "/", link: "See the month" };
  }

  // Goals.
  const goal = mentioned(q, s.goals);
  if (goal || /\b(goals?|saving for|savings)\b/.test(q)) {
    if (goal) return { text: goalLine(goal), href: `/savings/goal?id=${encodeURIComponent(goal.id)}`, link: "See the track" };
    if (s.goals.length === 0) return { text: "No savings goals yet. Tell me “new goal” and a name to make one!" };
    const behind = s.goals.filter((g) => g.status === "behind").length;
    const good = s.goals.filter((g) => g.status === "on_track" || g.status === "ahead" || g.status === "reached").length;
    return { text: `${s.goals.length} goal${s.goals.length === 1 ? "" : "s"}: ${good} on track or ahead${behind ? `, ${behind} behind` : ""}. ${goalLine(s.goals[0])}`, href: "/savings", link: "See goals" };
  }

  // What's left to spend: the question asked most ("what's left to spend" is about the month, not past spending).
  // Over: by how much this month, and in which budgets.
  const overBudgets = s.spending.filter((r) => r.limit !== null && r.spent > r.limit).map((r) => `${r.label} by ${money(r.spent - (r.limit ?? 0))}`);
  const budgetsOver = overBudgets.length ? ` Over budget: ${overBudgets.join(", ")}.` : "";
  if (/\b(how much (am i|i'?m) over|am i over|i'?m over|over by|how far over)\b/.test(q)) {
    if (s.leftToSpend < 0) return { text: `You’re over by ${money(s.leftToSpend)} this month: spending has gone past what came in, after bills and savings.${budgetsOver}`, href: "/budget", link: "See the month" };
    return { text: `You’re not over: ${money(s.leftToSpend)} is still free to spend this month.${budgetsOver}`, href: "/budget", link: "See the month" };
  }
  // Where the month's money is: came in, already spent, spoken for, free.
  if (s.month && /\b(spoken for|where('?s| is| did) (my|the|all my) money|break ?down|already spent|promised|set aside|where am i at)\b/.test(q)) {
    const m = s.month;
    const still = s.incomeExpected - s.incomeReceived;
    const cameIn = `${money(s.incomeExpected)} came in this month${still > 0 ? ` (${money(s.incomeReceived)} so far, ${money(still)} still coming)` : ""}`;
    const end = s.leftToSpend < 0 ? `That’s over by ${money(s.leftToSpend)}.` : `That leaves ${money(s.leftToSpend)} free to spend.`;
    return {
      text: `${cameIn}. ${money(m.billsPaid + m.everyday)} is already spent (${money(m.billsPaid)} on bills, ${money(m.everyday)} everyday). ${money(m.billsDue + m.saving)} is spoken for (${money(m.billsDue)} for bills still to pay, ${money(m.saving)} for savings). ${end}`,
      href: "/budget",
      link: "See the month",
    };
  }
  const leftQ = /\b(left|free to spend|free|how am i doing|how'?s (my|the|this) month|how is (my|the|this) month|afford|per day|a day|remaining)\b/.test(q) || /\bcan i (spend|buy)\b/.test(q);
  if (leftQ) {
    if (s.leftToSpend < 0) return { text: `You’re over by ${money(s.leftToSpend)} this month, with ${s.daysLeft} days to go: spending has gone past what came in, after bills and savings.${budgetsOver}`, href: "/", link: "See the month" };
    return { text: `${money(s.leftToSpend)} is free to spend this month, after every bill and your savings: about ${money(s.perDay)} a day for ${s.daysLeft} days.`, href: "/", link: "See the month" };
  }

  // Spending in a category, or at a place.
  const spendQ = /\b(spen[dt]|spending|cost me|paid for|pay for)\b/.test(q);
  if (spendQ) {
    const cat = Object.entries(CATEGORY_WORDS).find(([, words]) => words.some((w) => ` ${q} `.includes(` ${w} `)));
    const row = cat ? s.spending.find((r) => r.category === cat[0]) : undefined;
    const lastMonth = /\blast month\b/.test(q);
    if (cat) {
      const label = row?.label ?? cat[0];
      if (lastMonth) return { text: `You spent ${money(row?.lastMonth ?? 0)} on ${label} last month.`, href: `/transactions?category=${cat[0]}`, link: "See them" };
      const spent = row?.spent ?? 0;
      const bills = row?.bills ?? 0;
      // A budget is for everyday spending; bills paid from the same category are said separately.
      const limit = row?.limit ? ` of your ${money(row.limit)} limit` : "";
      const plus = bills > 0 ? (row?.limit ? `, plus ${money(bills)} in bills` : "") : "";
      const shown = row?.limit ? spent : spent + bills;
      return { text: `You’ve spent ${money(shown)} on ${label} this month${limit}${plus}.`, href: `/transactions?category=${cat[0]}`, link: "See them" };
    }
    const place = /\b(?:at|on)\s+(.+?)(?:\s+(?:this|last)\s+(?:month|week|year)|\s+today)?$/.exec(q);
    if (place && place[1].length >= 2 && !/^(the )?(month|week|year|today|average|total)$/.test(place[1])) return { merchant: place[1] };
    if (lastMonth) {
      const before = s.spending.reduce((sum, r) => sum + (r.lastMonth ?? 0), 0);
      return { text: `You spent ${money(before)} last month, bills included, not counting transfers.`, href: "/budget", link: "See budget" };
    }
    const w = s.weeks;
    if (w && /\blast week\b/.test(q)) return { text: `You spent ${money(w.lastWeek)} last week, bills included.`, href: "/transactions", link: "See transactions" };
    if (w && /\b(this week|week so far)\b/.test(q)) return { text: `${money(w.thisWeek)} spent so far this week, bills included.`, href: "/transactions", link: "See transactions" };
    if (w && /\btoday\b/.test(q)) return { text: w.today > 0 ? `${money(w.today)} spent today.` : "Nothing spent today. *impressed tail wag*", href: "/transactions", link: "See transactions" };
    const total = s.spending.reduce((sum, r) => sum + r.spent + (r.bills ?? 0), 0);
    return { text: `${money(total)} spent so far this month, bills included, not counting transfers.`, href: "/budget", link: "See budget" };
  }

  // Extras: the subscriptions you could live without.
  if (/\b(subscriptions?|extras|streaming services?)\b/.test(q) && !/\b(due|coming up|upcoming|next|when)\b/.test(q) && s.extras) {
    if (s.extras.length === 0) return { text: "I don’t see any subscriptions repeating right now.", href: "/bills", link: "See bills" };
    const total = s.extras.reduce((sum, e) => sum + e.monthly, 0);
    const top = [...s.extras].sort((a, b) => b.monthly - a.monthly).slice(0, 4).map((e) => `${e.name} ${money(e.monthly)}`);
    return { text: `${s.extras.length} extra${s.extras.length === 1 ? "" : "s"}, about ${money(total)} a month: ${top.join(", ")}${s.extras.length > 4 ? ", and more" : ""}.`, href: "/bills", link: "See bills" };
  }

  // Bills: one by name ("Netflix") or by what it is ("rent" for a landlord's name), or what's coming up.
  const live = s.bills.filter((b) => b.active);
  const kind = Object.entries(CATEGORY_WORDS).find(([key, words]) => ["housing", "utilities", "insurance", "loans"].includes(key) && words.some((w) => ` ${q} `.includes(` ${w} `)));
  const bill = mentioned(q, live) ?? (kind ? ([...live].filter((b) => b.category === kind[0]).sort((a, b) => (a.nextDate < b.nextDate ? -1 : 1))[0] ?? null) : null);
  // The biggest one.
  if (/\b(biggest|largest|most expensive|highest) (bill|payment)s?\b/.test(q)) {
    const top = [...live].filter((b) => b.category !== "card").sort((a, b) => a.amount - b.amount)[0];
    if (!top) return { text: "I don’t see any regular bills yet.", href: "/bills", link: "See bills" };
    return { text: `Your biggest bill is ${top.name}, ${money(top.amount)}, next due ${formatShort(top.nextDate)}.`, href: "/bills", link: "See bills" };
  }
  // Asked about one bill, or just named it ("rent").
  if (bill && (/\b(due|when|next|bill|pay|paid|cost|how much)\b/.test(q) || q.split(" ").length <= 3)) {
    const days = diffDays(bill.nextDate, s.today);
    const when = days <= 0 ? "today" : days === 1 ? "tomorrow" : `on ${formatShort(bill.nextDate)}`;
    return { text: `${bill.name} (${money(bill.amount)}) is next due ${when}.`, href: "/bills", link: "See bills" };
  }
  if (/\b(bills?|due|coming up|upcoming|subscriptions?|payments? coming)\b/.test(q)) {
    const until = /\bbefore payday\b/.test(q) && s.nextPayday ? s.nextPayday : /\bthis month\b/.test(q) ? monthEnd(monthOf(s.today)) : /\btoday\b/.test(q) ? s.today : null;
    const limitDays = until ? diffDays(until, s.today) : 7;
    const soon = s.bills.filter((b) => b.active && diffDays(b.nextDate, s.today) >= 0 && diffDays(b.nextDate, s.today) <= limitDays).sort((a, b) => (a.nextDate < b.nextDate ? -1 : 1));
    const span = until ? (until === s.today ? "today" : until === s.nextPayday ? `before payday on ${formatShort(until)}` : "the rest of this month") : "the next week";
    if (soon.length === 0) return { text: `Nothing due ${span}. *relaxed tail wag*`, href: "/bills", link: "See bills" };
    const list = soon.slice(0, 4).map((b) => `${b.name} ${money(b.amount)} ${diffDays(b.nextDate, s.today) === 0 ? "today" : formatShort(b.nextDate)}`);
    const total = soon.reduce((sum, b) => sum + Math.abs(b.amount), 0);
    return { text: `${soon.length} due ${span}, ${money(total)} in all: ${list.join(", ")}${soon.length > 4 ? ", and more" : ""}.`, href: "/bills", link: "See bills" };
  }

  // Pushing back on a purchase answer, and nothing else was asked: he holds his ground.
  if (last && PUSHBACK.test(q)) {
    const { verdict, reason } = last.plan ? judgePlan(last.amount, last.item, last.plan, s) : judgePurchase(last.amount, last.item, s);
    if (verdict !== last.verdict) return { text: `The numbers have moved since I last looked. ${pick(OPENERS[verdict], seed)} ${reason}`, verdict: { ...last, verdict }, href: "/", link: "See the month" };
    return { text: `${pick(HOLDING[verdict], seed)} ${reason}`, verdict: { ...last, verdict }, href: "/", link: "See the month" };
  }

  // An event by its bare name, or "what did DreamCon cost?": last, so a goal, a bill or a hello by the same name came first.
  const named = eventAnswer(q, s, false);
  if (named) return named;
  // A stream by its bare name, last for the same reason.
  const namedStream = streamAnswer(q, s, false);
  if (namedStream) return namedStream;

  if (/\bbudget\b/.test(q)) {
    return { text: `${money(s.leftToSpend)} is free to spend this month, after every bill and your savings: about ${money(s.perDay)} a day for ${s.daysLeft} days.`, href: "/budget", link: "See budget" };
  }

  return null;
}
