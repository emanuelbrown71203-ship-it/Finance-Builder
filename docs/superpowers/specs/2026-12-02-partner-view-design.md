# Partner view: a one-time invite, their own Passbook, and a look-only view of yours (design)

**Why.** The owner wants their partner in Passbook: with a sign-in of their own (never the owner's
password), able to **see** the owner's money but **change nothing**, with their **own banks** too, and their
phone getting **the same notifications** as the owner. Sign-up stays closed to everyone else (the owner's
standing rule), so the way in is an invite only the owner can make.

## Goals

- **Invite.** Settings → "Invite someone to see your Passbook": makes a one-time link (works once, expires
  after 24 hours) the owner texts. Making one needs a fresh "confirm it's you". The owner can cancel an
  invite that hasn't been used.
- **Their own account.** The link opens sign-up (name, email, password; Face ID after), even though
  `SIGNUP_CODE` is empty. The invite is used up the moment the account is made. They link their own banks
  like anyone (each bank uses one of the Plaid plan's 10 bank logins).
- **Look-only view.** A signed-in partner can switch between **My Passbook** and **<Owner>'s Passbook
  (look only)**. In the look-only view every screen shows the owner's numbers (Home, Spending, Bills, Wealth,
  the weekly review, Nickel's answers), and **nothing can be changed**: the server refuses every change, and
  the screens say "View only" instead of offering edits where it's simple to (see "Left to the builder").
- **Same notes as the owner.** The owner's notes (paycheck arrived, bill due tomorrow, budget close…) also
  go to the partner's phones, following the owner's notification settings and "Show amounts", titled so
  it's clear whose ("Sam's Passbook: Paycheck arrived"). The partner's own Passbook sends its own notes by
  their own settings, as for anyone. The partner can turn the owner's notes off for themselves.
- **The owner stays in control.** Settings lists who can see their Passbook, with **Remove**: access ends at
  once (a look-only view open on their phone falls back to their own Passbook on its next request, and the
  owner's notes stop). The owner's phone gets a note when an invite is used ("<Name> joined and can see your
  Passbook"). It's one-way: the owner doesn't see the partner's money.
- **Only the owner invites.** An account made from an invite can't make invites (so sign-up can't open up
  person by person, and the owner decides who gets in, as before). *(Builder-check call.)*
- **The partner's own Passbook is the same app as the owner's**, no-spend week included (the owner's
  choice); paychecks from hours stays off unless they set it up.

## Non-goals

- Shared editing, roles beyond "look only", or more than look-only access to someone else's Passbook.
- Sharing back (the partner letting the owner see theirs): an existing account accepting an invite is a new
  way into someone's data and needs its own design. Not now.
- Ending the partner's own account from the owner's side: Remove ends the view; their own account and banks
  stay theirs (they can delete it in Settings). If the owner wants it gone, they say so.
- Seeing the owner's security settings: Face ID devices, the Claude link, the Apple Card tap link, the
  owner's notification devices, the activity list's Undo, or the owner's email. (The look-only view shows the
  owner's first name.)
- Opening sign-up any other way; reusable invites.

## Anti-goals

- Any way for the partner to change the owner's money data, settings, banks or keys, or to act as the owner
  through Nickel's instructions or the Claude connector.
- An invite that can be guessed, reused, or used after it's cancelled or expired.
- The partner's own data leaking into the owner's Passbook, or the owner's into the partner's own.

## Approaches considered

1. **Share the owner's account** (the partner's Face ID on the owner's account): no build, but full access
   and no Passbook of their own. Rejected: the owner asked for look only and the partner's own banks.
2. **A separate account with a look-only view of the owner's (picked).** The partner is a normal user;
   a share row lets their sessions view the owner's data read-only.
3. **A shared "household" holding both people's data.** Every table would change ownership from a person to
   a household: a rebuild of the data model. Rejected: far bigger, and the owner wants the partner's money
   separate with a one-way view.

## How it works

### Data (new tables; applied to the real database with the owner's standing OK, told each time)

- `invites`: id, `owner_id` (fk users, cascade), `token_hash` (SHA-256 of a 32-byte random token; the
  token itself is only ever in the link), `expires_at` (24 h), `used_at`, `used_by` (fk users, set null),
  `cancelled_at`, `created_at`. At most three live per owner. An account appearing as some invite's
  `used_by` can't make invites.
- `shares`: id, `owner_id`, `viewer_id` (both fk users, cascade), `notify` (boolean, default true: the
  viewer gets the owner's notes), `removed_at` (Remove sets it; Undo clears it, only by the share's own id,
  only within 10 minutes, only by its owner; a share with `removed_at` counts as gone everywhere),
  `created_at`; unique (owner, viewer).
- `sessions.viewing_owner_id` (nullable, fk users, set null): which Passbook this sign-in is looking at.
  Null is the person's own.

### Signing up with an invite

- The invite link is `/signup#invite=<token>`: the token is in the part of the address browsers never send,
  so it never reaches a server log. The sign-up page reads it and checks it with `POST /api/invites/check`
  (body `{ token }`; says only "valid, from <first name>" or "not valid"; rate limited per address) and shows
  "<Name> invited you" with the form; without a valid invite, sign-up stays "New accounts are closed".
- `POST /api/auth/signup` accepts `invite` as well as `code`: a valid, unused, unexpired invite allows the
  account, and in one transaction the invite is marked used and a share (owner → new user) is made. The same
  rate limits as today apply (`signup`, and the global `signup-attempt` limit counts invite attempts too).
- The token is compared by hash only; a wrong, used, expired or cancelled one gets the same "This invite
  can't be used" answer.

### Whose data a request sees

- `getContext` reads `viewing_owner_id`. When it's set **and** a share (owner → this user) still exists, the
  context is the owner's data, read-only: `ctx.userId` = the owner, `ctx.actor` = the signed-in person,
  `ctx.viewOnly` = true, `ctx.user.name` = the owner's first name. If the share is gone, the column is cleared
  and the context is their own.
- **Routes opt in to look-only.** `withUser(handler, { view: true })` marks a route that may run in a
  look-only context; every other route, given a look-only context, answers 403 "View only. Switch back to
  your own Passbook to do that." Only GET handlers of read routes are marked (overview, budget, transactions,
  bills/recurring, accounts, net worth, investments, debt, goals, recap, game read, categories read, nickel
  ask/tips, me). Never marked: auth routes, passkeys, password, connector, tap link, push devices, activity,
  import, plaid, sync, hours writes, anything that changes something.
- The read routes include every GET a screen in the owner's Passbook uses (also `/api/goals/[id]`,
  `/api/names`, `/api/rules`), found by listing every route file; the plan lists them one by one.
- `/api/me` in a look-only context gives the owner's first name and categories, never the owner's email.
- `withUser`'s write ceiling and the categories scope use `ctx.userId` as now; in a look-only context the
  write ceiling never applies (no writes reach a handler).
- Nickel in a look-only view answers questions; "Tell me what to do" and any instruction answer "I can only
  look here."
- Wins (XP), check-ins and "first visit" style writes never happen in a look-only context.

### Switching

- `PUT /api/view` with `{ owner: <id> | null }` (a session-level change, allowed in either context): sets
  `viewing_owner_id` after checking the share exists. The You tab shows a "Passbooks" switch when the person
  can see someone else's: **My Passbook** / **<Name>'s Passbook (look only)**. In look-only view a slim
  banner under each title says "Looking at <Name>'s Passbook · Switch back", and the bottom tab bar's You
  tab shows a small eye.
- A brand-new partner lands in **their own** Passbook (so Face ID setup, notifications and linking their
  banks work as for anyone), with a card on Home: "See <Name>'s Passbook (look only)". *(Builder-check call.)*

### Notes to the partner's phone

- After the owner's notes are worked out (`afterSync`, the morning run), each note is also delivered to the
  devices of every viewer with a share whose `notify` is on, with the title prefixed by the owner's first
  name ("Sam's Passbook: …") and the owner's "Show amounts" setting applied. "Each note goes out once" keeps
  working per recipient: the partner's copy is recorded under the partner with its own key
  ("shared:<owner>:<ref>"), so it never collides with the partner's own notes (their own weekly review, say).
  The owner's notes are worked out even when the owner has no devices, as long as a viewer wants them. Quiet hours follow the
  owner's time zone as now. The partner's own devices are theirs; their sessions, idle rules and removal work
  as today.
- The partner's Settings → Notifications shows "<Name>'s Passbook notes: on/off" (the share's `notify`).
- A note opens the screen in the owner's look-only view.

### The owner's Settings

- "People who can see your Passbook": each viewer's first name and since when, with **Remove** (fresh
  "confirm it's you" not needed to remove; Undo puts the share back within the toast's few seconds), and
  the invite button with any live invite ("Invite made 2 h ago · Cancel").

### Sign out everywhere and a new password

- Both cancel the person's live invites (as they switch off the Claude link and the tap link today: whatever
  someone holding the password set up goes too). Shares stay, so the real partner isn't cut off; anyone who
  joined by invite is listed in Settings, and the owner was sent a note when they joined, so an unknown
  name can be removed. *(Builder-check call.)*
- A viewer's own sign out everywhere ends their sessions as usual (and with them any look-only view).

## Rules carried over

- Every route through `withUser`; `ctx.userId` is always the data owner and every query stays limited to it;
  ids from the request are never trusted alone (the share is re-checked on every request).
- Invite tokens: 32 random bytes, stored only as a hash, compared in constant time, single use, 24 h.
- Sign-in, sessions and sign-up are touched: re-run the security checks (`sec2.js`, `sec-push.js`, plus new
  checks for invites and look-only refusals) and get an independent review before publishing.
- Sample-data mode: the sample household shows the invite section with "This comes with your own account"
  (like Face ID), and nothing else changes there.
- Tests on PGlite and real Postgres; screenshots at iPhone size in light and dark; version bump; CLAUDE.md and
  README updated.

## Left to the builder

Which write controls to hide in look-only view (at least: Budget's edits, Bills' sheets, Savings goals,
hours, Settings sections other than appearance), the exact banner and switch layout, invite link copy
("Copy link" and the phone's share sheet), and test design. Server refusal is the guarantee; hiding controls
is polish.
