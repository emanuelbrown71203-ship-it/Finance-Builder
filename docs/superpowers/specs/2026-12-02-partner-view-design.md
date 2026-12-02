# Partner sharing: one invite, two Passbooks, each look-only to the other with an on/off switch (design)

**Why.** The owner wants their partner in Passbook with a sign-in of her own (never the owner's password)
and her own banks; each of them able to **see** the other's Passbook, look only, **change nothing**; each
able to switch their own side **on or off quickly in Settings**; and phones getting the other's notes. The
owner invites only her (anyone else would be the owner's call later). She must not be able to compromise
the app in any way: her account is an ordinary, fully separate account plus a read-only window.

## Goals

- **Invite.** Settings → "Invite someone to see your Passbook": makes a one-time link (works once, expires
  after 24 hours) the owner texts. Making one needs a fresh "confirm it's you". The owner can cancel an
  invite that hasn't been used.
- **Their own account.** The link opens sign-up (name, email, password; Face ID after), even though
  `SIGNUP_CODE` is empty. The invite is used up the moment the account is made. They link their own banks
  like anyone (each bank uses one of the Plaid plan's 10 bank logins).
- **One partner, both ways.** The invite links the two accounts as partners (one partner per account). Each
  side has a switch in Settings: **"Let <Name> see my Passbook"**. Off hides it from them at once; on shows it
  again. The owner's side starts on (they invited her); hers starts off, and at the end of sign-up she's
  asked "Let <Owner> see your Passbook too?" (she can change it any time). Turning a switch **on** asks
  "confirm it's you" (Face ID or password) when the sign-in isn't fresh, because it opens a way into money
  data; turning it **off** never asks.
- **Look-only view.** Either partner, when the other's switch is on, can switch between **My Passbook** and
  **<Name>'s Passbook (look only)**. In the look-only view every screen shows the owner's numbers (Home, Spending, Bills, Wealth,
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
- **Only the owner invites, and only one partner.** An account made from an invite can't make invites, and
  no one can invite while they have a partner (so sign-up can't open up person by person; the owner decides
  who gets in, as before).
- **Her banks can't use up the owner's plan.** An account made from an invite can link at most 3 bank logins
  (the Plaid plan allows 10 in all, and removing one doesn't free its slot). *(Executor's call; the owner can
  raise it.)*
- **The partner's own Passbook is the same app as the owner's**, no-spend week included (the owner's
  choice); paychecks from hours stays off unless they set it up.

## Non-goals

- Shared editing, roles beyond "look only", or more than look-only access to someone else's Passbook.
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
- `shares`: one row per direction, made in pairs when the invite is used: id, `owner_id` (whose Passbook),
  `viewer_id` (who may look), both fk users with cascade; `on` (the owner's switch; the inviter's row starts
  true, the invitee's false until she says yes); `notify` (the viewer's choice to get the owner's notes,
  default true); `created_at`, `updated_at`; unique (owner, viewer). Only a row's **owner** can change `on`;
  only its **viewer** can change `notify`. A share that's off counts as gone everywhere (views, notes).
- Ending the partnership ("Remove <Name>" in Settings, by either partner) deletes both rows; Undo isn't
  offered for that (the switch is the quick way; removing is for good, and re-adding takes a new invite).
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

- `getContext` reads `viewing_owner_id`. When it's set **and** a share (owner → this user) exists and is on, the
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

### Settings (both partners)

- **Partner** section: with no partner, the owner sees "Invite your partner" (and any live invite: "Invite
  made 2 h ago · Cancel"); an invited account never sees an invite button. With a partner: "<Name>", the
  switch **"Let <Name> see my Passbook"** (on/off, Undo in the toast), **"<Name>'s notes on this phone"** (the
  share's `notify`), and **Remove <Name>** at the bottom.
- The sample household shows the section with "This comes with your own account".

### Security, in one place

- Her account is an ordinary account: every query is limited to `ctx.userId`, so nothing of the owner's is
  reachable except through the look-only window, and the window is read-only by construction: a look-only
  context reaches only GET handlers on an explicit list, and a test walks every route file and fails if any
  route other than that list accepts a look-only context, so a route added later is closed by default.
- She can't: make invites, link more than 3 banks, change the owner's switch, see the owner's security
  settings or email, act through Nickel's instructions or the Claude connector in the owner's Passbook, or
  earn XP or write anything there. Her own Claude link and tap link reach only her own data (as for anyone).
- Rate limits: invite checks and sign-up with an invite share the sign-up limits; making invites (3 a day) and
  switching (60 an hour) have their own.
- Re-run `sec2.js` and `sec-push.js` with new checks (invite reuse/expiry/guessing, look-only refusals on
  every write and every account route, switch-off taking effect on the next request, notes stopping), then an
  independent review aimed at "can the partner's account do anything it shouldn't?" before publishing.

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
