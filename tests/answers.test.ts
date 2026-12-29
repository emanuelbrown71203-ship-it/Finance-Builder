import { describe, expect, it } from "vitest";
import { answerQuestion, judgePurchase, planIn, type Answer, type Snapshot } from "@/lib/nickel/answers";

const snap: Snapshot = {
  today: "2026-11-21",
  firstName: "Sam",
  leftToSpend: 123_456,
  perDay: 12_346,
  daysLeft: 10,
  incomeReceived: 569_264,
  incomeExpected: 853_896,
  bills: [
    { name: "Parkview Apartments", nextDate: "2026-12-01", amount: -215_000, active: true, category: "housing" },
    { name: "Netflix", nextDate: "2026-12-09", amount: -1_799, active: true, category: "entertainment" },
    { name: "Geico", nextDate: "2026-11-23", amount: -13_250, active: true, category: "insurance" },
    { name: "Spotify", nextDate: "2026-11-27", amount: -1_199, active: true, category: "entertainment" },
    { name: "Hulu", nextDate: "2026-06-06", amount: -999, active: false, category: "entertainment" },
  ],
  spending: [
    { category: "dining", label: "Restaurants & coffee", spent: 31_250, limit: 40_000 },
    { category: "groceries", label: "Groceries", spent: 52_010, limit: null },
  ],
  goals: [
    { id: "g1", name: "Emergency fund", saved: 480_000, target: 1_500_000, status: "no_date", perMonth: null, targetDate: null, projectedDate: "2028-09-01" },
    { id: "g2", name: "Two weeks in Japan", saved: 150_000, target: 450_000, status: "behind", perMonth: 37_500, targetDate: "2027-08-31", projectedDate: null },
  ],
  netWorth: 8_123_400,
  netWorthChange: 210_000,
  latest: { name: "Tartine Bakery", amount: -1_210, date: "2026-11-21" },
  cash: 420_000,
  savings: 1_200_000,
  nextPayday: "2026-11-27",
  priciestDebt: { name: "Cashback Visa", apr: 24.99 },
};
const ask = (q: string) => answerQuestion(q, snap) as Answer;

describe("answering everyday questions from the person's own numbers", () => {
  it("says what's free to spend, however it's asked", () => {
    for (const q of ["What's left to spend?", "what's free to spend?", "how am I doing this month", "How much can I spend per day", "what’s left"]) {
      expect(ask(q).text, q).toBe("$1,234.56 is free to spend this month, after every bill and your savings: about $123.46 a day for 10 days.");
    }
    expect((answerQuestion("what's left", { ...snap, leftToSpend: -5_000 }) as Answer).text).toMatch(/^You’re over by \$50 this month, with 10 days to go/);
  });

  it("says how much is over, and what's spoken for, in the owner's words", () => {
    const over = { ...snap, leftToSpend: -41_200, spending: [{ category: "groceries", label: "Groceries", spent: 74_149, limit: 65_000 }, { category: "dining", label: "Restaurants & coffee", spent: 10_000, limit: 28_000 }] };
    expect((answerQuestion("how much am I over?", over) as Answer).text).toBe("You’re over by $412 this month: spending has gone past what came in, after bills and savings. Over budget: Groceries by $91.49.");
    expect(ask("am I over?").text).toBe("You’re not over: $1,234.56 is still free to spend this month.");
    const withMonth = { ...snap, month: { billsPaid: 99_900, everyday: 86_100, billsDue: 102_600, saving: 12_400 } };
    expect((answerQuestion("what's spoken for?", withMonth) as Answer).text).toBe(
      "$8,538.96 came in this month ($5,692.64 so far, $2,846.32 still coming). $1,860 is already spent ($999 on bills, $861 everyday). $1,150 is spoken for ($1,026 for bills still to pay, $124 for savings). That leaves $1,234.56 free to spend.",
    );
    expect((answerQuestion("give me the breakdown", withMonth) as Answer).text).toMatch(/is spoken for/);
  });

  it("knows what's coming up and when a named bill is due", () => {
    expect(ask("what bills are coming up?").text).toBe("2 due the next week, $144.49 in all: Geico $132.50 Nov 23, Spotify $11.99 Nov 27.");
    expect(ask("when is rent due").text).toBe("Parkview Apartments ($2,150) is next due on Dec 1.");
    expect(ask("when's my insurance due").text).toBe("Geico ($132.50) is next due on Nov 23.");
    expect(ask("when is Netflix due?").text).toBe("Netflix ($17.99) is next due on Dec 9.");
    expect(ask("what's due this month").text).toMatch(/^2 due the rest of this month/);
    // A bill that stopped isn't "coming up".
    expect(ask("when is hulu due").text).not.toMatch(/Hulu \(/);
  });

  it("says what was spent on a category, with its limit", () => {
    expect(ask("how much did I spend on eating out this month?").text).toBe("You’ve spent $312.50 on Restaurants & coffee this month of your $400 limit.");
    expect(ask("how much have I spent on groceries").text).toBe("You’ve spent $520.10 on Groceries this month.");
    // A place rather than a category is looked up on the server.
    expect(answerQuestion("how much did I spend at Costco", snap)).toEqual({ merchant: "costco" });
  });

  it("knows how each goal is doing", () => {
    expect(ask("how's my Japan goal").text).toBe("“Two weeks in Japan” is behind its track: $1,500 of $4,500. About $375 a month from now gets it there by Aug 31.");
    expect(ask("how much is in the emergency fund?").text).toMatch(/^“Emergency fund”: \$4,800 of \$15,000 saved/);
    expect(ask("how are my goals doing").text).toMatch(/^2 goals: 0 on track or ahead, 1 behind/);
  });

  it("answers net worth, the latest charge, money in, and a hello", () => {
    expect(ask("what's my net worth").text).toBe("Your net worth is $81,234, up $2,100 over the last 30 days.");
    expect(ask("what was my last purchase").text).toBe("The latest is $12.10 at Tartine Bakery on Nov 21.");
    expect(ask("did I get paid").text).toBe("$5,692.64 has come in this month, of about $8,538.96 expected.");
    // When other money came in too (a refund), he says how much of it was pay.
    expect((answerQuestion("did I get paid", { ...snap, incomeReceived: 211_850, incomePay: 159_850, incomeExpected: 211_850 }) as Answer).text).toBe("$2,118.50 has come in this month, of about $2,118.50 expected. $1,598.50 of it was paychecks; $520 was other money.");
    expect((answerQuestion("did I get paid", { ...snap, incomePay: 569_264 }) as Answer).text).toBe("$5,692.64 has come in this month, of about $8,538.96 expected.");
    expect(ask("hi nickel").text).toMatch(/^Hi Sam!/);
    expect(ask("good boy").text).toMatch(/happy beeps/);
  });

  it("says nothing when it didn't understand, and never gives advice", () => {
    expect(answerQuestion("what's the weather", snap)).toBeNull();
    expect(answerQuestion("", snap)).toBeNull();
    const all = ["what's left", "what bills are coming up", "how's my japan goal", "how are my goals", "net worth", "help", "spent on dining"].map((q) => ask(q).text.toLowerCase());
    for (const t of all) expect(t).not.toMatch(/\byou should\b|\byou must\b|\bi recommend\b|\binvest in\b/);
  });
});

describe("the questions the owner asked that he couldn't answer", () => {
  const more: Snapshot = {
    ...snap,
    spending: [
      { category: "dining", label: "Restaurants & coffee", spent: 31_250, limit: 40_000, lastMonth: 35_000, status: "watch" },
      { category: "groceries", label: "Groceries", spent: 52_010, limit: 50_000, lastMonth: 48_000, status: "over" },
      { category: "housing", label: "Home & rent", spent: 0, limit: null, lastMonth: 215_000, bills: 215_000 },
    ],
    accounts: [
      { name: "Everyday Checking", kind: "checking", balance: 420_000 },
      { name: "High Yield Savings", kind: "savings", balance: 1_200_000 },
      { name: "Cashback Visa", kind: "card", balance: 269_726 },
      { name: "Auto Loan", kind: "loan", balance: 1_456_939 },
    ],
    weeks: { today: 0, thisWeek: 39_180, lastWeek: 70_342 },
    extras: [
      { name: "Netflix", monthly: 1_799 },
      { name: "Spotify", monthly: 1_199 },
    ],
  };
  const say = (q: string) => (answerQuestion(q, more) as Answer).text;

  it("says what's owed, on cards, on loans, or on one card", () => {
    expect(say("how much do I owe")).toBe("You owe $17,266.65 across 2 cards and loans: Auto Loan $14,569.39, Cashback Visa $2,697.26.");
    expect(say("what's my credit card balance")).toBe("You owe $2,697.26 across 1 card: Cashback Visa $2,697.26.");
    expect(say("how much do I owe on my loans")).toBe("You owe $14,569.39 across 1 loan: Auto Loan $14,569.39.");
    expect(say("how much is on my cashback visa")).toBe("Cashback Visa has $2,697.26 on it.");
    // When it's due is a bills question.
    expect(say("when is my credit card due")).not.toMatch(/You owe/);
  });

  it("says what's in the bank", () => {
    expect(say("how much money do I have")).toBe("$4,200 in checking and $12,000 in savings.");
    expect(say("how much is in my checking")).toBe("$4,200 in checking.");
    expect(say("how much is in savings")).toBe("$12,000 in savings.");
  });

  it("says what was spent this week, last week, today and last month", () => {
    expect(say("how much did I spend this week")).toBe("$391.80 spent so far this week, bills included.");
    expect(say("how much did I spend last week")).toBe("You spent $703.42 last week, bills included.");
    expect(say("how much did I spend today")).toMatch(/Nothing spent today/);
    expect(say("how much did I spend last month")).toBe("You spent $2,980 last month, bills included, not counting transfers.");
    expect(say("what did I spend last month")).toMatch(/last month/);
  });

  it("looks up a store rather than the latest charge", () => {
    expect(answerQuestion("what did I spend at amazon", more)).toEqual({ merchant: "amazon" });
    expect(answerQuestion("how much did I spend at trader joe's this week", more)).toEqual({ merchant: "trader joe's" });
    expect(say("what did I just buy")).toMatch(/Tartine Bakery/);
  });

  it("answers about a bill asked by name, the biggest bill, and a card's bill", () => {
    expect(say("rent")).toBe("Parkview Apartments ($2,150) is next due on Dec 1.");
    expect(say("what's my biggest bill")).toBe("Your biggest bill is Parkview Apartments, $2,150, next due Dec 1.");
    expect(say("how much is my cashback visa bill")).toBe("Cashback Visa has $2,697.26 on it.");
  });

  it("says what interest and fees have cost", () => {
    const withCosts = { ...more, costs: { thisMonth: 5_377, thisYear: 48_500, interestYear: 35_600, feesYear: 12_900 } };
    expect((answerQuestion("how much interest have I paid", withCosts) as Answer).text).toBe("$485 in interest and fees this year ($356 interest, $129 fees), $53.77 of it this month.");
    expect((answerQuestion("what's the interest rate on my loan", withCosts) as Answer | null)?.text ?? "").not.toMatch(/interest and fees this year/);
  });

  it("says where the money goes, how the budgets stand, what's saved, income and subscriptions", () => {
    expect(say("where is my money going")).toBe("This month the most has gone to Home & rent ($2,150), Groceries ($520.10), Restaurants & coffee ($312.50).");
    expect(say("am I over budget")).toBe("Groceries is $20.10 over. Restaurants & coffee is on pace to go over.");
    expect(say("how much have I saved")).toBe("$12,000 in savings accounts. Your goals have $6,300 put toward them.");
    expect(say("how much do I make")).toMatch(/has come in this month/);
    expect(say("show me my subscriptions")).toBe("2 extras, about $29.98 a month: Netflix $17.99, Spotify $11.99.");
  });
});

describe("a straight answer about a purchase, and he holds to it", () => {
  it("says yes, not yet or no from the numbers, with the reason", () => {
    const yes = ask("can I afford a $40 pizza night?");
    expect(yes.text).toMatch(/^(Yes, that fits\.|Paws up: that fits\.|Yes\. Woof!) You’d still have \$1,194\.56 left this month/);
    expect(yes.verdict).toEqual({ amount: 4_000, item: "pizza night", verdict: "yes" });
    const wait = ask("should I buy a $1,000 tv");
    expect(wait.verdict?.verdict).toBe("wait");
    expect(wait.text).toMatch(/would leave \$234\.56 for 10 days, about \$23\.45 a day\. After payday on Nov 27 it’s an easier yes\./);
    const no = ask("can I afford a $2,000 couch");
    expect(no.verdict?.verdict).toBe("no");
    expect(no.text).toMatch(/would put this month \$765\.44 past what’s left after bills and goals, and paying from savings would set your goals back\./);
  });

  it("says plainly when a purchase would put the bills at risk", () => {
    const r = judgePurchase(410_000, "laptop", snap);
    expect(r.verdict).toBe("no");
    expect(r.reason).toMatch(/checking \$44\.49 short of the \$144\.49 in bills and Extras due before payday on Nov 27\. That puts the household’s bills at risk\./);
  });

  it("doesn't cave to pleading, but does look again at a new price", () => {
    const first = ask("can I afford a $2,000 couch");
    for (const push of ["but I really want it", "come on, it's on sale", "are you sure?", "please, just this once", "I deserve it"]) {
      const again = answerQuestion(push, snap, first.verdict) as Answer;
      expect(again.verdict?.verdict, push).toBe("no");
      expect(again.text, push).toMatch(/^(Still no|I hear you|No again)/);
      expect(again.text, push).toContain("$765.44");
    }
    const cheaper = answerQuestion("what about $300?", snap, first.verdict) as Answer;
    expect(cheaper.verdict).toEqual({ amount: 30_000, item: "couch", verdict: "yes" });
    expect(cheaper.text).toMatch(/^At \$300, that changes things\./);
  });

  it("asks how much when there's no price, and keeps out of investment picks", () => {
    expect(ask("should I buy it?").text).toMatch(/^How much is it\?/);
    const texts = ["can I afford a $40 pizza", "should I buy a $1,000 tv", "can I afford a $2,000 couch"].map((q) => ask(q).text.toLowerCase());
    for (const t of texts) expect(t).not.toMatch(/\binvest in\b|\bbuy (stock|shares|crypto)\b/);
  });
});


describe("the things a review caught", () => {
  it("never takes a bare number for a price, but does count '2 at $45 each'", () => {
    expect(ask("should I buy a 65 inch tv").text).toMatch(/^How much is it\?/);
    expect(ask("can I afford an iphone 16 pro").text).toMatch(/^How much is it\?/);
    expect(ask("can I afford 2 tickets at $45 each").verdict).toMatchObject({ amount: 9_000, item: "tickets" });
    expect(ask("can I afford a $25,000 car").verdict?.item).toBe("car");
  });

  it("stays out of investing", () => {
    for (const q of ["should I buy $500 of bitcoin", "can I afford $300 of an index fund", "is it a good idea to buy stocks"]) {
      const a = ask(q);
      expect(a.verdict, q).toBeUndefined();
      expect(a.text, q).toMatch(/I don’t pick investments: I’m a robot dog, not a financial advisor/);
    }
  });

  it("doesn't warn about bills at risk when there's no checking account to go by", () => {
    const cardsOnly = { ...snap, cash: null };
    expect((answerQuestion("can I afford a $100 dinner", cardsOnly) as Answer).verdict?.verdict).toBe("yes");
    expect((answerQuestion("can I afford a $100 dinner", cardsOnly) as Answer).text).not.toMatch(/at risk/);
  });

  it("answers a real follow-up question instead of treating it as pleading", () => {
    const first = ask("can I afford a $2,000 couch");
    expect((answerQuestion("but when is rent due", snap, first.verdict) as Answer).text).toBe("Parkview Apartments ($2,150) is next due on Dec 1.");
    expect((answerQuestion("please tell me what's due this month", snap, first.verdict) as Answer).text).toMatch(/due the rest of this month/);
    expect((answerQuestion("but I want it", snap, first.verdict) as Answer).text).toMatch(/^(Still no|I hear you|No again)/);
  });

  it("gets the smaller questions right", () => {
    expect(answerQuestion("is netflix worth it", snap)).not.toMatchObject({ text: expect.stringMatching(/net worth/) });
    expect(ask("when is payday?").text).toBe("Next payday looks like Nov 27, in 6 days.");
    expect(ask("what bills are due before payday").text).toMatch(/due before payday on Nov 27/);
    expect(ask("how much did I spend for the month").text).toMatch(/spent so far this month/);
    expect((answerQuestion("how much did I spend on dining last month", { ...snap, spending: [{ ...snap.spending[0], lastMonth: 41_000 }] }) as Answer).text).toBe("You spent $410 on Restaurants & coffee last month.");
  });
});

describe("buying on a payment plan", () => {
  it("reads the plan from the words: pay in 4 every two weeks unless said otherwise", () => {
    expect(planIn("can i afford it on a payment plan")).toEqual({ count: 4, everyDays: 14 });
    expect(planIn("what if i pay it in 4")).toEqual({ count: 4, everyDays: 14 });
    expect(planIn("split it into 3 payments")).toEqual({ count: 3, everyDays: 14 });
    expect(planIn("can i get it with affirm")).toEqual({ count: 4, everyDays: 14 });
    expect(planIn("a laptop over 6 months")).toEqual({ count: 6, everyDays: 30 });
    expect(planIn("12 monthly payments")).toEqual({ count: 12, everyDays: 30 });
    expect(planIn("pay it off over 8 weeks")).toEqual({ count: 4, everyDays: 14 });
    expect(planIn("can i afford a 300 jacket")).toBeNull();
  });

  it("judges the payments, not the whole price, and names the thing even when asked about 'them'", () => {
    const a = ask("I need new headphones $250. Can I afford them if I put them on a payment plan");
    expect(a.verdict).toEqual({ amount: 25_000, item: "headphones", verdict: "yes", plan: { count: 4, everyDays: 14 } });
    expect(a.text).toMatch(/^(Yes, that fits\.|Paws up: that fits\.|Yes\. Woof!) \$62\.50 today, then \$62\.50 every two weeks until Jan 2 \(4 payments\)\. This month that leaves \$1,172\.06, about \$117\.20 a day\. Only take it if it’s 0% interest\.$/);
    const monthly = ask("can I afford a $1,200 laptop over 6 months");
    expect(monthly.text).toContain("$200 today, then $200 every month until Apr 21 (6 payments). This month that leaves $1,034.56, about $103.45 a day.");
  });

  it("says when the cards are already costing interest: 0% only, paid from checking", () => {
    const withCosts = { ...snap, costs: { thisMonth: 17_787, thisYear: 60_000, interestYear: 40_000, feesYear: 20_000 } };
    expect((answerQuestion("can I afford $250 headphones on a payment plan", withCosts) as Answer).text).toMatch(/Only take it at 0% interest, paid from checking, not a card: your cards already cost \$177\.87 in interest and fees this month\.$/);
  });

  it("puts bills first: a plan that leaves checking short before payday is a no", () => {
    const tight = { ...snap, cash: 10_000 };
    const a = answerQuestion("can I afford $250 headphones on a payment plan", tight) as Answer;
    expect(a.verdict?.verdict).toBe("no");
    expect(a.text).toMatch(/Even split up, the headphones would leave checking \$106\.99 short of the \$144\.49 in bills due before payday on Nov 27\. That puts the household’s bills at risk\./);
  });

  it("keeps the no-spend week: the first payment would land in it, and so would any purchase", () => {
    const lastWeek = { ...snap, today: "2026-11-25" };
    const plan = answerQuestion("can I afford $250 headphones on a payment plan", lastWeek) as Answer;
    expect(plan.verdict?.verdict).toBe("wait");
    expect(plan.text).toMatch(/It’s your no-spend week through Nov 30, and the first \$62\.50 would come out today\. Start the plan on Dec 1 or later and ask me again\./);
    const pizza = answerQuestion("can I afford a $40 pizza", lastWeek) as Answer;
    expect(pizza.verdict?.verdict).toBe("wait");
    expect(pizza.text).toMatch(/It’s your no-spend week through Nov 30: bills only\. The pizza can wait until Dec 1/);
  });

  it("looks again when asked 'what if I pay it in 4', and holds to the plan answer when pushed", () => {
    const first = ask("can I afford a $2,000 couch");
    expect(first.verdict?.verdict).toBe("no");
    const split = answerQuestion("what if I pay it in 4", snap, first.verdict) as Answer;
    expect(split.verdict).toEqual({ amount: 200_000, item: "couch", verdict: "yes", plan: { count: 4, everyDays: 14 } });
    expect(split.text).toMatch(/^On a payment plan, that changes things\. .* \$500 today, then \$500 every two weeks until Jan 2 \(4 payments\)\./);
    const pushed = answerQuestion("are you sure?", snap, split.verdict) as Answer;
    expect(pushed.verdict?.verdict).toBe("yes");
    expect(pushed.text).toContain("$500 today");
  });
});

describe("savings, each paycheck", () => {
  const saving = { planned: 40_000, saved: 10_000, toDo: 15_000, todos: [{ goalName: "Emergency Savings", date: "2026-11-10", remaining: 0, status: "done" }, { goalName: "DreamCon", date: "2026-11-10", remaining: 15_000, status: "todo" }, { goalName: "DreamCon", date: "2026-11-24", remaining: 15_000, status: "coming" }] };
  it("says what's put aside this month and what's still to do", () => {
    const withSaving = { ...snap, saving };
    expect((answerQuestion("how am I doing on savings?", withSaving) as Answer).text).toBe("$100 of $400 put aside this month. Still to do: DreamCon $150 (Nov 10 paycheck).");
    expect((answerQuestion("what should I save this paycheck", withSaving) as Answer).link).toBe("See savings");
    const allDone = { ...snap, saving: { planned: 40_000, saved: 40_000, toDo: 0, todos: [] } };
    expect((answerQuestion("did I save this month", allDone) as Answer).text).toBe("$400 of $400 put aside this month. All done! *proud wag*");
  });

  it("says whether saving more fits, from the month's numbers and checking before payday", () => {
    expect(ask("can I save $200 more this month?").text).toBe("Yes: $200 more would still leave $1,034.56 free to spend this month, about $103.45 a day. *proud wag*");
    expect(ask("can I afford to save $2,000?").text).toMatch(/^Not this month: only \$1,234\.56 is free after bills and the savings already planned\. Saving \$1,234\.56 more would keep the month even\./);
    expect((answerQuestion("can I put aside $300", { ...snap, cash: 30_000 }) as Answer).text).toMatch(/^Not from checking right now/);
  });
});

describe("the next paycheck, worked out from hours", () => {
  const withPay = (nextPaycheck: Snapshot["nextPaycheck"]) => (q: string) => answerQuestion(q, { ...snap, nextPaycheck }) as Answer;

  it("says what the next paycheck should be, and the hours behind it", () => {
    const ask = withPay({ date: "2026-11-27", amount: 101_200, source: "hours", hours: [{ hours: 34, usual: false }, { hours: 37, usual: true }] });
    expect(ask("how much will my next paycheck be?").text).toBe("About $1,012 on Nov 27, from your hours (34 and 37 usual).");
    expect(ask("what's my next paycheck").text).toBe("About $1,012 on Nov 27, from your hours (34 and 37 usual).");
    expect(ask("how much is my paycheck").text).toMatch(/^About \$1,012 on Nov 27/);
  });

  it("says when it's the usual, or an amount the owner set", () => {
    expect(withPay({ date: "2026-11-27", amount: 284_632, source: "usual", hours: null })("how much will my next paycheck be").text).toBe("About $2,846.32 on Nov 27, your usual paycheck.");
    expect(withPay({ date: "2026-11-27", amount: 200_000, source: "set", hours: null })("how much will my next paycheck be").text).toBe("$2,000 on Nov 27, the amount you set for it.");
  });

  it("still answers when payday is", () => {
    const ask = withPay({ date: "2026-11-27", amount: 101_200, source: "hours", hours: [{ hours: 34, usual: false }, { hours: 37, usual: false }] });
    expect(ask("when is payday?").text).toBe("Next payday looks like Nov 27, in 6 days.");
  });
});

describe("what an event or holiday cost", () => {
  const events = [
    { id: "e_111111111111", name: "DreamCon", total: 89_686, count: 2, first: "2026-07-24", last: "2026-07-27" },
    { id: "e_222222222222", name: "Christmas 2026", total: 41_250, count: 9, first: "2026-11-02", last: "2026-11-20" },
    { id: "e_333333333333", name: "Christmas 2025", total: 60_000, count: 12, first: "2025-11-28", last: "2025-12-24" },
    { id: "e_444444444444", name: "Lake weekend", total: 73_440, count: 2, first: "2026-08-13", last: "2026-08-28" },
    { id: "e_555555555555", name: "Mom’s birthday", total: 0, count: 0, first: null, last: null },
    { id: "e_666666666666", name: "Returns", total: -2_500, count: 1, first: "2026-10-03", last: "2026-10-03" },
  ];
  const withEvents: Snapshot = { ...snap, events };
  const askE = (q: string) => answerQuestion(q, withEvents) as Answer;

  it("answers by the event's name, however it's asked", () => {
    for (const q of ["How much did I spend on DreamCon?", "what did dreamcon cost", "DreamCon total", "how much was DreamCon", "dreamcon"]) {
      expect(askE(q), q).toEqual({ text: "You spent $896.86 on DreamCon: 2 purchases, Jul 24 to 27.", href: "/events?open=e_111111111111", link: "See it" });
    }
    expect(askE("how much did I spend on the lake weekend?").text).toBe("You spent $734.40 on Lake weekend: 2 purchases, Aug 13 to 28.");
  });

  it("lists each one when a word fits more than one event", () => {
    expect(askE("how much did I spend on Christmas?")).toEqual({ text: "Christmas 2026: $412.50 (9 purchases). Christmas 2025: $600 (12 purchases).", href: "/events", link: "See events" });
    expect(askE("how much did christmas 2025 cost").text).toBe("You spent $600 on Christmas 2025: 12 purchases, Nov 28 to Dec 24, 2025.");
  });

  it("says so when nothing is tagged yet, or only money back is", () => {
    expect(askE("how much did I spend on mom's birthday?").text).toBe("Nothing is tagged for Mom’s birthday yet. Tag a purchase and I’ll keep the tally.");
    expect(askE("what did returns cost").text).toBe("Only money back is tagged for Returns: $25.");
  });

  it("leaves every other question alone", () => {
    // Time words in an event's name don't catch questions about time.
    expect(askE("how much did I spend last weekend?")).not.toMatchObject({ href: "/events?open=e_444444444444" });
    expect(askE("what did I spend this week")).not.toMatchObject({ link: "See it" });
    // A category or a store still answers as before, with events or without.
    expect(askE("how much did I spend on restaurants?")).toEqual(ask("how much did I spend on restaurants?"));
    expect(answerQuestion("how much did I spend at Target?", withEvents)).toEqual({ merchant: "target" });
    expect(askE("how much is my rent?")).toEqual(ask("how much is my rent?"));
    expect(askE("what's left to spend?")).toEqual(ask("what's left to spend?"));
    // A purchase is still judged, even when it names an event.
    expect(askE("can I afford $300 of DreamCon merch?").verdict).toBeTruthy();
    // No events at all: as before.
    expect(answerQuestion("how much did I spend on DreamCon?", snap)).toEqual({ merchant: "dreamcon" });
  });

  it("never gives advice about it", () => {
    for (const q of ["how much did I spend on DreamCon?", "how much did I spend on Christmas?"]) expect(askE(q).text).not.toMatch(/\b(should|recommend|invest|buy|sell)\b/i);
  });

  // A household where events share their names with a goal, a bill, a store and a card.
  const busy: Snapshot = {
    ...snap,
    bills: [...snap.bills, { name: "Disney+", nextDate: "2026-12-11", amount: -1_399, active: true, category: "entertainment" }],
    goals: [
      ...snap.goals,
      { id: "g3", name: "Christmas", saved: 30_000, target: 80_000, status: "behind", perMonth: 25_000, targetDate: "2026-12-20", projectedDate: null },
      { id: "g4", name: "DreamCon 2027", saved: 10_000, target: 120_000, status: "on_track", perMonth: 15_000, targetDate: "2027-07-01", projectedDate: null },
    ],
    accounts: [{ name: "Apple Card", kind: "card", balance: 50_000 }],
  };
  const named = (names: string[]) => names.map((name, i) => ({ id: `e_00000000000${i}`, name, total: 89_686, count: 2, first: "2026-07-24", last: "2026-07-27" }));

  it("never takes a question meant for a goal, a bill, a card, a store or a hello", () => {
    const cases: [string[], string][] = [
      [["Christmas"], "how much have I saved for christmas?"],
      [["Christmas"], "how's my christmas goal"],
      [["Christmas"], "how much is in the christmas fund?"],
      [["Christmas"], "how much is left for christmas?"],
      [["Christmas"], "christmas"],
      [["Christmas 2026"], "how much have I saved for christmas?"],
      [["DreamCon"], "how much have I saved for dreamcon?"],
      [["Disney trip"], "how much is disney plus?"],
      [["Disney trip"], "how much does disney cost"],
      [["Disney trip"], "disney"],
      [["Disney trip"], "how much did I spend on disney this month?"],
      [["Netflix night"], "how much is netflix?"],
      [["Costco party"], "how much did I spend at costco this month?"],
      [["Costco party"], "what did I spend at costco"],
      [["Apple event"], "how much is on my apple card?"],
      [["Apple event"], "apple card"],
      [["Good Friday"], "good morning"],
      [["Good Friday"], "good boy"],
      [["Good Friday"], "good"],
      [["Hello Kitty cafe"], "hello"],
      [["Savings challenge"], "how much have I saved"],
      [["Rent party"], "how much is my rent?"],
      [["Budget blowout"], "how's my budget"],
      // A month or a day in an event's name isn't that event.
      [["December getaway"], "how much did I spend in december"],
      [["Good Friday"], "how much did I spend on friday"],
      // Investing and fees keep their own answers.
      [["Bitcoin conference"], "how much did I spend on bitcoin"],
      [["Late fees fiasco"], "how much have i paid in late fees"],
      // Names made of question words only answer to themselves.
      [["On"], "how much did I spend on groceries"],
      [["Spend"], "how much did I spend"],
      [["Total"], "what's the total"],
      [["&"], "how much did I spend on food & drink"],
    ];
    for (const [names, q] of cases) {
      expect(answerQuestion(q, { ...busy, events: named(names) }), `${q} (with “${names.join("”, “")}”)`).toEqual(answerQuestion(q, busy));
    }
  });

  it("still answers for the event when it shares its name with a goal or a store", () => {
    const one = { text: "You spent $896.86 on Christmas: 2 purchases, Jul 24 to 27.", href: "/events?open=e_000000000000", link: "See it" };
    const both = { ...busy, events: named(["Christmas"]) };
    for (const q of ["how much did I spend on christmas?", "what have I spent on Christmas so far", "how much did I spend at christmas"]) expect(answerQuestion(q, both), q).toEqual(one);
    // The whole name wins over "at <store>", and a name is found without its year.
    expect(askE("how much did I spend at DreamCon?").href).toBe("/events?open=e_111111111111");
    expect(askE("how much did I spend at christmas?").link).toBe("See events");
    expect(askE("christmas").link).toBe("See events");
    expect((answerQuestion("dreamcon", { ...snap, events: named(["DreamCon 2026"]) }) as Answer).href).toBe("/events?open=e_000000000000");
    // Just the name, with a word or two around it.
    expect(askE("the lake weekend").href).toBe("/events?open=e_444444444444");
    // A telling word is enough when the question is about what it cost.
    expect((answerQuestion("how much did I spend on dreamcon?", { ...snap, events: named(["DreamCon weekend"]) }) as Answer).href).toBe("/events?open=e_000000000000");
    // Short names and everyday names are still the owner's own words for it.
    expect((answerQuestion("how much did I spend in LA?", { ...snap, events: named(["LA"]) }) as Answer).href).toBe("/events?open=e_000000000000");
    expect((answerQuestion("how much did I spend on the trip?", { ...snap, events: named(["Trip"]) }) as Answer).href).toBe("/events?open=e_000000000000");
    expect((answerQuestion("total", { ...snap, events: named(["Total"]) }) as Answer).href).toBe("/events?open=e_000000000000");
    // An event whose own name has one of the other subjects' words in it.
    expect((answerQuestion("how much did I spend on the savings challenge?", { ...snap, events: named(["Savings challenge"]) }) as Answer).href).toBe("/events?open=e_000000000000");
  });

  it("doesn't let an event's name talk him out of a purchase answer", () => {
    const last = { amount: 500_000, item: "tv", verdict: "no" as const };
    const plea = "but please, it only costs a little and it's for dreamcon";
    expect((answerQuestion(plea, withEvents, last) as Answer).verdict).toMatchObject({ verdict: "no", amount: 500_000 });
    // Whatever he said to a plea before events existed, he says now.
    for (const q of [plea, "come on, I already spent so much on dreamcon", "please, dreamcon"]) expect(answerQuestion(q, withEvents, last), q).toEqual(answerQuestion(q, snap, last));
  });
});

describe("income streams", () => {
  const streams = [
    { id: "s_111111111111", name: "Job", month: 143_179, year: 1_243_029, lastYear: 0, count: 14 },
    { id: "s_222222222222", name: "Content creation", month: 10_058, year: 25_000, lastYear: 4_000, count: 3 },
    { id: "s_333333333333", name: "Tutoring", month: 0, year: 0, lastYear: 0, count: 0 },
    { id: "s_444444444444", name: "Paycheck", month: 0, year: 5_000, lastYear: 0, count: 1 },
  ];
  const withStreams: Snapshot = { ...snap, streams, unlabelledIncome: { month: 0, year: 82_387 } };
  const askS = (q: string) => answerQuestion(q, withStreams) as Answer;

  it("says what one stream has brought in, by its name", () => {
    for (const q of ["How much did I make from content creation?", "how much have I earned from Content Creation this year", "content creation income", "what has content creation paid me?"]) {
      expect(askS(q), q).toEqual({ text: "Content creation has brought in $250 this year, $100.58 of it this month.", href: "/income?open=s_222222222222", link: "See it" });
    }
    expect(askS("how much did I make from my job?")).toMatchObject({ text: "Job has brought in $12,430.29 this year, $1,431.79 of it this month.", href: "/income?open=s_111111111111" });
  });

  it("says so when a stream has brought in nothing yet this year", () => {
    expect(askS("how much did I make from tutoring?").text).toBe("Nothing has come in from Tutoring this year yet.");
    expect((answerQuestion("how much did I make from tutoring?", { ...withStreams, streams: [{ ...streams[2], lastYear: 30_000 }] }) as Answer).text).toBe("Nothing has come in from Tutoring this year yet. Last year it brought in $300.");
  });

  it("says where income comes from, the biggest first, with what has no label", () => {
    for (const q of ["Where does my income come from?", "what are my income streams", "show my streams of income", "income by stream", "what are my sources of income?"]) {
      expect(askS(q), q).toEqual({ text: "This year: Job $12,430.29, Content creation $250, Paycheck $50, and $823.87 with no label yet.", href: "/income", link: "See income" });
    }
    expect((answerQuestion("where does my income come from?", { ...withStreams, unlabelledIncome: { month: 0, year: 0 } }) as Answer).text).toBe("This year: Job $12,430.29, Content creation $250, Paycheck $50.");
  });

  it("leaves every other question about money in alone", () => {
    // A stream called "Paycheck" doesn't take payday, the next paycheck or the month's income.
    expect(askS("when's my next paycheck?").text).toMatch(/^Next payday/);
    expect(askS("how much income this month?").text).toMatch(/has come in this month/);
    expect(askS("how much did I make this month?").text).toMatch(/has come in this month/);
    // A purchase, a goal or spending that shares a stream's words isn't about the stream.
    const hrefOf = (q: string) => (answerQuestion(q, withStreams) as Answer | null)?.href ?? "";
    for (const q of ["how much did I spend on content creation gear?", "can I afford a $300 camera for content creation?", "how much have I saved for content creation?"]) expect(hrefOf(q), q).not.toContain("/income");
  });

  it("a stream that shares its name with a bill, a goal or a category doesn't take their answers", () => {
    const named = (name: string): Snapshot => ({ ...withStreams, streams: [...streams, { id: "s_555555555555", name, month: 0, year: 0, lastYear: 0, count: 0 }] });
    // Netflix is a bill here: every one of these was the bill's answer before there were streams.
    for (const q of ["netflix", "how much is netflix", "is netflix paid", "how much is my netflix"]) {
      expect((answerQuestion(q, named("Netflix")) as Answer | null)?.text, q).toBe((answerQuestion(q, snap) as Answer | null)?.text);
    }
    const hrefOf = (q: string, name: string) => (answerQuestion(q, named(name)) as Answer | null)?.href ?? "";
    for (const q of ["how much rent have I paid", "how much have I paid in rent", "rent", "how much is rent", "how much is my rent?"]) expect(hrefOf(q, "Rent"), q).not.toContain("/income");
    for (const q of ["how much is the car", "how much have I paid for the car", "is the car paid"]) expect(hrefOf(q, "Car"), q).not.toContain("/income");
    // Asked plainly about what it brought in, the stream still answers.
    expect((answerQuestion("how much did I make from netflix?", named("Netflix")) as Answer).text).toBe("Nothing has come in from Netflix this year yet.");
    expect((answerQuestion("how much has the car made me?", named("Car")) as Answer).href).toBe("/income?open=s_555555555555");
    // And its bare name, when nothing else goes by it.
    expect(askS("content creation").href).toBe("/income?open=s_222222222222");
    expect(askS("tutoring").text).toBe("Nothing has come in from Tutoring this year yet.");
  });

  it("answers as before when there are no streams", () => {
    expect(ask("where does my income come from?").text).toMatch(/has come in this month/);
    expect(ask("how much did I make from content creation?").text).toMatch(/has come in this month/);
  });
});
