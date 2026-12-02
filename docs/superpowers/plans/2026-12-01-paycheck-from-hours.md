# Paychecks from Hours Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner types each work week's hours (and optionally an hourly rate); Passbook learns take-home from past paychecks and plans each coming paycheck on the estimate.

**Architecture:** A pure module learns `take-home = keep × gross − fixed` from past paychecks with hours and estimates coming ones. The server loads setup, rates and hours with the recurring bundle and lays estimates under the owner's own set amounts in `paychecksFor` and `buildMonthPlan`. The Paychecks sheet gets a setup flow, a weekly hours list and per-paycheck sources.

**Tech Stack:** Next.js 16 (app router, cacheComponents), Drizzle/Postgres (PGlite in tests and sample mode), Vitest, Playwright for screenshots.

**Spec:** `docs/superpowers/specs/2026-12-01-paycheck-from-hours-design.md`

## Global Constraints

- Money is whole cents; dates are `YYYY-MM-DD` text in the person's time zone.
- Every route through `withUser`, limited to `ctx.userId`; writes need `assertSameOrigin` (done by `withUser` for non-GET).
- Hours 0–100 a week, up to two decimals, stored in hundredths. Rate $1–$500 an hour (100–50_000 cents).
- A week must start on the setup's first day (0 = Sunday, 1 = Monday) and be ≤ 26 weeks back, ≤ 2 weeks ahead.
- The series must be one of the person's own income series (key starts `in:`).
- Overtime: hours over 40 in a week count 1.5×.
- An owner's own set amount (`income_adjustments`) always beats the hours estimate; a paycheck that came in always beats both.
- Two-number fit only with ≥ 3 data points, gross spread ≥ 10%, fixed ≥ 0, keep > 0 (and 0.4 ≤ keep ≤ 1 with a rate); otherwise keep = Σdeposited ÷ Σgross, fixed = 0. At most the last six data points.
- The earliest rate covers every week before it.
- "Usually within $X" = leave-one-out mean absolute error, rounded to whole dollars, shown with ≥ 2 points.
- Never `console.error(error)`; log `describeError`. Sample-data mode must work. House style (sheet, Undo, 44px targets, 16px inputs, light/dark).
- Version 1.17.0 in `src/lib/config.ts`, `package.json`, `package-lock.json` (lines 3 and 9).

## Review Focus

1. A deposit that lands a day or two early or late (a holiday) still maps to the right two weeks (snap to the nearest week end). → Task 1 test `payWeeks snaps an early deposit`.
2. A week over 40 hours (overtime) and a 0-hour week: overtime is 1.5×, and an estimate is never negative. → Task 1 tests.
3. A rate added after a setup without one: every paycheck switches to dollars together, the earliest rate covering earlier weeks. → Task 1 test `earliest rate covers earlier weeks`.
4. A paycheck in with no hours behind one of its weeks is not a data point; a coming paycheck with no hours at all uses usual hours. → Task 1 and Task 3 tests.
5. The owner's own "Change" amount still wins over the estimate, and "Back to my hours" returns to it. → Task 3 test.

---

### Task 1: The estimate (pure)

**Files:**
- Create: `src/lib/finance/paycheck-hours.ts`
- Test: `tests/paycheck-hours.test.ts`

**Interfaces:**
- Produces:
  - `type WeekStartDay = 0 | 1`
  - `type PaySetup = { seriesKey: string; weekStartDay: WeekStartDay; gapDays: number }`
  - `type WorkWeek = { weekStart: ISODate; hours: number }`
  - `type PayRate = { fromWeek: ISODate; cents: number }`
  - `type PayModel = { unit: "dollars" | "hours"; keep: number; fixed: number; points: number; within: number | null }`
  - `type HoursEstimate = { date: ISODate; amount: number; weeks: { weekStart: ISODate; hours: number; usual: boolean }[]; within: number | null; points: number }`
  - `paidHours(hours: number): number`
  - `weekStartOf(date: ISODate, day: WeekStartDay): ISODate`
  - `payWeeks(payday: ISODate, setup: PaySetup): [ISODate, ISODate]` (the two week starts, earlier first)
  - `periodEndChoices(payday: ISODate, day: WeekStartDay): [ISODate, ISODate]` (the week end before payday, and one week earlier)
  - `rateFor(weekStart: ISODate, rates: PayRate[]): number | null`
  - `usualHours(weeks: WorkWeek[]): number | null` (median of the six latest weeks)
  - `learnPay(args: { setup: PaySetup; paychecks: { date: ISODate; amount: number }[]; weeks: WorkWeek[]; rates: PayRate[] }): PayModel | null`
  - `estimatePaycheck(args: { date: ISODate; setup: PaySetup; model: PayModel; weeks: WorkWeek[]; rates: PayRate[] }): HoursEstimate | null`
  - `parseHours(text: string): number | null` (accepts "34", "34.5", "34,5"; null outside 0–100 or > 2 decimals)

- [ ] **Step 1: Write the failing tests**: `paidHours(38) === 38`, `paidHours(44) === 46`; `weekStartOf("2026-11-25", 0) === "2026-11-22"`, `(…, 1) === "2026-11-23"`; `periodEndChoices("2026-11-25", 0)` → `["2026-11-21", "2026-11-14"]`; with setup `{weekStartDay: 0, gapDays: 4}`, `payWeeks("2026-11-25")` → `["2026-11-08", "2026-11-15"]` and `payWeeks("2026-11-24")` (a day early) gives the same; `rateFor` uses the latest on/before, and the earliest for weeks before it; `usualHours` median of the six latest; `learnPay` proportional with 1–2 points (keep = Σnet/Σgross, fixed 0), two-number with three spread points (`net = 0.8·gross − 5000` reproduced within a cent), falls back when fixed < 0; `within` is leave-one-out and null with one point; dollars when any rate exists; a paycheck missing one week's hours is not a point; `estimatePaycheck` uses usual hours for missing weeks (`usual: true`), applies overtime, never below 0; `parseHours("34,5") === 34.5`, `parseHours("101") === null`.
- [ ] **Step 2: Run them to see them fail**: `npx vitest run tests/paycheck-hours.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement** in `src/lib/finance/paycheck-hours.ts` with the dates helpers in `src/lib/dates.ts`. Least squares on (gross, net): `a = Σ(g−ḡ)(n−n̄)/Σ(g−ḡ)²`, `b = n̄ − a·ḡ`; keep = a, fixed = −b. Snap: target = payday − gapDays; the period end is the date within ±3 days of target whose weekday is the week's last day.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit** `feat: learn paychecks from hours (pure)`.

### Task 2: Tables

**Files:**
- Modify: `src/db/schema.ts` (after `incomeAdjustments`)
- Generated: `drizzle/0018_*.sql`, `drizzle/meta/*`, `src/db/embedded-migrations.ts`

**Interfaces:**
- Produces: `paySetup` (`user_id` pk/fk cascade, `series_key` text, `week_start_day` integer, `gap_days` integer, `created_at`, `updated_at`), `payRates` (`id`, `user_id` fk cascade, `from_week` text, `cents` bigint; unique user+from_week), `workHours` (`id`, `user_id` fk cascade, `week_start` text, `hundredths` integer; unique user+week_start).

- [ ] **Step 1:** Add the three tables in the file's style (comments in plain words).
- [ ] **Step 2:** `npm run db:generate` → a new `drizzle/0018_*.sql` with three `CREATE TABLE`s; `src/db/embedded-migrations.ts` updated.
- [ ] **Step 3:** `npm run check` passes.
- [ ] **Step 4: Commit** `feat: tables for pay setup, rates and weekly hours`.

### Task 3: Estimates in the month

**Files:**
- Modify: `src/server/queries.ts` (`RecurringBundle`, `loadRecurring`, `paychecksFor`, `budgetFor`, `getBudget` payload), `src/lib/types.ts` (`Paycheck`, `BudgetPayload`, new `HoursPayload`)
- Test: `tests/hours.test.ts`

**Interfaces:**
- Consumes: Task 1 functions; Task 2 tables.
- Produces:
  - `RecurringBundle.hours: { setup: PaySetup; rates: PayRate[]; weeks: WorkWeek[]; model: PayModel | null; estimates: Map<string, HoursEstimate> } | null` (estimates keyed `seriesKey|date` for coming paychecks of the series, from the series' `upcomingBetween` over the next 120 days).
  - `buildMonthPlan` receives `incomeAdjust` = estimates' amounts overlaid by the owner's own set amounts.
  - `Paycheck` gains `source: "in" | "set" | "hours" | "usual"`, `estimate: HoursEstimate | null` (the hours estimate, present even when a set amount wins).
  - `HoursPayload = { setup: { seriesKey: string; seriesName: string; weekStartDay: WeekStartDay; gapDays: number } | null; rate: PayRate | null; usual: number | null; model: { points: number; within: number | null } | null; weeks: { weekStart: ISODate; hours: number | null; payday: ISODate | null }[]; earlier: { weekStart: ISODate; hours: number | null; payday: ISODate }[]; candidate: { seriesKey: string; seriesName: string; paychecks: { date: ISODate; amount: number }[] } | null }` on `BudgetPayload.hours`.
    - `weeks`: the weeks feeding coming paychecks in the next ~5 weeks plus the last finished week; `earlier`: both weeks of the last six paychecks in; `candidate` (setup only): the regular paycheck series (the active income series with the most history, interest/dividends excluded) and its last three paychecks in.

- [ ] **Step 1: Write the failing tests** (live-mode PGlite, like `tests/savings-server.test.ts`): with a biweekly paycheck history and setup + hours inserted directly, `getBudget(ctx).paychecks` shows the coming one with `source: "hours"` and the estimate's amount, and the plan's `incomeExpected` uses it; a set amount (`setPaycheck`) wins (`source: "set"`) and clearing it returns to `"hours"`; no setup → `source: "usual"`, `hours.setup === null`, `hours.candidate` names the series; a coming paycheck with no hours uses usual hours.
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.** Load the three tables in `loadRecurring`'s `Promise.all`; build the model from the series' `history` (positive amounts) after series are known. Keep `bundle.incomeAdjust` as the owner's own amounts; overlay in `budgetFor` and `paychecksFor`.
- [ ] **Step 4: Run them to see them pass; `npm run check`.**
- [ ] **Step 5: Commit** `feat: coming paychecks planned from hours`.

### Task 4: Saving hours, setup and rate

**Files:**
- Modify: `src/server/mutations.ts`, `src/lib/game/progress.ts` (`hours` win: xp 10, perDay 2, label "Put in a week's hours")
- Create: `src/app/api/hours/route.ts` (PUT a week, POST setup/restore, DELETE start over), `src/app/api/hours/rate/route.ts` (PUT)
- Test: `tests/hours.test.ts`

**Interfaces:**
- Produces:
  - `setWeekHours(ctx, weekStart: ISODate, hours: number | null): Promise<{ previous: number | null }>` (win `hours` with ref = weekStart when set)
  - `setupHours(ctx, input: { seriesKey: string; weekStartDay: WeekStartDay; gapDays: number; rates: PayRate[]; weeks: WorkWeek[] }): Promise<void>` (replaces any setup, rates and hours; used for undo of start over too)
  - `clearHours(ctx): Promise<{ seriesKey; weekStartDay; gapDays; rates; weeks } | null>` (returns what it removed, for Undo)
  - `setPayRate(ctx, cents: number | null, fromWeek: ISODate): Promise<{ previous: number | null }>`
  - Routes accept zod bodies; hours as numbers with ≤ 2 decimals.

- [ ] **Step 1: Failing tests:** validation (101 h, 3 decimals, a Wednesday week start, 30 weeks back, a series not the person's, rate $0.50) → 400; a week saved shows up in the next estimate; win counted once per week; `clearHours` then `setupHours(snapshot)` restores; changing the week start day with hours saved is refused unless starting over; another user's rows are never touched.
- [ ] **Step 2: Run to fail. Step 3: Implement. Step 4: Run to pass; `npm run check`.**
- [ ] **Step 5: Commit** `feat: save weekly hours, pay setup and rate`.

### Task 5: The Paychecks sheet

**Files:**
- Modify: `src/app/(app)/budget/page.tsx` (`PaychecksDialog`, `PaycheckRow`; new `HoursSetup`, `HoursList`, `RateRow`; `?hours=1` opens the sheet)

**Interfaces:**
- Consumes: `BudgetPayload.hours`, `Paycheck.source/estimate`, the routes in Task 4, `payWeeks`/`periodEndChoices`/`parseHours` from Task 1.

- [ ] **Step 1:** Setup (four steps in the sheet; at least one paycheck's weeks to finish), the hours list (saves on blur/return with Undo toast), "Earlier weeks" fold, rate row with Change, rows showing "From your hours: 34 h + 37 h (usual)", "About $X · usually within $Y" or "Rough until a few more paychecks come in", "Back to my hours", "Start over" with Undo.
- [ ] **Step 2:** `npm run dev`; Playwright screenshots at iPhone size, light and dark, of: setup steps, hours list, paycheck rows; no sideways scroll.
- [ ] **Step 3: Commit** `feat: hours in the Paychecks sheet`.

### Task 6: Weekly review and Nickel

**Files:**
- Modify: `src/server/queries.ts` (`weekAhead` adds `hours: { lastWeek: ISODate; done: boolean } | null`), `src/lib/types.ts`, `src/app/(app)/recap/page.tsx` (check-in item), `src/lib/nickel/answers.ts` (+ `Snapshot.nextPaycheck?: { date: ISODate; amount: number; hours: number[] | null }`), `src/server/nickel.ts`
- Test: `tests/answers.test.ts`, `tests/hours.test.ts`

- [ ] **Step 1: Failing tests:** "how much will my next paycheck be" → "About $1,012 on Dec 9, from your hours (34 and 37)." and the usual without hours; "when's payday" unchanged; recap `ahead.hours.done` false until last week has hours.
- [ ] **Step 2–4:** Implement; check-in item "Put in last week's hours" → `/budget?hours=1` (replaces the lighter-paycheck item when set up); run tests; `npm run check`.
- [ ] **Step 5: Commit** `feat: hours in the weekly review, Nickel knows the next paycheck`.

### Task 7: Sample household, docs, publish

**Files:**
- Modify: `src/db/seed.ts` (setup for the payroll series, a rate, hours for its paychecks in the last ~10 weeks), `CLAUDE.md`, `README.md`, version files.

- [ ] **Step 1:** Seed; confirm `npm run check` (existing sample tests unchanged) and the Paychecks sheet in sample mode.
- [ ] **Step 2:** Docs: a CLAUDE.md "Paychecks from hours" bullet; README feature line. Version 1.17.0.
- [ ] **Step 3:** Real-Postgres tests (`DEMO_MODE=0 DATABASE_URL=postgres://passbook_app:…/passbook_t3`, migrated with the new SQL); `npm run build`.
- [ ] **Step 4:** Independent review of the branch; fix findings.
- [ ] **Step 5:** Apply `drizzle/0018_*.sql` to Supabase (schema `passbook`, via `scripts/install-sql.ts --from 18` output with begin/commit stripped), push, deploy, confirm READY and `/api/health` `pool:"ok"`, tell the owner about the database change.
