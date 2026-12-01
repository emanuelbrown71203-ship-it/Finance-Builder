# Paychecks from hours (design)

**Why.** The owner is paid by the hour, every two weeks, and the hours change week to week, so every
paycheck is a different size. Today the month is planned on "the usual" paycheck, and a lighter one has to
be set by hand as a dollar amount (or "1/2/3 days short"). The owner wants to type in only their hours
(and, if it helps, their hourly rate) and have Passbook work out what will actually land in the bank, with
taxes and benefits already taken out, "based off of previous weeks", so the month re-plans itself.

## What Passbook can and can't see

The bank only shows the take-home deposit. Passbook never sees hours, the gross pay, taxes or benefits.
So "what comes out" has to be **learned**: pair the hours behind past paychecks with what those paychecks
actually deposited. That needs hours for a few past paychecks once (from pay stubs or the work app); after
that, every paycheck that lands with hours behind it teaches it more.

## Goals

- **Week by week** (the owner's pick): at the end of each work week, the owner puts in that week's hours.
  Passbook knows which paycheck those hours land on and updates that paycheck's expected amount at once.
  A week not entered yet counts as a usual week, so the estimate firms up halfway through the pay period.
- **The only inputs are hours and (optionally) the hourly rate.** Never a dollar amount for a paycheck,
  never taxes, never benefits.
- The coming paycheck's estimate **is** what the month is planned on: Came in (still coming), Free to
  spend, Month ahead, savings to-dos (a share of each paycheck), Nickel's purchase answers, and the "Can
  you?" checks all use it, the same way a lighter paycheck set by hand does today.
- Plain about how sure it is: "About $1,012", "Usually within $25 of what lands", based on how far off the
  past paychecks would have been.

## Non-goals

- Tax tables, withholding forms, filing, or any tax advice.
- Reading pay stubs (photo or file) or connecting to a time clock or the employer.
- More than one job: hours are for one paycheck (the regular paycheck series).
- Tips, commission, bonuses (they're simply part of what's learned or not).
- Changing a paycheck that's already in: the real deposit always wins.
- The Claude connector and Nickel's instructions don't log hours (that would need the owner's OK first).

## Anti-goals

- Making the owner type dollar amounts every paycheck.
- An estimate that looks exact when it's rough.
- Breaking the existing "Change" / "1/2/3 days short" lighter-paycheck setting: it still works and still
  wins over the hours estimate for that one paycheck.
- A setup that asks for anything beyond: which day the work week starts, which two weeks a paycheck
  pays for, the hourly rate (optional), and hours for a few past paychecks.

## Approaches considered

1. **On the paycheck**: each coming paycheck has two boxes, one per week it pays for. No setup, but the
   owner must know which weeks each check covers, and nothing updates mid-period unless they think of it.
2. **Week by week (picked by the owner)**: put in each week's hours as it ends; one setup question maps
   weeks to paychecks. Matches how the owner described it ("how many hours I worked that week") and gives
   a better estimate halfway through the pay period.
3. **Tax tables from the hourly rate** (gross from hours × rate, then federal/state/FICA tables and a
   guess at benefits): needs no past hours, but needs the state, filing status and benefit costs, and is
   off whenever any of those is. Dropped: it asks for far more than hours, and learning from real deposits
   is both simpler and closer.

## How it works

### Setup (once), from the Paychecks sheet

"Work out paychecks from my hours" on the Paychecks sheet (Budget → "Came in" → Paychecks) opens a short
setup, one step per screen in a sheet:

1. **Your work week starts on** Sunday (default) or Monday.
2. **Which weeks does a paycheck pay for?** Shows the latest paycheck that came in ("Your paycheck on
   Wed, Nov 25 paid for the two weeks ending…") with the Saturday (or Sunday, for Monday weeks) before it
   (default) and the one a week earlier to pick from. Stored as the gap in days between the end of a pay
   period and its payday; every later paycheck pays for the two weeks ending that many days before it.
3. **Your hourly rate** (optional, can be skipped): dollars and cents. With it, overtime and raises are
   handled (below).
4. **Hours for your last paychecks**: the last three paychecks that came in, each as its two weeks with
   dates ("Nov 8–14", "Nov 15–21") and a box per week. At least one paycheck's weeks are needed to finish;
   two or more is better, and the sheet says so.

After setup, the series' coming paychecks show "From your hours" and the estimate.

### Each week

- The Paychecks sheet gets a **Your hours** list at the top: the weeks that feed paychecks still to come
  (and the last finished week if it's empty), each with a box and its dates. Typing hours saves on its own
  (no Save button), with Undo in the toast. Hours go in whole or with up to two decimals (34.5).
- Weeks behind a paycheck already in can still be filled or corrected from "Earlier weeks" (a fold), since
  they're what the estimate learns from.
- The weekly review's check-in swaps "Missed any work? Set a lighter paycheck" for **"Put in last week's
  hours"** once hours are set up (done when last week has hours), opening the Paychecks sheet with the
  hours list (`/budget?hours=1`).
- Logging a week's hours is a small win (XP), once per week.

### The estimate (pure, worked out on read)

- **Paid hours for a week** = hours up to 40, plus 1.5 × any hours over 40 (time-and-a-half past 40 in a
  week; my call, the common rule for hourly work).
- **Gross for a paycheck** = sum over its two weeks of rate × paid hours, using the rate in effect that
  week. Without a rate, "gross" is just the paid hours (so what's learned is take-home per paid hour).
- **Learning**: the data points are the last six paychecks of the series that came in and have hours for
  both their weeks: (gross, deposited amount). Fit **take-home = keep × gross − fixed** (a share kept after
  taxes, less fixed deductions like benefits) by least squares.
  - The two-number fit needs **three or more** data points whose gross differ by at least 10%, and must
    come out with fixed ≥ 0 and keep > 0; with a rate, keep must also be between 40% and 100% of gross.
    Otherwise (one or two data points, too-similar paychecks, or a fit outside those bounds) use the simple
    share: fixed = 0, keep = total deposited ÷ total gross. (Without a rate, keep is take-home per paid
    hour, so only the fixed ≥ 0 / keep > 0 checks apply.) *(Builder-check call.)*
- **One unit at a time.** The earliest rate the person enters also covers every week before it, so all
  paychecks are worked out in dollars once any rate exists (and in paid hours while none does); the fit
  never mixes the two. A later rate change applies from its week on. *(Builder-check call.)*
- **A coming paycheck's estimate** = keep × its gross − fixed, rounded to the cent. Weeks without hours
  count as **usual hours**: the middle (median) of the last six weeks entered.
- **How sure**: "usually within $X" = how far off each past paycheck would have been **if it had been
  predicted from the others** (leave one out: refit without it, predict it, average the gaps), rounded to
  the dollar. Shown with two or more data points; with one, the row says "Rough until a few more paychecks
  come in." A fit through every point can't claim "within $0". *(Builder-check call.)*
- If the series has no data points yet (setup not finished), there's no estimate and nothing changes.

### Where the estimate is used

- In `paychecksFor` (and so the Paychecks sheet) and `buildMonthPlan`: for a coming paycheck of the hours
  series, the amount is: the owner's own set amount if there is one (as today), else the hours estimate,
  else the usual. Received paychecks are untouched.
- Each coming paycheck row shows where its number comes from: "From your hours: 34 h + 37 h (usual)",
  "About $1,012 · usually within $25". "Change" still sets an amount by hand; when one is set, "Back to my
  hours" replaces "Back to usual".
- Everything downstream (Home's month, Budget, Month ahead, savings to-dos, Nickel, notifications that use
  paychecks) follows automatically because they read the plan.
- Nickel answers "how much will my next paycheck be?" / "next paycheck" with the estimate and the hours
  behind it, or the usual when hours aren't set up.

### Rate changes

The rate can be changed later from the Paychecks sheet ("Hourly rate: $X · Change"). A change applies from
the work week it's entered in (or a week picked), and earlier weeks keep the old rate, so past data points
stay right. Without a rate, a raise shows up gradually as new paychecks teach the take-home per hour.

## Data (new tables, applied to the real database with the owner's standing OK, told each time)

The owner gave a standing yes to database changes ("Yes, now and later"), on the condition that they're
told each time. Order: apply the new tables to the real database first, then deploy the code that reads
them (Home and Budget read them on every load), then tell the owner.

- `pay_setup`: one row per person: the paycheck series it's for (`series_key`), the work week's first day
  (0 = Sunday, 1 = Monday), the gap in days from a pay period's end to its payday, created/updated times.
- `pay_rates`: per person, the hourly rate in cents and the week (`from_week`, the week's first day) it
  starts. The latest one on or before a week applies.
- `work_hours`: per person and week (`week_start`, `YYYY-MM-DD`, the week's first day): hours in
  hundredths (34.5 h = 3450). Unique per person and week.

Removing hours (clearing a box) deletes that week's row. Nothing else stored: the estimate, the fit and the
usual hours are worked out on read, like everything else in Passbook.

## Rules carried over

- Every route through `withUser`, limited to `ctx.userId`; writes same-origin. Inputs validated: hours 0
  to 100 a week; rate $1 to $500 an hour; a week must start on the person's week start day and be no more
  than 26 weeks back or 2 weeks ahead; the series must be one of the person's own income series.
- Money in whole cents; dates as `YYYY-MM-DD` in the person's time zone.
- Sample-data mode: the sample household is set up with hours and a rate for its past paychecks so the
  whole feature works there (its paychecks may need to vary a little with its hours so the learning has
  something to learn; keep the existing sample numbers' tests passing).
- The house style: the setup and the hours list live in the existing Paychecks sheet (slides up), Undo
  instead of "are you sure", 44px tap targets, 16px inputs, light and dark.
- `npm run check`, real-Postgres tests, screenshots at iPhone size in both modes, version bump, CLAUDE.md
  and README updated.

## Settled by the builder check

- Which paycheck the hours are for: the regular paycheck series (the one the month plan projects from).
- A deposit that lands a day or two early or late still maps to the pay period by the nearest week end.
- "1/2/3 days short" stays on a coming paycheck as a by-hand amount, worked out from that paycheck's
  current estimate (or the usual without hours).
- The work week's first day can't be changed once hours are saved (it would move every week); starting
  over clears the setup and hours, with Undo.

## Left to the builder

Component layout inside the sheet, exact wording beyond what's quoted here, the XP amount for the win
(small, like `note` or `rename`), how the setup's steps animate, where the pure estimate lives
(`src/lib/finance/` like the rest), and test design.
