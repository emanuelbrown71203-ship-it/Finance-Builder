# Working on Passbook

@AGENTS.md

Passbook is the owner's personal finance app: every account in one place, transactions as they happen,
bills and subscriptions, budgets, net worth, savings goals and investments. README.md describes the
features and how it is built; this file is how to work on it.

## Who you're working with

- The owner is **not a developer**. Explain in plain language, describe what changed on screen, and never
  ask them to edit code or run commands.
- They use their apps on an iPhone from the home screen first, then iPad and laptop.
- Keep personal details out of the repository, commits and outside services.

## Read this first: the house style

**`docs/house-style.md` is the owner's standing list of how every app of theirs should look, feel and
behave** (phone first, bottom tab bar, pull to refresh, sheets that slide up, Undo instead of "are you
sure?", big bold titles, bright colours, Settings with light/dark, home-screen app setup). They asked
for it to be remembered and used whenever an app is built.

- Follow it for every screen and every change here.
- **When starting a new app for this owner, copy `docs/house-style.md` into the new repository and
  point that repository's CLAUDE.md at it.** Their other apps are the reference for how it looks in
  practice: `ProductivityApp` (Tasks for Two), `Grocery-List` (Roux), `YouTube-Dashboard`,
  `HOHOperationsHub`. The work in each sits on its `claude/…` branch, not on `main`.
- Reuse the shared pieces in `src/components/ui.tsx` (`Sheet`, `PageHeader`, `Button`, `Dialog`, `Fold`,
  `toast`, `confirm`, `Segmented`, `Field`, `Blocks`) before making anything new. Only use the colour tokens in
  `src/app/globals.css`.
- **The look is Neon Arcade** (house style, section 8), chosen by the owner because the old one felt
  bland: a daytime arcade in light mode, neon at night. Cards take `edge` + `shadow-card`, headline
  cards `hero-card` / `hero-figure`, bars are `Blocks`, menu and category icons are `PixelIcon`, titles
  and big numbers use `display` / `figure` (Bungee). Nickel (`nickel/robo-dog.tsx`) and the app icon
  (`nickel/mark.tsx`, `public/nickel-*`) are the neon pup the owner picked: keep them that way.
- If the owner says something about how an app should feel that isn't in the file yet, add it there.

## Things that must keep working

- **Sample-data mode** (no Plaid keys): one made-up household, with a new card purchase arriving every
  30 to 60 seconds. Every feature must work in it. It never writes to a real database.
- Money is whole cents. Amounts are signed: positive is money in. Debts are stored negative. Dates are
  `YYYY-MM-DD` text in the person's own time zone. Moving money between your own accounts is a
  "transfer" and is neither income nor spending.
- Bills and subscriptions are worked out from transaction history each time; only the person's own
  choices ("I cancelled this") are stored.
- **Budgets are for everyday spending.** Bills are necessities only (rent, utilities, insurance, loans,
  phone): their payments are planned separately and never counted against a category's budget.
  Subscriptions you could live without are **Extras**: everyday spending that counts in its category
  (Netflix in Entertainment). The Bills screen lists both, and one tap moves a charge between them.
  **Home & rent, Utilities, Insurance and Loan payments are necessity categories** (`isNecessity` in
  `src/lib/categories.ts`): everything spent in them is a bill, repeating or not (unless it's an Extra),
  so they're never offered a budget; moving a charge to another category makes it everyday spending. A $0
  budget is allowed ("nothing on this"). A bounced payment ("RETURNED … PAYMENT") is a transfer.
  Worked out on read (`src/lib/finance/budget.ts`); only limits and rollover are stored. The budget's plan must always add up to Home's "left to spend" (what rollover
  carried in from earlier months is shown separately). Removed budgets stay as rows with `removed_at`:
  read them through `loadLimits` / `budgetState`, never straight from the table.
- **A month is planned on the money expected that month, not only what's arrived** (the owner's rule):
  paychecks still to come count (projected from the recognised paycheck), and with no regular paycheck
  recognised the plan expects the usual (middle of the last three months' income) by month's end
  (`usualIncome`, `buildMonthPlan`). The owner is paid every two weeks ("TEAM MEMBERS" is always pay; a
  remember rule files it as Income).
- **Moving your own money is never income.** Money to or from one of the person's own vaults ("From Trip
  Vault", "To Emergency Fund Vault": `isOwnVaultMove`) is filed as a transfer when it syncs, whatever the bank
  calls it (the bank once filed money coming back out of a vault as income, which hid a week off work). A
  category the person remembered for it still wins. **"Came in" tells pay from other money**: the plan knows
  the paycheck part of what's come in (`incomePay`, `incomeSplit`; `isPay` says what a paycheck is), Home,
  Budget and Nickel say "$X in paychecks, $Y other money" once the other money is $20 or more, and the sheet
  behind "Came in" lists the paychecks (one that landed a tenth or more under what pay had been running at,
  `usualBefore`, is tagged "In, lighter") and then "Other money in" (a refund, interest), each opening to edit
  so the person's own money can be filed under Transfers.
- **A lighter paycheck re-plans the month.** On Budget, "Expected in this month" opens the month's
  paychecks; a coming one can be set to an amount or "1/2/3 days short" (`income_adjustments`, keyed by
  the paycheck's series and date), and the plan uses it (`buildMonthPlan`'s `incomeAdjust`), with Undo.
- **Paychecks from hours** (the owner is paid by the hour): the only inputs are each week's hours and,
  optionally, the hourly rate, never a dollar amount. Set up once in the Paychecks sheet (`pay_setup`: the
  paycheck series, the work week's first day, the days from a pay period's end to payday), then each week's
  hours (`work_hours`, hundredths) and rates from a week on (`pay_rates`). Take-home is **learned** from the
  hours behind past paychecks, because the bank only shows what lands: take-home = keep × gross − fixed
  (`src/lib/finance/paycheck-hours.ts`: a straight-line fit with 3+ spread paychecks, else the simple share;
  overtime past 40 a week at 1.5×; the earliest rate covers earlier weeks; a week not in yet counts as usual
  hours; "usually within $X" predicts each past paycheck from the others). A coming paycheck is planned at
  the owner's own set amount, else the hours estimate, else the usual (`plannedIncome`). The weekly review
  asks for last week's hours; Nickel answers "how much will my next paycheck be?". Logging a week is a win.
- **Interest & fees** are totalled on Debt payoff (this month, 90 days, this year, by account:
  `feesAndInterest`); Nickel answers "how much interest have I paid?".
- **Round-ups read as round-ups.** SoFi moves each purchase's spare change from checking into a vault,
  named after the store, on both sides. A transfer under a dollar between bank accounts (or "Roundup …")
  is shown as "Round-up from/for <store>" (`isRoundUp`, `roundUpName`), a day's are grouped into one line,
  and they're kept off Home's latest. **A goal can follow a savings account** (`goals.account_id`): its
  balance is what's saved and the money moving in and out is its track; nothing is added by hand.
- **Month ahead** (Budget, this month and later): the month split at each payday, with money in, bills
  and everyday spending, spent so far then forecast from the last three months' pattern by thirds of the
  month (front-loaded months forecast heavier early), nothing in the no-spend week, down to "about $X
  left at the end of the month" (`src/lib/finance/forecast.ts`).
- **Weekly review** (`/recap`, modelled on Tasks for Two's): last week, the week ahead (bills, paychecks,
  left to spend, budgets to watch, the no-spend week) and a check-in list; "Finish my review" is a win
  once a week (`review`, keyed by the week's Monday).
- **Categories of the owner's own** ("Car", "Tools": `user_categories`, keys "c_…", a name and a pixel
  icon) are everyday spending: budgetable, rememberable for a store, made from the category picker
  ("+ New category") or the Categories page on You, renamed, or removed with Undo (its charges go back to
  Everything else). `category()` knows them everywhere: in the browser once `/api/me` loads, and on the
  server because `withUser` runs each request inside the person's own (`src/server/category-scope.ts`).
  Saving a category checks it's built in or the person's own (`isUsableCategory`).
- **Event tags are only a label** (the owner's rule: "DreamCon", "Christmas"). A purchase can carry one
  event (`transactions.event_id` → `events`, the person's own, names unique ignoring case (the database holds
  that too: `events_user_name_idx`), at most 60), set
  from the transaction editor ("Event", with "+ New event…") or in bulk from the event's own screen ("Add
  purchases", up to 200 at a time). **Nothing under `src/lib/finance/` may read it**: budgets, bills, the
  plan and "free to spend" are the same with or without a tag (a test checks the budget doesn't move). An
  event's total is the money out less money back over its tagged purchases, any category, pending included
  (`src/server/events.ts`: `loadEvents`, `loadEvent`, with where it went and year by year). Spending has an
  Events tab (`/events`, one event at `/events?open=<id>` with Back). Tagging, renaming and removing all have
  Undo (removing an event untags its purchases and Undo puts both back); every write checks the event and
  the purchases are the person's own (`ownEvent`), and **an Undo never uses an event id from the request**: a
  removed event comes back under a new id made on the server (`restoreEvent`), so someone else's id and one
  nobody has are answered alike. The tag stays when a pending charge settles or a statement confirms an Apple
  Card tap. Tagging is a win (`tag`). Nickel answers "how much did I spend on DreamCon?" (`eventAnswer`): early
  only for a question plainly about spending on it, while the bare name and "what did X cost?" wait until
  everything else has had its turn, so a goal, a bill, a card, a store or a hello that shares the name keeps
  its own answer, and a plea after a purchase "no" is still held. The partner's look-only view can read
  events, never change them. Not in the Claude connector.
- **Income streams are the owner's own names for where money comes from** ("Job", "Content creation": the bank
  once filed a creator payout as "other", and it was announced as a refund). A deposit (money in only) can
  carry one stream (`transactions.stream_id` → `income_streams`, the person's own, names unique ignoring case,
  at most 30), set from the deposit's editor ("Income stream", with "+ New stream…") or in one tap from
  "No stream yet" on the Income screen. **Putting a deposit in a stream files it as income** (category
  `income`, locked); the label only shows and counts while the row is income, so moving it to another
  category makes it quiet and Undo brings it back. "Do this for every deposit from <payer>" remembers the
  payer (`income_stream_rules`, keyed by `merchantKey` of the bank's text, **money in only**: what's paid to
  the same company is never touched, and a deposit the person filed elsewhere is left alone). **A payer only
  files money into a bank account** (`payerCanFile`): never the person's own money (a round-up's savings side is
  named after the store; a vault move) or money back (on a card, or what the bank calls a refund), though any one
  of those can still be put in a stream by hand. The bank sync files new money in from a remembered payer the
  same way, locked like the person's own label (`loadStreamRules`, after "returned payment", before any
  remembered category), so one taken out of its stream stays out when it settles and stays income once its
  stream is gone; a remembered category's bulk move skips deposits in a stream. "Stop adding <payer>" takes it
  out of that one stream only. At most 200 remembered payers, and an Undo is no way past that. All of it in
  `src/server/streams.ts` (`labelIncome`, `restoreLabels`, `loadIncome`, `loadStream`) and `src/lib/income.ts`.
  Income is a screen in Wealth (`/income`, one stream at `/income?open=<id>` with Back): each stream this
  month, this year and month by month, who pays it, and "Other money in" (not income: a refund). Labelling,
  renaming and removing all have Undo (removing a stream leaves its deposits as income, and Undo puts the
  stream, its labels and its payers back); every write checks the stream and the deposit are the person's own
  (`ownStream`), and **an Undo never uses a stream id from the request**: a removed stream comes back under a
  new id made on the server (`restoreStream`). Labelling is a win (`stream`). **The plan still projects only
  the recognised paycheck**: a stream doesn't change what the month expects, only what has come in. The phone
  note names the stream ("Content creation: money in") and **only says "Refund from …" when it looks like
  one** (`looksLikeRefund`: back on a card, the bank's text says so, or at least that much was spent there in
  the last 90 days); otherwise it's "Money in". Nickel answers "how much did I make from content creation?"
  and "where does my income come from?" (`streamAnswer`), never for a question about spending, saving, a bill
  or the next paycheck: early only for a question plainly about earning ("make", "earned", "paid me", "from
  <stream>"), while the bare name waits until everything else has had its turn, so a stream called "Netflix" or
  "Rent" never takes the bill's answer. The partner's look-only view can read income, never change it. Not in
  the Claude connector.
- **The app has five places** (`src/components/nav.tsx`): Home, Spending, Bills, Wealth, You. No "More"
  menu. Spending switches Budget / Transactions / Events with tabs under the title. **Wealth's five screens (Net
  worth, Income, Savings, Investing, Debt payoff) each stand on their own**, with their own title and no tabs, as
  the owner prefers: on a phone the Wealth button opens a sheet to pick one, and the side menu on a wide
  screen lists them separately. A new screen joins a place (as a tab, a screen in Wealth's sheet, or a
  row on You), and Home stays short.
- **The bottom bar stays put: on a phone the page itself never scrolls** (the owner: "every time I swipe up,
  my bottom bar goes with it"; an iPhone drags whatever is pinned to a page that moves). Below `lg` the shell
  fills the display (`.app-shell`), the screen scrolls inside it (`#screen`, `.screen` in `globals.css`: no
  bounce, never hands a swipe on, always at least a pixel to scroll) and the bar is part of the shell, not
  `fixed`. Wide screens scroll the page as before. So **nothing asks the window where it is**: how far down
  and "did it scroll?" come from `src/components/screen-scroll.ts` (`scrolledBy`, `atTop`, `onScreenScroll`),
  and the shell decides where a screen starts (`ScreenMemory` in `shell.tsx`, drawn after `#screen` so it has
  the last word over the framework's own scrolling): a new screen starts at its top, going back returns a
  screen to where it was (again as it fills in), a link to a part of a screen (`/settings#notifications`) is
  left to scroll there, and a pop-up that changes the address under a list uses **`replaceInPlace(router,
  href)`, never `router.replace(href, { scroll: false })`** (which the shell would send to the top). What a
  page that scrolls gave for free is done by hand too: tapping the place you're on goes back to its top
  (`toTop`: an iPhone's tap on the clock can't reach a screen inside the shell), the screen holds the focus
  so Page Down and the arrows scroll it (`focusScreen`), and a page an iPhone's keyboard left out of place is
  put back, never while something is being typed into (`keepPageStill`). `tests/screen-scroll.test.ts` walks
  the source for all of that. Not checked on a real iPhone from here: ask the owner to try it.
- Bank access tokens are stored encrypted. The app can read accounts and can never move money.
- **Pull to refresh asks the banks to check now** (Plaid `/transactions/refresh`, `refreshItem`), at most
  once every five minutes per bank (`items.refreshed_at`, claimed atomically), only on a pull or the
  refresh button. Plaid otherwise checks 1 to 4 times a day. The owner agreed to it: it's included on the
  Plaid Trial plan but billed per call on paid plans, so never call it on a schedule or in a loop. New data
  arrives through the webhook; the app looks again 30 and 90 seconds after a pull (`syncNow`).
- **A new account at a bank already linked (a new SoFi vault) uses no new bank slot.** One sign-in at a bank
  is one connection (one Plaid Item) covering all its accounts. Plaid's `NEW_ACCOUNTS_AVAILABLE` webhook sets
  `items.new_accounts_at`; Home's "Needs a look" says "New <bank> account found" (not while the bank needs a
  new sign-in) and opens `/accounts?add=<id>`, which opens that bank's account picker: Plaid update mode with
  `account_selection_enabled` (`addAccountsLinkToken`), the same access token, never `assertCanLinkBank` /
  `claimBankSlot`. Finishing clears the flag and syncs with `accountsChosen`: an account Plaid no longer returns
  right after the person chose was unticked and is removed with its history (never on an ordinary sync, and
  never when the reply has no accounts). "Choose accounts" is on every working bank on Accounts. The Home line
  and the buttons are hidden in a partner's look-only view.
- **Card payments vary and needn't be in full** (the owner pays big balances down over time, and not
  the same amount every month). Paying a card is a transfer, so the amount never changes spending or
  "left to spend" (purchases count when they're made). "Coming up", its total and Nickel's purchase
  check set aside only a card's **minimum** due (shown with the balance beside it), never the whole
  balance. A card's payoff plan starts from how fast it has actually gone down lately
  (`recentMonthlyPaydown`: payments less new charges, the last three whole months, averaged), unless the
  person sets their own amount. Paying back rent or the month's spending put on a card is not paying down
  debt (the owner charges rent to a card and pays it back through the month), and a payment the bank
  sent back (same amount back out within ten days, filed as a transfer or a "fee") never counts. A card
  that charged interest or fees in the last 90 days is never "paid as you go". Each card says how much
  of this month's bills went on it, since that's part of its balance until it's paid back.
- **Shared bills count only the owner's part.** The owner pays half the rent and their partner sends the
  other half (it arrives as a transfer, not income). A bill's share (`recurring_overrides.share_bp`, 5000 =
  half, set on the bill's sheet: All mine / I pay half / Other %) scales that bill everywhere it's planned or
  totalled: its amounts, Coming up, Paid lately, Home's plan, the budget and Nickel (`loadRecurring` scales
  the bundle's history). The bank's own transaction is never changed, and a card's balance still has the
  whole charge.
- **Everything that asks for attention opens the thing itself.** "Needs a look" links straight to the bill
  (`/bills?open=<key>`), the budget category, or the flagged first charge (`/bills?possible=<key>`, with
  "It's not a subscription"); Coming up rows open their bill (a card's minimum opens Debt payoff); a budget
  category's charges open the transaction editor. The category picker groups Bills (necessities) apart
  from Everyday spending.
- **The no-spend week** is the last seven days of every month, the owner's own goal: nothing spent but
  bills (Extras count as spending), so what's left of the month goes to savings (`src/lib/finance/nospend.ts`,
  worked out from the month plan's days). Home shows a card from three days before (one block per day,
  green when clear) and for a week after, with "Put $X in savings" (a goal deposit; it can't move money).
  A whole clean week is a win (`nospendweek`, 75 XP, the Clean Week badge); Nickel cheers it on.
- **Savings is a to-do each paycheck** (`src/lib/finance/savings.ts`, `savingsFor`; the Savings card on
  Budget). A goal saves a share of each paycheck (`goals.paycheck_bp`, the owner puts 5% of each check into
  the Emergency Fund vault) or a set amount a month split across the month's paychecks. Each paycheck's
  savings is a to-do, counted as spoken for, that ticks itself off as money goes in: transfers of a dollar or
  more into the account the goal follows, or money recorded by hand ("I put it aside", Undo removes the
  deposit). "Save less this time" and "Skip this one" are kept in `saving_marks` (0 = skipped), with Undo.
  Each to-do says whether it fits ("Can you?": the month's free to spend, and checking against bills before
  payday). Reminders: Home's "Needs a look" (one line per goal, right after bills) and a phone note the day
  after payday and once more two days later, never on payday itself (an automatic transfer may take a day).
  A habit already in place (the same share of each paycheck into one savings account on payday,
  `savingHabit`) is offered in one tap: the goal follows that account at that share. Nickel answers "how am I
  doing on savings?" and "can I save $X more?".
- **Bills seen twice count.** Rent, utilities, insurance or a loan charged two months running at about
  the same amount is a bill (banks send only a few months at first); other charges need three. Interest
  and fees are never bills. The Bills screen lists what bills and Extras charged this month and last
  ("Paid lately"); card payments never appear there.
- **Apple Card comes in from its statements** (Apple shares it only with App Store apps, so Plaid can't
  link it on the web). `src/lib/finance/card-import.ts` reads Wallet's CSV export, and only Apple's own
  columns (OFX is refused: no categories, different dates); `src/server/card-import.ts` keeps it as a
  card account with no bank connection (`item_id` null, `plaid_account_id` "import:apple-card:<person>").
  Each cleared purchase is keyed by the day it was made, the day it cleared, its amount and its place
  among identical ones, so a statement brought in twice adds nothing. An import shows what's new before
  saving, asks what the card owes, and has Undo. The sample household uses a made-up statement, never
  the person's file.
- **Apple Card taps arrive live** through a private tap link (`src/server/card-taps.ts`,
  `/api/tap/<key>`), called by an iPhone Shortcuts Wallet automation ("Transaction" before iOS 26) with the merchant and
  amount. The link can only add a pending Apple Card purchase: it reads nothing back. Only a hash of its
  key is kept (`tap_keys`), making one needs a fresh "confirm it's you", it's rate limited, and it
  switches itself off after 180 days unused. A statement confirms each tap (same amount, within 3 days),
  keeping a category the person picked, and drops taps it shows never went through. The sample
  household has a test button instead of a link.
- **Phone notifications** (web push from the home-screen app; `src/server/notifications.ts`, wording in
  `src/lib/notifications.ts`): a bill the person follows is paid ("Tell me when it's paid" on the bill, or the
  list in Settings: `recurring_overrides.notify_paid`, settled payments only, after each bank sync),
  checking is short for bills it pays in the next 3 days (card-paid bills don't count, a card's minimum
  does), money in (paychecks, refunds, money sent; never a move between the person's own accounts or a
  round-up; a pending deposit is told about once, since its row survives settling), a budget at 80% and
  again over, bills due tomorrow (one note), Monday's weekly review, and the no-spend week's first day.
  All but bills paid can be switched off (`user_settings.notify_*`). **Never between 9 p.m. and 8 a.m.**:
  what came in overnight goes out with the first bank update after 8 (`afterSync`). The morning ones also
  come from a daily Vercel cron when `CRON_SECRET` is set (`vercel.json`, `/api/cron/notify`, GET only
  because the scheduler can't POST; 404 until the secret exists). Each note goes
  out once (`notifications_sent`). Push is written out by hand in `src/server/webpush.ts` (RFC 8291/8292,
  tested against the RFC's worked example): the site's push key is derived from `TOKEN_ENCRYPTION_KEY`
  (`derivedKey`), device addresses are stored encrypted (`push:<user>`), and notes only ever go to the
  browsers' own push services (`isPushEndpoint`). **A device's notes end with the sign-in it was turned on
  from** (`push_subscriptions.session_id`, cascades; an expired or idle sign-in's device is dropped when
  sending, after one last "Notifications are paused" note): signing out, sign out everywhere, a new password
  (other devices) or two weeks unused. Signing in again quietly puts a device back (`PushKeeper`, `auto`),
  except one removed from the list on another device (`push_removed`, kept across sign-ins; a renewed push
  address sends the one it `replaces`). "Show amounts" off leaves every dollar figure out (notes show on the lock screen).
  Notes are worked out after a sync (webhook, or `after()` on refresh), never inside `syncItem`.
  `public/sw.js` only shows notes and opens a screen on this site (`safeUrl`): it never caches. On an
  iPhone, notifications need Passbook on the home screen. The sample household (shared by every visitor)
  lists no devices, and "Send a test" there reaches only the device that pressed it.
- **Asking Nickel is one tap**: every bubble has "Ask me something". Anything worded as a question
  ("how much is my rent?", "rent") is answered, never taken for an instruction (`parseCommand` only acts
  on "add…", "new…", "can you add…" and the like), and what's typed survives the panel closing. He answers what's left, what's due,
  spending by category, store, today, this week, last week or last month, what's owed (cards, loans, one
  card), what's in the bank, where the money goes, which budgets are over, what's saved, income and
  Extras.
- **Nickel (the robo dog) points things out** from the person's own numbers, and never gives
  investment advice (no stock, fund or crypto picks); he says he isn't a financial advisor. His wording
  lives in `src/lib/nickel/brain.ts` and tests check for advice-like phrasing.
- **Asked about a purchase ("can I afford…?", "should I buy…?"), Nickel is headstrong**, at the owner's
  request: a straight yes / not yet / no from the household's numbers (`judgePurchase` in
  `src/lib/nickel/answers.ts`), with the reason in numbers, and a plain warning when bills would be at
  risk. Pleading or asking again never changes it; only new numbers (a different price) do. **On a
  payment plan** ("pay in 4", "over 6 months", "with Affirm": `planIn`, `judgePlan`) he judges the
  payments, not the price: the first today, the rest every two weeks (or month), bills before payday
  first, then this month's share, and says to take it only at 0% and paid from checking when cards are
  costing interest. **In the no-spend week any purchase is "not yet"** (the owner's own goal), unless
  bills are at risk ("no").
- **The month is explained the same way everywhere, in the owner's words** (`src/components/month-money.tsx`,
  on Home and Budget): Came in (so far, and still coming) − Already spent (bills, everyday) − Spoken for
  (bills still to pay, savings: promised, not spent yet) = **Free to spend**, or **Over by $X** in red.
  "Free to spend" is the one number (Home's and Budget's are the same; "Left in your budgets" is only the
  budgets' own total). Budgets say "Over by $X" plainly with "$Y spent of $Z" under it. Nickel answers
  "what's spoken for?", "how much am I over?" and "what's free to spend?" the same way.
- His instructions and questions are understood by rules (`src/lib/nickel/commands.ts`,
  `answers.ts`); talking uses the phone's own speech recognition and voice (`voice.ts`). "Chat with
  Claude" opens the owner's own Claude app. A built-in AI chat would send data to an outside service:
  ask the owner first.
- **Small wins earn XP** (`src/lib/game/progress.ts` for what's worth what; `win()` in
  `src/server/game.ts` records them where the change happens, in `player_wins`). XP never comes from
  the browser; each thing counts once (`ref`), each kind has a daily limit, Undo on the same day takes
  it back, and a failed win never blocks the real change. Give any new everyday task a win.
- **Names never overwrite the bank's text.** `transactions.name` stays what the bank sent; shown names
  come from `custom_name`, `name_rules` and the tidy-up in `src/lib/finance/names.ts`, applied on read.
  Anything that matches charges (bills, category rules, the Tasks link) keys on the bank's text.
- **The Claude connector only makes the changes the owner approved** (add a bill or one-off bill, add
  or change a savings goal and record money toward it, change a loan's rate or payment, rename charges).
  Every change goes through `src/server/actions.ts`, is written to the activity list with Undo, and is
  rate limited. It never deletes anything, moves money, or touches bank connections, sign-in, passkeys
  or keys. Anything beyond that list needs the owner's OK first. Nickel's "Tell me what to do" uses the
  same actions.
- **The Tasks for Two link never runs on sample data or Plaid’s practice banks**, only ticks bills
  the owner has linked to a merchant, only on settled payments, and writes each tick down before
  sending it. It accepts only a connector address on the one Tasks for Two server in
  `TASKS_FOR_TWO_HOST` (`isTasksLink`). Keep all four of those true.

## Security rules (the owner asked for this app to be "super secure")

- Every user route goes through `withUser` (`src/server/http.ts`), and every query and change is
  limited to `ctx.userId`. An id that comes from the request is never trusted on its own.
- Writes must come from the app itself (`assertSameOrigin`). Don't add a route that changes
  something on a GET.
- Secrets (bank tokens, the Tasks link) go through `encryptSecret(value, owner)`; keys and session
  tokens are stored only as hashes. Nothing secret goes in a log, an error message or the browser.
- **Never `console.error(error)`.** Log `describeError(error)` (`src/server/errors.ts`). A raw Plaid
  error carries the Plaid secret and a bank token; a raw database error carries the query's values.
  Every Plaid call goes through `call()` in `src/server/plaid.ts`, which strips them.
- New sign-in or key-guessing surfaces get a rate limit (`src/server/rate-limit.ts`). Once the database
  refuses a key, that server copy refuses it again from memory for a minute, and an address sending
  cookies that match no sign-in (60 a minute) isn't looked up for the rest of the minute, so a flood
  can't use up the database's few connections. Dates inside
  hand-written `sql` are bound with `sql.param(date, column)`: the in-memory database accepts a bare
  Date, real Postgres does not.
- Anything that adds a way into the account (a passkey, a connector key) or destroys it uses
  `withUser(handler, { fresh: true })`, which asks the person to confirm it’s them.
- **Sign-up is closed**: `SIGNUP_CODE` is empty on the live site (the owner will say if someone should
  get an account; then give it a new long code, redeploy, and empty it again after). The sign-in pages read it when
  the site is built. Don't reopen sign-up any other way.
- **Partners** (the owner and their partner, invited only by the owner): one invite links two accounts
  (`invites`: a 32-byte token kept only as a hash, 24 h, single use, carried after `#` in `/signup#invite=`;
  an account made from an invite can't invite, no one with a partner can, and it links at most 3 banks ever:
  `users.invited_at` marks it for good and `users.banks_linked` never goes down, claimed in one statement
  before each new bank (`claimBankSlot`); one partner each is enforced by unique indexes on `shares`). Each
  has their own Passbook, and each decides in Settings whether the other may see theirs (`shares`, one row per
  direction: only its owner flips `on`, and turning it on needs a fresh "confirm it's you"; only its viewer
  flips `notify`). A sign-in can look at the partner's Passbook (`sessions.viewing_owner_id`, re-checked against
  `shares.on` on every request in `getContext`): `ctx.userId` is the data owner, `ctx.actor` the person,
  `ctx.viewOnly`. **`withUser` refuses a look-only context unless the route opts in** (`{ view: true }` for GET
  reads, `"any"` only for `/api/view` and `/api/partner`, which act on `personOf(ctx)`);
  `tests/routes-view.test.ts` walks every route, so a new route is closed to it by default. Never mark a route
  that writes, or that shows security settings (passkeys, devices, connector, tap link, activity). The
  partner's phone gets the owner's notes named as theirs (`sharedNote`, recorded as `shared:<owner>:<ref>`);
  the owner hears when an invite is used (at night, with the morning's first note) and sees the partner's email
  and join date in Settings. Sign out everywhere and a new password cancel unused invites and switch the
  person's sharing off (one tap with "confirm it's you" turns it back on).
- **Vercel Authentication stays off for the live address** (the project's protection covers only
  previews and per-deployment URLs). Plaid's webhook, the Apple Card tap link and the Claude connector
  have to reach the app from outside, and with the wall on, bank updates (and so notifications) only
  arrived when the owner opened the app. The app's own sign-in, the closed sign-up and the checks above
  are what keep it private.
- With real data the site’s address is `APP_URL` and nothing else: never read it from a request header.
- On Supabase, `DATABASE_URL` uses the **session** pooler (port 5432). The transaction pooler (6543)
  hangs on the driver's pipelined queries, which takes the whole live site down. The session pooler
  allows 15 connections in all, and frozen server copies keep theirs, so each copy gets **one**
  (`max: 1` in `src/db/index.ts`); more ran it out ("max clients reached") after deploys. Tests against a
  direct Postgres can't show this; after a deploy check `/api/health` reports `"pool":"ok"`.
- If a change touches sign-in, sessions, the connectors or the headers in `next.config.ts`, run the
  security checks again and get an independent review before publishing.

## Checking your work

1. `npm run check` (types, lint, tests). `npm run build` before deploying. The tests also run
   against real Postgres, and must before a change to sign-in or to hand-written SQL goes live:
   `DEMO_MODE=0 DATABASE_URL=postgres://… npm test` (a throwaway local Postgres is fine).
2. `npm run dev`, then screenshot every changed screen with Playwright at iPhone size in light and dark,
   and look at them. Check for sideways scrolling.
3. Touch features (pull to refresh, sheets) can be driven in Playwright with a phone device and
   `Input.dispatchTouchEvent` over a CDP session.
   If a change to `globals.css` doesn't show up in `npm run dev` (it has served a stale stylesheet after
   edits and after `git stash`), stop it, delete `.next/dev` and start it again.
4. After changing `src/db/schema.ts`: `npm run db:generate`. The real database is updated with
   `npx tsx scripts/install-sql.ts --from <n>` (ask the owner first), never `npm run db:migrate`:
   on Supabase that would put the tables in `public`, where browsers can reach them.

## Publishing

- Work on the session's branch; commit and push there.
- Bump `APP_VERSION` in `src/lib/config.ts` and `version` in `package.json` with every change.
- Live sample-data site: **https://passbook-finance-zay-9e82.vercel.app** (Vercel project
  `passbook-finance`). Deploy with the Vercel tool `create_deployment`, `target: production`, gitSource
  github `emanuelbrown71203-ship-it/Finance-Builder` at the pushed branch, then confirm it is `READY`.
- This sandbox can't open vercel.app directly; use Vercel's `web_fetch_vercel_url` to check the live site.
- Anything that creates or changes a real database, or could cost money: explain it and ask first.

## Open items

- Real bank data needs Plaid keys and a database from the owner (see README, "Going live").
- The Plaid connection is tested against simulated responses only.
