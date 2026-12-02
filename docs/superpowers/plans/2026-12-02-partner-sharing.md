# Partner Sharing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One invite links the owner and their partner; each has their own Passbook and can switch to a look-only view of the other's when that person's switch is on; notes follow.

**Architecture:** Two tables (`invites`, `shares`, one row per direction) and `sessions.viewing_owner_id`. `getContext` turns a session viewing a partner whose share is on into a read-only context (`userId` = data owner, `actor` = the person, `viewOnly`). `withUser` refuses read-only contexts unless a route opts in with `{ view: true }`, which only read GET routes do; a test enumerates every route file to keep that list closed.

**Tech Stack:** Next.js 16, Drizzle/Postgres (PGlite in tests), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-02-partner-view-design.md`

## Global Constraints

- Every route through `withUser`; `ctx.userId` is the data owner; ids from requests never trusted alone; the share is re-checked on every request.
- Invite token: 32 random bytes (base64url), stored only as SHA-256, compared by hash, single use, 24 h, at most 3 live and 3 made a day per person; carried in the URL fragment (`/signup#invite=`), never a query or path.
- Only an account not made from an invite, with no partner, can invite. One partner per account.
- Accounts made from an invite: at most 3 bank logins.
- Turning a share **on** needs a fresh "confirm it's you"; off never does. Only a share's owner changes `on`; only its viewer changes `notify`.
- In a read-only context: no writes, no wins, no Plaid refresh, no owner email, no security settings (passkeys, connector, tap link, push devices, activity).
- Sign out everywhere and a new password cancel the person's live invites; shares stay.
- Touches sign-in/sign-up/sessions: re-run `sec2.js`/`sec-push.js` with new checks and get an independent security review before publishing. Real-Postgres tests must pass.
- Version 1.18.0. Sample mode keeps working (the partner section says it comes with your own account).

## Review Focus

1. A used, expired, cancelled or made-up invite, or one replayed concurrently: never makes a second account or share. → Task 2 tests.
2. The partner viewing the owner while the owner switches off: the very next request is her own Passbook, and notes stop. → Task 3/4 tests.
3. Any route not on the read list, given a look-only session, answers 403 — including account routes that would otherwise show the *owner's* passkeys/devices/connector. → Task 3 route-walk test.
4. The partner tries to invite, link a 4th bank, flip the owner's switch, or change `notify` on a share she owns. → Task 2 tests.
5. A note to the partner never collides with her own notes and respects the owner's "Show amounts". → Task 4 tests.

---

### Task 1: Tables
**Files:** `src/db/schema.ts`; generated `drizzle/0019_*`, `src/db/embedded-migrations.ts`.
- `invites` (id, owner_id fk cascade, token_hash unique, expires_at, used_at, used_by fk set null, cancelled_at, created_at; index owner), `shares` (id, owner_id, viewer_id fk cascade, on bool, notify bool default true, created_at, updated_at; unique owner+viewer; index viewer), `sessions.viewing_owner_id` (nullable fk users set null).
- [ ] `npm run db:generate`; `npm run check` green; commit.

### Task 2: Invites and shares (server)
**Files:** create `src/server/partners.ts`; modify `src/server/auth.ts` (signUp with invite, cancel invites in signOutEverywhere/changePassword), `src/server/plaid.ts` or link-token route (bank cap); test `tests/partners.test.ts` (live mode like `tests/auth.test.ts`).
**Produces:** `createInvite(ctx) → { token, expiresAt }`, `cancelInvite(ctx, id)`, `checkInvite(token) → { from: string } | null`, `signUp(input & { invite?: string })`, `partnerState(ctx) → PartnerState`, `setShareOn(ctx, on)`, `setShareNotify(ctx, on)`, `removePartner(ctx)`, `setViewing(ctx, ownerId | null)`, `canSee(db, viewerId, ownerId)`.
- [ ] Failing tests: invite → signup makes the account and both shares (inviter→invitee on, invitee→inviter off); token reuse/expiry/cancel/garbage refused with one message; two concurrent redemptions make one account; invitee can't invite; nobody with a partner can invite; 4th live invite refused; turning on without fresh refused, off always allowed; only owner flips `on`, only viewer flips `notify`; remove deletes both; sign out everywhere cancels live invites; invited account's 4th bank refused.
- [ ] Implement; tests pass; `npm run check`; commit.

### Task 3: Look-only context and the route list
**Files:** `src/server/auth.ts` (getContext), `src/server/http.ts` (withUser `view`), every read GET route (`overview, budget, transactions, recurring, accounts, net-worth, investments, debt, goals, goals/[id], recap, game, categories, names, rules, nickel, nickel/ask, me`), `src/app/api/me` (owner's first name, no email, `viewing`/`partner` info), `src/app/api/view/route.ts` (PUT switch), `src/app/api/partner/*` routes; test `tests/partners.test.ts` + `tests/routes-view.test.ts` (walks `src/app/api/**/route.ts`, asserts the exported handlers' view flag matches the list).
- [ ] Failing tests: viewing an owner whose share is on returns the owner's overview with `viewOnly`; switching off → next request is her own; a write route in view → 403 "View only"; account routes (passkeys, push, connector, tap-link, activity) → 403 in view; `/api/me` in view has no email; route walk.
- [ ] Implement; pass; check; commit.

### Task 4: Notes to the partner
**Files:** `src/server/notifications.ts`; test `tests/notifications.test.ts`.
- [ ] Failing tests: owner's note also reaches a viewer with share on + notify on (title "<Name>'s Passbook: …", owner's amounts setting), recorded as `shared:<owner>:<ref>` under the viewer, not when off; owner with no devices still notifies the viewer; "<Name> joined" note to the inviter when an invite is used.
- [ ] Implement; pass; check; commit.

### Task 5: Screens
**Files:** `src/components/partner.tsx` (Settings section, sign-up invite step, switch, banner), `src/components/auth-form.tsx` (`#invite`), settings page, You page, shell (banner), pull-to-refresh (no sync in view), `src/components/use-api.ts` (403 view-only toast), key write controls hidden in view.
- [ ] Screenshots at iPhone size light/dark: invite section, sign-up with invite, partner switch, look-only banner; no sideways scroll; commit.

### Task 6: Security pass
- [ ] Extend `sec2.js`/new `sec-partner.js` against a local real-accounts server: invite guessing/reuse, every write route in view mode → 403, account routes in view → 403, switch-off immediate, sign-up still closed without invite. All pass.
- [ ] Independent security review (fresh subagent): "can the partner's account do anything it shouldn't?" Fix findings with tests.

### Task 7: Docs, publish
- [ ] CLAUDE.md + README; version 1.18.0; real-Postgres tests; build; apply `drizzle/0019` to Supabase (tell the owner); push; deploy; READY + health.
