# Event Tags Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A purchase can be tagged with one event ("DreamCon", "Christmas"), and each event shows what it cost.

**Architecture:** One nullable column on the purchase (`transactions.event_id`) pointing at a small `events` table. Totals are worked out on read. The tag is only a label: nothing in `src/lib/finance` reads it.

**Tech Stack:** Next.js 16 app routes behind `withUser`, Drizzle (Postgres, PGlite in tests), zod, vitest, React client components with the shared pieces in `src/components/ui.tsx`.

**Spec:** `docs/superpowers/specs/2026-12-15-event-tags-design.md`

## Global Constraints

- A tag never changes a budget, "Free to spend", a forecast or the no-spend week. No file under `src/lib/finance/` may read `eventId`.
- Every write goes through `withUser` (not look-only) and checks both the event and the purchases belong to `ctx.userId`. Only `GET /api/events` and `GET /api/events/[id]` are open to a partner's look-only view.
- Names: trimmed, 1 to 40 characters, unique per person ignoring case. At most 60 events per person.
- Event ids are `e_` + 12 random hex characters.
- Win kind `tag`: 3 XP, 10 a day, ref `tx:<transaction id>`, taken back by Undo.
- An event's total is the sum of its purchases' amounts with the sign flipped (money out counts up, a tagged refund counts down), any category, pending included.
- Never `console.error(error)`; dates in hand-written SQL go through `sql.param`.
- Version 1.20.0 (`src/lib/config.ts`, `package.json`, `package-lock.json` twice). Migration 0022, additive.
- Wording in the owner's plain voice; no "are you sure?", Undo instead.

## Review Focus

1. A purchase id or event id belonging to someone else is sent to a write: nothing changes and the reply doesn't reveal it exists.
2. Undo of "Remove event" after one of its purchases was tagged to a different event in between: that purchase keeps its newer tag.
3. A tagged pending charge settles (same row updated by sync): the tag is still there.
4. An event holding only a refund, or nothing at all: total reads $0 or a negative "came back" figure without a crash, and dates read as "No purchases yet".
5. A name that differs only by case or outer spaces from an existing event is refused on create and on rename (renaming an event to its own name in another case is allowed).

---

### Task 1: The table, the column and the server's event functions

**Files:**
- Modify: `src/db/schema.ts`, `src/lib/types.ts`, `src/lib/game/progress.ts`, `src/server/queries.ts`, `src/server/mutations.ts`
- Create: `src/server/events.ts`, `drizzle/0022_*.sql` (generated)
- Test: `tests/events.test.ts`

**Interfaces (produced):**

```ts
// src/lib/types.ts
export interface EventView { id: string; name: string; total: number; count: number; first: string | null; last: string | null }
export interface EventDetail extends EventView {
  byCategory: { category: string; total: number; count: number }[];   // largest first
  byYear: { year: string; total: number; count: number }[];           // newest first; shown when more than one
  transactions: TxView[];                                              // newest first
}
// TxView gains: eventId: string | null; eventName: string | null

// src/server/events.ts
export const MAX_EVENTS = 60;
export function loadEvents(ctx: Ctx): Promise<EventView[]>;            // latest purchase first, then newest made
export function loadEvent(ctx: Ctx, id: string): Promise<EventDetail>; // throws notFound()
export function createEvent(ctx: Ctx, name: string): Promise<{ id: string; name: string }>;
export function renameEvent(ctx: Ctx, id: string, name: string): Promise<{ previous: string }>;
export type EventUndo = { id: string; name: string; createdAt: string; transactionIds: string[] };
export function removeEvent(ctx: Ctx, id: string): Promise<EventUndo>;
export function restoreEvent(ctx: Ctx, undo: EventUndo): Promise<void>;
export type TagUndo = { id: string; eventId: string | null }[];        // what each purchase had before
export function tagTransactions(ctx: Ctx, eventId: string, ids: string[]): Promise<{ tagged: number; undo: TagUndo }>;
export function restoreTags(ctx: Ctx, undo: TagUndo): Promise<void>;
export function ownEvent(ctx: Ctx, id: string): Promise<{ id: string; name: string } | null>;

// src/server/mutations.ts: updateTransaction's patch gains
//   eventId?: string | null
// and its undo gains eventId (what it was before) when the tag changed.
```

- [ ] **Step 1: tests first** in `tests/events.test.ts` (seed the sample household as `tests/savings-server.test.ts` does, plus a second user with one account and one purchase):
  - `createEvent` trims, refuses "" and 41 characters, refuses "dreamcon" when "DreamCon" exists, refuses the 61st.
  - `updateTransaction(ctx, id, { eventId })` tags; `getTransactions` returns `eventId` and `eventName`; the win "tag" is recorded once; `{ eventId: null }` untags; the undo payload puts the earlier tag back and takes the win back.
  - `updateTransaction` with another person's event id throws and changes nothing.
  - `tagTransactions` tags only the caller's purchases (another person's id in the list is ignored), returns the earlier tags, and `restoreTags` puts them back.
  - `loadEvent` totals: three purchases of −$10, −$20 and a +$5 refund give `total: 2500`, `count: 3`, `byCategory` largest first, `byYear` with two years when dates span two.
  - `loadEvent` on an empty event: `total: 0`, `first: null`.
  - `removeEvent` untags and returns the ids; `restoreEvent` brings both back, but a purchase tagged elsewhere in between keeps the newer tag.
  - `renameEvent` to its own name in another case works; to another event's name is refused.
  - Budget unchanged: `getBudget` (or the overview's `plan.leftToSpend`) is identical before and after tagging a purchase.
  - A pending row updated to settled (direct update of `pending`) keeps `eventId`.
- [ ] **Step 2:** run `npx vitest run tests/events.test.ts`; expect failures on the missing module.
- [ ] **Step 3:** schema (`events`, `transactions.eventId` with `onDelete: "set null"` and an index on `event_id`), `npm run db:generate`; `WINS.tag`; `txColumns`/`txView` with a left join to `events`; `src/server/events.ts`; the `eventId` patch in `updateTransaction`.
- [ ] **Step 4:** tests pass; `npm run check`.
- [ ] **Step 5:** commit.

### Task 2: Routes

**Files:**
- Create: `src/app/api/events/route.ts` (GET list, POST create), `src/app/api/events/[id]/route.ts` (GET one, PATCH rename, DELETE remove), `src/app/api/events/[id]/tag/route.ts` (POST `{ ids: string[] }`, at most 200), `src/app/api/events/restore/route.ts` (POST `{ event?: EventUndo, tags?: TagUndo }`)
- Modify: `src/app/api/transactions/[id]/route.ts` (`eventId` in the body and in `undo`), `tests/routes-view.test.ts`

- [ ] **Step 1:** add "events GET" and "events/[id] GET" to the look-only list in `tests/routes-view.test.ts`; run it and watch it fail on the missing routes (or pass only once they exist with `{ view: true }`).
- [ ] **Step 2:** write the routes on the pattern of `src/app/api/categories/route.ts`. GETs `{ view: true }`; every write plain `withUser`.
- [ ] **Step 3:** `npx vitest run tests/routes-view.test.ts tests/events.test.ts`; `npm run check`.
- [ ] **Step 4:** commit.

### Task 3: Tagging from a purchase

**Files:**
- Modify: `src/components/transactions.tsx` (`TxRow` tag, `TxForm` Event picker)

- [ ] **Step 1:** `TxForm` loads `/api/events` when it opens; an "Event" `Select` under Category: "None", each event, "+ New event…" (shows a name field and makes the event on Save before the PATCH). The body carries `eventId` only when it changed.
- [ ] **Step 2:** the toast reads "Tagged <name>" / "Tag removed" when the tag is the only change, with the usual Undo.
- [ ] **Step 3:** `TxRow` shows the event's name as a small tag after the name (truncated, never pushing the amount off the row). Hidden pieces in look-only stay as they are (the editor already can't save there).
- [ ] **Step 4:** `npm run check`; commit.

### Task 4: The Events screen

**Files:**
- Create: `src/app/(app)/events/page.tsx`, `src/components/events.tsx`
- Modify: `src/components/nav.tsx` (third Spending tab), any place that lists Spending's addresses for the active tab

- [ ] **Step 1:** list: `PageHeader title="Spending"`, `SectionTabs`, cards (name, total in `figure`, "9 purchases · Jul 24 to 27"), "New event" button, an empty state that says what events are for.
- [ ] **Step 2:** one event at `/events?open=<id>`: Back, the name as title, a `hero-card` with the total, "By year" when more than one, a `Blocks` split by category with each category's amount, then `TxList` of its purchases. "Add purchases" opens a `Sheet` with a search box and tick boxes over `/api/transactions?q=`; one already in another event says which; "Add N purchases" posts to `/api/events/<id>/tag` with Undo. A "⋯" row: Rename (a `Sheet` with a `Field`), Remove (with Undo through `/api/events/restore`).
- [ ] **Step 3:** look-only view hides New event, Add purchases, Rename and Remove.
- [ ] **Step 4:** `npm run check`; commit.

### Task 5: Nickel, the sample household, Apple Card Undo

**Files:**
- Modify: `src/lib/nickel/answers.ts`, `src/server/nickel.ts`, `src/db/seed.ts`, `src/server/card-import.ts`, `src/app/api/import/apple-card/undo/route.ts`
- Test: `tests/events.test.ts`, the existing Nickel answers test file, the Apple Card import test file

- [ ] **Step 1: tests.** Nickel: with `events: [{ name: "DreamCon", total: 89686, count: 2, first, last }]`, "how much did I spend on DreamCon?" answers with $896.86 and "2 purchases"; "what did Christmas cost?" with no such event falls through to the usual answers; an event with nothing tagged says so. Seed: the sample household has two events and their totals match the tagged rows. Apple Card: a tagged tap dropped by a statement comes back with its tag on Undo; a tag whose event is gone (or another person's) comes back untagged.
- [ ] **Step 2:** implement. `Snapshot.events?: { name: string; total: number; count: number; first: string | null; last: string | null }[]`; the events check sits before the store lookup in the spending block and also answers "what did X cost". Seed: "Seattle trip" (Alaska Airlines, Hotel Zephyr) and "Lake weekend" (Delta Air Lines, Airbnb), tagged on existing rows so no other number moves.
- [ ] **Step 3:** tests pass; `npm run check`; commit.

### Task 6: Checks, notes, publish

- [ ] `npm run check`; the suite against local Postgres (`DEMO_MODE=0 DATABASE_URL=… npx vitest run`); `npm run build`.
- [ ] iPhone screenshots, light and dark, no sideways scroll: Transactions with a tagged row, the editor with the Event picker, Events list, one event, Add purchases, the empty state.
- [ ] An independent review of the whole change against the spec and the Review Focus list; fix what it finds.
- [ ] CLAUDE.md ("Things that must keep working") and README notes; version 1.20.0.
- [ ] Tell the owner, apply migration 0022 to Supabase with `scripts/install-sql.ts --from 22`, push, deploy, confirm READY, `/api/health` `pool:"ok"` and the new build, no runtime errors.
