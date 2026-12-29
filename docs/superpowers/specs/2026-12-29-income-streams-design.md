# Income streams: where the money comes from

Asked for by the owner on 2026-12-29: to label their different streams of income and keep track of
each, because a payout from content creation had just been announced as a refund. The design below is
my reading of that; the calls marked as mine are open to change.

## Intent

The owner has more than one kind of money coming in (a job paid every two weeks, content creation paid
out now and then by a company they also pay). Passbook knows "paychecks" and lumps everything else together, and its phone
note called every other deposit a refund. The owner wants to name each stream themselves and see what
each one brings in.

## What was wrong

- The money-in note called any deposit that wasn't income or a transfer a "Refund from <name>". The
  bank filed the creator payout under "Everything else", so it read "Refund from <payer>" and counted
  as money back against spending instead of income.
- Nothing in the app could say what a deposit was *for*.

## Goals

- Name a stream ("Job", "Content creation") and put a deposit in it, in one tap from the deposit or
  from a list of payers that have no label yet.
- Remember it for that payer: past deposits from them are labelled too, and new ones label themselves.
- See each stream's total this month, this year, month by month and year by year, with its deposits.
- A deposit in a stream is income, whatever the bank filed it under.
- The phone note names the stream, and only says "refund" when it has a reason to.
- Nickel answers "how much did I make from content creation?" and "where does my income come from?".

## Non-goals

- Planning the month on a stream (expected content income). The plan still projects only the regular
  paycheck. (My call: irregular income shouldn't be promised to the budget.)
- Tax estimates or set-asides for self-employed income.
- More than one stream per deposit.
- Not in the Claude connector's list of changes (that list is the owner's to extend).

## Anti-goals

- A remembered payer rule that files what the owner *pays* that company as income (the owner may pay
  a company for a subscription and be paid by it too). Rules apply to money in only.
- A label lost when a pending deposit settles.
- A partner in look-only view able to change labels.

## Approaches

1. **A stream is the owner's own label on a deposit, remembered per payer** (`income_streams`,
   `transactions.stream_id`, `income_stream_rules` keyed by the bank's name for the payer). Chosen. It
   is how categories already work here (the row holds the truth, a rule fills it in on arrival), so one
   odd deposit can be taken out of a stream without breaking the rule, and totals are a plain sum.
2. **Streams as categories of the owner's own** ("Content creation" next to "Income"). Every screen
   that adds up income checks `category === "income"`; a second income-like category would have to be
   taught to the plan, the budget, paychecks, notifications and Nickel one by one, and a miss would
   silently drop money from "Came in".
3. **Work it out on read from payer rules only** (no column). Smallest change, but a single deposit
   could never be an exception, and the owner asked to label *their* streams, not only payers.

## The design

**What the owner sees**

- **Income**, a new screen under Wealth (`/income`): this year's money in as the headline, a card per
  stream (this month, this year), then the last twelve months as columns.
- **No stream yet**: payers of income that have no label, each one tap away from a stream
  ("Every deposit from <payer> counts as Job now", with Undo).
- **Other money in**: recent deposits not counted as income (refunds, money back). One that is really
  income opens to be given a stream.
- **One stream** (`/income?open=<id>`): its total, year by year, month by month, who pays it and every
  deposit. Rename, and Remove with Undo (the deposits stay income; only the label goes). A payer there
  opens to stop (or start) adding its deposits on their own.
- **On a deposit**: the editor has "Income stream" (None, each stream, "+ New stream…") for money in,
  with "Do this for every deposit from <payer>" ticked. Lists show the stream's name on the row.
- **Phone note**: "Content creation: money in" for a labelled deposit; "Refund from <store>" only for
  money back on a card, a bank description that says so, or money back from somewhere at least that
  much was spent in the last 90 days; otherwise plain "Money in".

**Rules**

- Only money in (amount above zero) can carry a stream. Giving a deposit a stream files it as Income
  and locks that, so a bank update can't move it back.
- A label only shows and counts while the deposit is filed as Income; move it to another category and
  the label goes quiet (and comes back if it's moved back).
- "Every deposit from <payer>" matches the bank's own text for the payer (`merchantKey`), money in
  only. Remembering a *category* for that company no longer moves its labelled deposits.
- A remembered payer only files money into a bank account: never a round-up or a move to or from the
  owner's own vault, and never money back (on a card, or what the bank calls a refund). Any one of those can
  still be put in a stream by hand. What the bank sync files this way is locked, like the owner's own label.
- On bank sync, money in from a remembered payer arrives as Income in that stream, unless the owner has
  already filed that row themselves.
- Stream names: 1 to 40 letters, unique per person ignoring case; at most 30 streams.
- Every write checks the stream and the deposits are the person's own. Reads are open to the partner's
  look-only view; writes are not. Undo of a removed stream brings it back under a new id.
- Labelling a deposit is a small win (`stream`, 3 XP, 10 a day, once per deposit, taken back by Undo).
- The sample household has two made-up streams (its payroll and its side payouts) and leaves interest
  unlabelled, so every part of the screen has something in it.

**How it's built (my calls)**

- `src/server/streams.ts` holds every read and write, modelled on `src/server/events.ts`.
  `src/lib/income.ts` adds income up by stream, month and year (pure, tested).
- Routes: `GET/POST /api/income`, `GET/PATCH/DELETE /api/income/[id]`, `POST /api/income/label`,
  `POST /api/income/restore`.
- `syncTransactions` reads the payer rules next to the category rules.
- `notifyFacts` carries the stream's name and the stricter refund test; `moneyInNote` words it.
