import type { HoursEstimate, PayRate, WeekStartDay } from "./finance/paycheck-hours";
import type { SavingsView } from "@/server/queries";
import type { NameSource } from "./finance/names";
import type { UserCategory } from "./categories";
import type { ISODate } from "./dates";
import type { IncomeTotals, Payer } from "./income";
import type { NoSpendWeek } from "./finance/nospend";
import type { MonthAhead } from "./finance/forecast";
import type { MonthPlan } from "./finance/plan";
import type { CategoryBudget } from "./finance/budget";
import type { RecurringSeries } from "./finance/recurring";
import type { CancelHelp } from "./finance/subscriptions";

/** Shapes the API returns. Shared by route handlers and pages. */

export type Me = {
  user: { name: string; email: string };
  demo: boolean;
  today: ISODate;
  bankLinking: { available: boolean; sandbox: boolean };
  /** Categories the person made themselves. */
  categories: UserCategory[];
  /** Looking at a partner's Passbook (look only): whose. Null in the person's own. */
  viewing?: { name: string } | null;
  /** The person's partner, and whether they share their Passbook right now. */
  partner?: { name: string; theirs: boolean } | null;
};

export type TxView = {
  id: string;
  date: ISODate;
  name: string;
  rawName: string | null;
  amount: number;
  category: string;
  pending: boolean;
  note: string | null;
  accountId: string;
  accountName: string;
  accountMask: string | null;
  createdAt: string;
  /** What the bank calls it (the merchant when known). Renames never change this. */
  bankName: string;
  /** A name given to this one transaction only. */
  customName: string | null;
  /** The event or holiday this purchase is tagged with ("DreamCon"), if any. Only a label. */
  eventId: string | null;
  eventName: string | null;
  /** The stream of income this deposit is in ("Content creation"), while it's filed as income. */
  streamId: string | null;
  streamName: string | null;
  /** Where `name` came from: a one-off name, a name rule, the automatic tidy-up, or the bank as is. */
  nameSource: NameSource;
  ruleId: string | null;
  /** True when that rule only covers this exact amount. */
  ruleExact: boolean;
  /** Spare change moved into savings after a purchase (shown grouped, and kept off Home's latest). */
  roundUp?: boolean;
};

export type AccountView = {
  id: string;
  itemId: string | null;
  name: string;
  institutionName: string;
  mask: string | null;
  type: string;
  subtype: string | null;
  balance: number;
  available: number | null;
  creditLimit: number | null;
  nextPaymentDueDate: ISODate | null;
  minimumPayment: number | null;
  aprPercent: number | null;
};

export type GoalView = {
  id: string;
  /** The real account it follows (a SoFi vault): its balance is what's saved, so nothing is put in by hand. */
  account: { id: string; name: string } | null;
  name: string;
  target: number;
  saved: number;
  monthlyContribution: number;
  /** Saved as a share of each paycheck (0.05 = 5%) instead of a set amount a month. */
  paycheckShare: number | null;
  /** Paychecks where the person saved less, or skipped (amount 0). */
  marks: { date: ISODate; amount: number }[];
  targetDate: ISODate | null;
  /** When the goal is reached at the current pace. Null if never. */
  projectedDate: ISODate | null;
  status: "reached" | "ahead" | "on_track" | "behind" | "overdue" | "no_date";
  /** Saved minus where the plan says you'd be today; positive is ahead. */
  gap: number | null;
  daysLeft: number | null;
  /** To reach it by its date from now. */
  perMonth: number | null;
  perWeek: number | null;
  perPayday: number | null;
  nextPayday: ISODate | null;
  /** What actually goes in a month, lately. */
  pace: number;
};

export type GoalDetailPayload = {
  today: ISODate;
  goal: GoalView;
  startDate: ISODate;
  startSaved: number;
  /** Saved over time, from the start to today. */
  history: { date: ISODate; amount: number }[];
  expectedNow: number | null;
  checkpoints: { date: ISODate; amount: number; met: boolean | null }[];
  milestones: { percent: 25 | 50 | 75 | 100; amount: number; reachedOn: ISODate | null; projected: ISODate | null }[];
  deposits: { id: string; date: ISODate; amount: number }[];
  ideas: { title: string; detail: string; href?: string }[];
  /** How often pay arrives, e.g. "Every 2 weeks", when there's regular income. */
  payFrequency: string | null;
};

export type RecurringView = RecurringSeries & {
  accountName: string;
  /** Cost per month, positive cents, whatever the schedule. */
  monthly: number;
  cancelled: boolean;
  /** Where to go to manage or cancel it. */
  help: CancelHelp;
  /** A yearly or quarterly charge coming within 30 days: easy to forget, worth a warning. */
  renewsSoon: boolean;
  /** It first charged within about the last three months. */
  startedRecently: boolean;
  /** What the bank calls it; `name` is what the owner sees. */
  bankName: string;
  /** The saved name rule giving it its name, if any. */
  ruleId: string | null;
  /** True when that rule only covers one exact amount. */
  ruleExact: boolean;
  /** A shared bill (rent split with a partner): the part that's the person's, e.g. 0.5. Amounts are already that part. */
  share: number | null;
  /** The latest charge without a name of its own, for renaming the bill. */
  sampleId: string;
  /** "Tell me when it's paid": a phone notification when the bank shows it paid. */
  notifyPaid: boolean;
  /** Set for a bill added by hand (by the owner, Nickel or Claude) rather than found in the history. */
  manual: {
    id: string;
    addedBy: "you" | "nickel" | "claude";
    startDate: ISODate;
    /** The bank's own repeating charge for it, once found: from then on that one counts instead. */
    seenAtBank: string | null;
    /** When the bank showed this one paid ahead of its date. */
    paidOn: ISODate | null;
  } | null;
};

/** A charge from a known subscription service that hasn't repeated yet: probably a new sign-up or a trial that converted. */
export type PossibleSubscription = { key: string; name: string; amount: number; date: ISODate; help: CancelHelp };

export type UpcomingBill = {
  key: string;
  date: ISODate;
  name: string;
  amount: number;
  kind: "bill" | "subscription" | "card";
  /** True when the amount is an estimate from past charges. */
  estimated: boolean;
  /** A card payment: the amount is the minimum due (paying more, or the whole balance, is up to the person); this is the whole balance. */
  owed?: number;
  /** A shared bill (rent split with a partner): the part that's yours, e.g. 0.5. The amount is already your part. */
  share?: number;
};

export type NetWorthPoint = { date: ISODate; assets: number; debts: number; net: number };

/** Something on Home that wants the person's attention, with where to go to deal with it. */
export type AttentionItem = { kind: "bank" | "accounts" | "due" | "price" | "budget" | "pace" | "renewal" | "new" | "save"; title: string; detail: string; href: string };

export type Overview = {
  today: ISODate;
  attention: AttentionItem[];
  /** The no-spend week (the month's last seven days), when it's near, on, or just over; with what's left over and the goals it can go to. */
  noSpend: (NoSpendWeek & { leftover: number; goals: GoalView[] }) | null;
  firstName: string;
  plan: MonthPlan;
  netWorth: { net: number; assets: number; debts: number; change: number; series: NetWorthPoint[] };
  recent: TxView[];
  upcoming: UpcomingBill[];
  /** Everything due in the next 30 days, not just the few listed. */
  upcomingTotal: number;
  /** Categories with a limit (ones needing a look first); everyday spent in them; what's available in them; what's left; money with no job yet. */
  budget: { rows: BudgetRow[]; totalSpent: number; totalLimit: number; left: number; unplanned: number };
  goals: GoalView[];
  investments: { total: number; change: number; costBasis: number; series: { date: ISODate; value: number }[] };
  sync: SyncStatus;
};

export type SyncStatus = {
  lastSyncedAt: string | null;
  linkedInstitutions: number;
  needsAttention: number;
  /** Banks with a new account waiting to be added (same connection). */
  newAccounts: { id: string; institutionName: string }[];
};

export type BudgetRow = CategoryBudget;

export type BudgetPlanView = {
  income: number;
  bills: number;
  saving: number;
  /** This month's everyday budgets. */
  budgeted: number;
  /** Carried into them from earlier months with rollover (negative when overspent). */
  carried: number;
  /** Positive: money with no job yet. Negative: the plan asks for more than comes in. */
  unplanned: number;
  budgetedSpent: number;
  unbudgetedSpent: number;
  everydaySpent: number;
  /** The same number as Home's "left to spend". */
  leftToSpend: number;
  /** What has come in so far (the rest of `income` is still expected), and what bills have been paid (the rest of `bills` is still due). */
  incomeReceived: number;
  /** Of what has come in, the paychecks; the rest is other money in (a tax refund, interest). */
  incomePay: number;
  billsPaid: number;
  /** What's free to spend, spread over the days left. */
  perDay: number;
};

/** One paycheck in a month: came in, or still expected (at the usual, or what the owner said it'll be). */
export type Paycheck = {
  key: string;
  /** The deposit itself once it's in, so it can be opened. Null while it's still expected. */
  id: string | null;
  name: string;
  date: ISODate;
  amount: number;
  usual: number;
  received: boolean;
  /** It came in well under the usual (a week off, missed days): at least a tenth less. */
  lighter: boolean;
  adjusted: boolean;
  /** Working days a paycheck covers (10 for every two weeks), for "2 days short". */
  workdays: number;
  /** Where the amount comes from: it came in, the owner set it, worked out from hours, or the usual. */
  source: "in" | "set" | "hours" | "usual";
  /** The estimate from hours, when there is one (kept even when the owner's own amount wins). */
  estimate: HoursEstimate | null;
};

/** Paychecks worked out from hours: the setup, the rate, the weeks to fill in, and what's been learned. */
export type HoursPayload = {
  setup: { seriesKey: string; seriesName: string; weekStartDay: WeekStartDay; gapDays: number } | null;
  rate: PayRate | null;
  usual: number | null;
  model: { points: number; within: number | null; unit: "dollars" | "hours" } | null;
  /** Weeks that have started, behind paychecks still to come. */
  weeks: { weekStart: ISODate; hours: number | null; payday: ISODate }[];
  /** Both weeks behind each of the latest paychecks that came in, newest paycheck first. */
  earlier: { weekStart: ISODate; hours: number | null; payday: ISODate }[];
  /** For setting up: the regular paycheck and its latest paychecks in, newest first. */
  candidate: { seriesKey: string; seriesName: string; paychecks: { date: ISODate; amount: number }[] } | null;
};

export type BudgetPayload = {
  month: string;
  today: ISODate;
  isCurrent: boolean;
  /** Days left in the month, today included, and days in it. */
  daysLeft: number;
  days: number;
  /** Over and on-pace-to-go-over first, then the rest with limits, then spending with no limit. */
  rows: BudgetRow[];
  plan: BudgetPlanView;
  /** Everyday spending this month, and the limits added up. */
  totalSpent: number;
  totalLimit: number;
  income: number;
  /** Money in vs money out (bills included) for recent months, oldest first. */
  months: { month: string; income: number; spending: number }[];
  /** This month only: day by day, for the pace chart. */
  monthPlan: MonthPlan | null;
  /** This month only, while some everyday spending has no limit: a starting budget from what's usually spent. */
  suggestion: { limits: { category: string; limit: number }[]; trimmed: boolean; room: number } | null;
  /** Saving, as part of the budget: the goals, what's been put toward them, and this month's savings to-dos (one per goal per paycheck). */
  savings: { goals: GoalView[]; putAside: number } & SavingsView;
  /** The month's paychecks, in and still expected; an expected one can be set lighter. */
  paychecks: Paycheck[];
  hours: HoursPayload;
  /** The next paycheck still to come, this month or next. */
  nextPaycheck: Paycheck | null;
  /** This month and later ones: the month split at each payday, with a forecast of spending. */
  ahead: MonthAhead | null;
};

/** An event or holiday purchases are tagged with, and what it has cost so far. */
export type EventView = {
  id: string;
  name: string;
  /** Everything tagged added up: money out, less anything tagged that came back. Whole cents. */
  total: number;
  count: number;
  /** The first and last days something tagged was bought. Null with nothing tagged yet. */
  first: ISODate | null;
  last: ISODate | null;
};

export type EventDetail = EventView & {
  /** Largest first. */
  byCategory: { category: string; total: number; count: number }[];
  /** Newest first: "Christmas" used again next year shows each year's total. */
  byYear: { year: string; total: number; count: number }[];
  /** Newest first. */
  transactions: TxView[];
};

export type EventsPayload = { today: ISODate; events: EventView[] };
export type EventPayload = { today: ISODate; event: EventDetail };

/** A stream of income the owner named, with what it has brought in. */
export type StreamView = { id: string; name: string } & IncomeTotals & {
  /** Who pays it, as shown on screen, the latest first. */
  payers: string[];
};

export type IncomePayload = {
  today: ISODate;
  /** The last twelve months ("2026-01"), oldest first. */
  months: string[];
  total: IncomeTotals;
  /** The stream that has brought in most this year first. */
  streams: StreamView[];
  /** Income with no stream yet, and who paid it: each one tap from a label. */
  unlabelled: IncomeTotals & { payers: Payer[] };
  /** Recent money in that isn't counted as income (a refund, money back), newest first. */
  other: TxView[];
};

export type StreamDetail = StreamView & {
  /** Newest first. */
  byYear: { year: string; total: number; count: number }[];
  /** Who pays it, and whether new deposits from them label themselves. */
  from: (Payer & { remembered: boolean })[];
  /** Newest first. */
  transactions: TxView[];
};
export type StreamPayload = { today: ISODate; months: string[]; stream: StreamDetail };

export type TransactionsPayload = {
  today: ISODate;
  transactions: TxView[];
  total: number;
  hasMore: boolean;
  accounts: { id: string; name: string; mask: string | null }[];
};

/** One charge from a bill or an Extra that has gone out. Amount is signed (negative). */
export type PaidBill = { id: string; seriesKey: string; date: ISODate; name: string; amount: number; kind: "bill" | "subscription"; category: string; accountName: string; share?: number };

export type RecurringPayload = {
  today: ISODate;
  series: RecurringView[];
  upcoming: UpcomingBill[];
  /** What bills and Extras charged this month and last, newest first. Card payments are transfers, so never here. */
  paid: PaidBill[];
  monthlyBills: number;
  monthlySubscriptions: number;
  possible: PossibleSubscription[];
};

export type DebtView = {
  id: string;
  name: string;
  institutionName: string;
  type: string;
  balance: number;
  aprPercent: number | null;
  payment: number | null;
  /** Where the payment figure came from, so the screen can say so. */
  paymentSource: "yours" | "bank" | "history" | null;
  /** A card that is paid off as it goes isn't costing interest, so it is left out of the plan. */
  paidInFull: boolean;
  /** A card whose payments lately only cover what's put on it (rent paid back, say), so it isn't going down. */
  notShrinking: boolean;
  /** Bills charged to this card this month (rent, say): part of its balance until they're paid back. */
  billsThisMonth: { total: number; names: string[] } | null;
  paidOffMonth: string | null;
  interest: number;
  /** Position in the order extra money is aimed (1 = first). Null when not in the plan. */
  order: number | null;
};

/** What interest and fees have cost (positive cents). */
export type CostsView = {
  thisMonth: number;
  last90: number;
  thisYear: number;
  interestYear: number;
  feesYear: number;
  byAccount: { name: string; interest: number; fees: number }[];
  latest: { name: string; account: string; date: ISODate; amount: number; kind: "interest" | "fee" }[];
};

export type DebtPayload = {
  today: ISODate;
  costs: CostsView;
  totalOwed: number;
  extra: number;
  strategy: "avalanche" | "snowball";
  debts: DebtView[];
  /** At the regular payments only. */
  base: { months: number | null; debtFreeMonth: string | null; totalInterest: number; balances: number[] };
  /** With the extra each month. */
  plan: { months: number | null; debtFreeMonth: string | null; totalInterest: number; balances: number[] };
  /** Debts left out because the interest rate or payment isn't known yet. */
  needsDetails: number;
};

export type RecapPayload = {
  /** Monday to Sunday of the week being looked back on. */
  from: ISODate;
  to: ISODate;
  spent: number;
  spentBefore: number;
  income: number;
  count: number;
  noSpendDays: number;
  topCategories: { category: string; spent: number }[];
  biggest: { name: string; amount: number; date: ISODate } | null;
  billsPaid: { count: number; total: number };
  savedToGoals: number;
  netWorthChange: number | null;
  /** The most recent week only: the week ahead, and the check-in worth doing. */
  ahead: {
    from: ISODate;
    to: ISODate;
    leftToSpend: number;
    perDay: number;
    bills: { name: string; date: ISODate; amount: number }[];
    paychecks: { name: string; date: ISODate; amount: number }[];
    budgetsOver: string[];
    budgetsHeading: string[];
    noSpend: { start: ISODate; end: ISODate; phase: "soon" | "on" } | null;
    /** Charges in the last 30 days still in "Everything else". */
    unsorted: number;
    /** Last month's leftover, ready to put in savings. */
    leftover: number | null;
    /** Paid by the hour: last week (its first day) and whether its hours are in. Null when hours aren't set up. */
    hours: { lastWeek: ISODate; done: boolean } | null;
    /** This week's review is done (its XP is in). */
    reviewed: boolean;
  } | null;
};

export type NetWorthPayload = {
  today: ISODate;
  net: number;
  assets: number;
  debts: number;
  change: number;
  series: NetWorthPoint[];
  accounts: AccountView[];
};

export type LinkedInstitution = {
  id: string;
  institutionName: string;
  status: string;
  error: string | null;
  lastSyncedAt: string | null;
  /** The bank has a new account waiting to be added to this connection. */
  newAccounts: boolean;
  accounts: AccountView[];
};

export type AccountsPayload = {
  institutions: LinkedInstitution[];
  manual: AccountView[];
  /** Apple Card, brought in from its statements (Apple doesn't let websites link it). Null until the first one. */
  appleCard: { accountId: string; owed: number; transactions: number; pendingTaps: number; lastDate: ISODate | null } | null;
};

/** What an Apple Card statement holds, before it's brought in. */
export type AppleCardPreview = {
  from: ISODate;
  to: ISODate;
  total: number;
  /** Not brought in before. */
  fresh: number;
  already: number;
  /** In the file but not cleared yet: they come in with a later statement. */
  pending: number;
  /** Taps already in Passbook that this statement confirms. */
  confirmedTaps: number;
  /** Taps it shows never went through (declined, or a tip changed the amount): they're dropped. */
  droppedTaps: number;
  /** What Passbook has the card owing now (null before the first statement). */
  owedNow: number | null;
  /** A starting point for "what it owes now": the last balance plus new charges, less new payments. Null for the first statement. */
  suggestedOwed: number | null;
  /** Sample household: a made-up statement is used, never the person's file. */
  sample: boolean;
};

/** A tap a statement dropped, kept in the Undo so it can be put back exactly. */
export type DroppedTap = { id: string; date: ISODate; name: string; amount: number; category: string; categoryLocked: boolean; note: string | null; customName: string | null; eventId?: string | null; createdAt: string };

export type AppleCardImport = {
  added: number;
  /** Taps this statement confirmed (they became its lines). */
  confirmed: string[];
  /** Taps it dropped. */
  removed: DroppedTap[];
  skipped: number;
  from: ISODate;
  to: ISODate;
  /** When it was brought in: Undo finds exactly these rows by it. */
  batch: string;
  previousOwed: number | null;
  /** What this import set the card owing, so a stale Undo leaves a newer balance alone. */
  owed: number;
  /** Whether this import earned XP (only then does Undo take it back). */
  earned: boolean;
  accountId: string;
};

/** What Undo needs from an import. */
export type AppleCardUndo = Pick<AppleCardImport, "batch" | "to" | "previousOwed" | "owed" | "earned"> & Partial<Pick<AppleCardImport, "confirmed" | "removed">>;

export type HoldingView = {
  id: string;
  accountId: string;
  accountName: string;
  symbol: string | null;
  name: string;
  assetClass: string;
  quantity: number;
  price: number;
  value: number;
  costBasis: number | null;
};

export type InvestmentsPayload = {
  today: ISODate;
  total: number;
  costBasis: number;
  change: number;
  series: { date: ISODate; value: number }[];
  accounts: AccountView[];
  holdings: HoldingView[];
  allocation: { assetClass: string; value: number }[];
};

export type GoalsPayload = {
  today: ISODate;
  goals: GoalView[];
  savingsBalance: number;
  savingsAccounts: AccountView[];
  /** Total moved into savings accounts each month, oldest first. */
  monthlySaved: { month: string; amount: number }[];
};

export const ASSET_CLASS_LABEL: Record<string, string> = {
  us_stocks: "US stocks",
  intl_stocks: "International stocks",
  bonds: "Bonds",
  cash: "Cash",
  crypto: "Crypto",
  other: "Other",
};

export const ACCOUNT_TYPE_LABEL: Record<string, string> = {
  depository: "Cash",
  investment: "Investments",
  property: "Things you own",
  credit: "Credit cards",
  loan: "Loans",
};

/** A saved name: every charge the bank calls something (optionally at one amount) goes by this name. */
export type NameRuleView = { id: string; name: string; key: string; amount: number; bankNames: string[]; count: number; lastDate: ISODate | null };

/** Bank text that still looks like code, with a tidier name to offer. */
export type UnclearName = { key: string; bankName: string; suggestion: string; count: number; lastDate: ISODate; sampleId: string; amount: number; category: string };

export type NamesPayload = { rules: NameRuleView[]; unclear: UnclearName[] };

/** Something Nickel or Claude changed for the owner, with Undo. */
export type ActivityItem = { id: string; actor: "nickel" | "claude"; summary: string; createdAt: string; undone: boolean; canUndo: boolean };
