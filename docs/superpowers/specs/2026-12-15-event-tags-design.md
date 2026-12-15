# Event tags: what an event or holiday really cost

Approved by the owner on 2026-12-15 ("Yes, just a label, run with it").

## Intent

The owner wants to mark purchases as belonging to an event or holiday (DreamCon, Christmas) and later
look back at one total for each: "I spent this much on DreamCon." Today a purchase has a name, a
category and a note, so nothing adds up across categories: DreamCon's hotel (Travel), food (Dining)
and merch (Shopping) can't be totalled together.

## Goals

- Tag one purchase from its editor, or many at once from the event.
- An Events screen: each event with its total, how many purchases, and when.
- Inside an event: the total, the split by category, every purchase, and each year's total when the
  same event is used again ("Christmas" this year and next).
- A tagged purchase shows the event's name in the purchase list.
- Nickel answers "how much did I spend on DreamCon?".

## Non-goals

- **A tag never changes the budget** (the owner's decision). The purchase still counts in its category,
  in "Free to spend", in forecasts and in the no-spend week exactly as before.
- No spending limit per event. (Offered; the owner didn't ask for it.)
- No "remember this store for this event" rule: events are one-off.
- Not in the Claude connector's list of changes (that list is the owner's to extend).

## Anti-goals

- A tag that gets lost when a pending charge settles, or when an Apple Card tap is confirmed by its
  statement.
- A partner in look-only view able to change tags.
- An event total that quietly leaves out a tagged purchase because of its category.

## Approaches

1. **One event per purchase, kept on the purchase** (`transactions.event_id` → `events`). Chosen.
   The owner's question is "what was this for?", which has one answer. Totals are one sum, a purchase
   can't be counted in two events, and the tag rides along with the row through settling, Apple Card
   confirmation and import Undo like the note and the one-off name already do.
2. **Many tags per purchase** (a join table). More general ("Christmas" and "Gifts for Mom"), but two
   events would both count the same dollars, the editor needs a multi-pick, and the owner didn't ask
   for it. Can be grown into later without losing data.
3. **Reuse what exists** (a note like "#dreamcon", or a category of the owner's own called DreamCon).
   A note can't be totalled or listed. A category would pull the purchase out of Travel or Dining and
   change the budget, which is exactly what the owner said no to.

## The design

**What the owner sees**

- **Tag one:** in a purchase's editor, under Category, an "Event" picker: None, each event, and
  "+ New event…" (a name, made on the spot). Saved with the rest; the message says "Tagged DreamCon"
  with Undo.
- **Tag many:** on an event, "Add purchases" opens a sheet of recent purchases with a search box and
  tick boxes; one already in another event says which. "Add 6 purchases", with Undo.
- **Events** is a third tab on Spending (Budget, Transactions, Events), at `/events`. Each event is a
  card: name, total, "9 purchases · Jul 24 to 27". Newest activity first. Empty state says what it's
  for and offers "New event".
- **One event** opens in place (`/events?open=<id>`, like Bills) as its own screen with Back: the total
  as the headline figure, by-year totals when it spans more than one calendar year, a `Blocks` split
  by category, and every purchase (the usual list, so tapping one opens its editor, where Event can
  be set to None). Rename, and Remove with Undo.
- **In lists:** a tagged purchase shows a small tag with the event's name next to its name.

**Rules**

- An event's total is everything tagged to it added up: money out, less anything tagged that came
  back (a refund). Category doesn't matter, so a tagged transfer (paying a friend back for tickets)
  counts. Pending purchases count.
- Names: 1 to 40 letters, unique per person ignoring case. At most 60 events per person.
- Removing an event leaves its purchases untouched apart from the tag; Undo puts the event and every
  tag back (only on rows still the person's and still untagged).
- Every write checks the event and the purchases belong to `ctx.userId`. Reads are open to the
  partner's look-only view; writes are not, and the screens hide the buttons there.
- Tagging a purchase is a small win ("tag", 3 XP, 10 a day, once per purchase, taken back by Undo).
- The sample household has two made-up events with tagged purchases, so the screen isn't empty.

**How it's built (my calls)**

- `events` (id "e_…", user, name, created) and `transactions.event_id` (nullable, `on delete set
  null`). Migration 0022, additive.
- Server: `src/server/events.ts` (list with totals, one event, create, rename, remove and restore, tag
  many and restore), `updateTransaction` takes `eventId`. Purchases carry `eventId` and `eventName`.
- Routes under `/api/events`; only the two GETs are added to the look-only list.
- Apple Card import Undo restores a tap's tag if the event is still the person's.
- Nickel's snapshot gets the events; a question naming one is answered before the store lookup.

## Left to the builder

Layout details within the house style (Neon Arcade pieces in `src/components/ui.tsx`), and wording
of messages in the app's existing voice.
