import { and, count, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, type DB } from "@/db";
import { invites, sessions, shares, users } from "@/db/schema";
import type { Ctx } from "./auth";
import { randomToken, sha256 } from "./crypto";
import { HttpError } from "./errors";
import { assertFresh } from "./http";
import { limitKey } from "./rate-limit";

/*
 * Partners: one invite links two accounts. Each has their own Passbook, and each decides whether the other
 * may look at theirs (look only). Only an account that wasn't itself made from an invite, and has no partner,
 * can invite; an account made from an invite links at most three banks (the bank-data plan is the owner's).
 * Only a share's owner changes whether it's on; only its viewer changes whether they get the notes.
 */

const INVITE_MS = 24 * 3_600_000;
const MAX_LIVE = 3;
const INVITED_BANK_LIMIT = 3;
export const BAD_INVITE = "This invite can’t be used.";

/** The person signed in (in a look-only view, `ctx.userId` is whose Passbook is shown; this is who's looking). */
export const personOf = (ctx: Ctx): string => ctx.actor?.id ?? ctx.userId;

/** Made from an invite: kept on the account itself, so it holds even after the inviter's account is gone. */
async function wasInvited(db: DB, userId: string): Promise<boolean> {
  const [row] = await db.select({ invitedAt: users.invitedAt }).from(users).where(eq(users.id, userId)).limit(1);
  return !!row?.invitedAt;
}

async function partnerIdOf(db: DB, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ ownerId: shares.ownerId, viewerId: shares.viewerId })
    .from(shares)
    .where(or(eq(shares.ownerId, userId), eq(shares.viewerId, userId)))
    .limit(1);
  return row ? (row.ownerId === userId ? row.viewerId : row.ownerId) : null;
}

const live = (now: Date) => and(isNull(invites.usedAt), isNull(invites.cancelledAt), gt(invites.expiresAt, now));

/** A one-time invite for a partner. The token goes in the link and nowhere else; only its hash is kept. */
export async function createInvite(ctx: Ctx): Promise<{ token: string; expiresAt: string }> {
  if (ctx.demo) throw new HttpError(400, "This comes with your own account.");
  const me = personOf(ctx);
  if (await wasInvited(ctx.db, me)) throw new HttpError(403, "Accounts made from an invite can’t invite anyone.");
  if (await partnerIdOf(ctx.db, me)) throw new HttpError(400, "You already have a partner in Passbook.");
  const now = new Date();
  const [{ waiting }] = await ctx.db.select({ waiting: count() }).from(invites).where(and(eq(invites.ownerId, me), live(now)));
  if (Number(waiting) >= MAX_LIVE) throw new HttpError(400, "You can have three invites waiting at a time. Cancel one first.");
  await limitKey("invite-make", me, 5, 86_400_000);
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + INVITE_MS);
  await ctx.db.insert(invites).values({ id: crypto.randomUUID(), ownerId: me, tokenHash: sha256(token), expiresAt });
  return { token, expiresAt: expiresAt.toISOString() };
}

export async function cancelInvite(ctx: Ctx, id: string): Promise<void> {
  await ctx.db
    .update(invites)
    .set({ cancelledAt: new Date() })
    .where(and(eq(invites.id, id), eq(invites.ownerId, personOf(ctx)), isNull(invites.usedAt), isNull(invites.cancelledAt)));
}

/** Whether an invite can still be used, and whose it is (first name only). Says nothing else. */
export async function checkInvite(token: string): Promise<{ from: string } | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const db = await getDb();
  const [row] = await db
    .select({ name: users.name, ownerId: invites.ownerId })
    .from(invites)
    .innerJoin(users, eq(users.id, invites.ownerId))
    .where(and(eq(invites.tokenHash, sha256(token)), live(new Date())))
    .limit(1);
  if (!row || (await partnerIdOf(db, row.ownerId))) return null;
  return { from: row.name.split(" ")[0] };
}

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

/**
 * Uses an invite for a new account, inside the sign-up's transaction: claims it in one statement (so two at
 * once can't both use it), and links the two as partners: the inviter's Passbook shown to the new account,
 * the new account's not shown until they say so. Throws BAD_INVITE for anything wrong.
 */
export async function redeemInvite(tx: Tx, token: string, newUserId: string): Promise<void> {
  const now = new Date();
  const [claimed] = await tx
    .update(invites)
    .set({ usedAt: now, usedBy: newUserId })
    .where(and(eq(invites.tokenHash, sha256(token)), live(now)))
    .returning({ ownerId: invites.ownerId });
  if (!claimed) throw new HttpError(400, BAD_INVITE);
  const [taken] = await tx.select({ id: shares.id }).from(shares).where(or(eq(shares.ownerId, claimed.ownerId), eq(shares.viewerId, claimed.ownerId))).limit(1);
  if (taken) throw new HttpError(400, BAD_INVITE);
  try {
    // One partner each is also enforced by the database (one share out of, and one into, any account).
    await tx.insert(shares).values([
      { id: crypto.randomUUID(), ownerId: claimed.ownerId, viewerId: newUserId, on: true },
      { id: crypto.randomUUID(), ownerId: newUserId, viewerId: claimed.ownerId, on: false },
    ]);
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    if ((e?.code ?? e?.cause?.code) === "23505") throw new HttpError(400, BAD_INVITE);
    throw error;
  }
  await tx.update(users).set({ invitedBy: claimed.ownerId, invitedAt: now }).where(eq(users.id, newUserId));
  // The inviter's other invites can't be used now: one partner each.
  await tx.update(invites).set({ cancelledAt: now }).where(and(eq(invites.ownerId, claimed.ownerId), live(now)));
}

/** Whether `viewerId` may look at `ownerId`'s Passbook right now. */
export async function canSee(db: DB, viewerId: string, ownerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: shares.id })
    .from(shares)
    .where(and(eq(shares.ownerId, ownerId), eq(shares.viewerId, viewerId), eq(shares.on, true)))
    .limit(1);
  return !!row;
}

export type PartnerState = {
  /** The partner; to the one who invited them, also their email and when they joined (so a stranger stands out). */
  partner: { name: string; email?: string; since?: string } | null;
  /** I let my partner see my Passbook. */
  sharing: boolean;
  /** My partner lets me see theirs. */
  theirs: boolean;
  /** I get my partner's notes (when they share). */
  notify: boolean;
  canInvite: boolean;
  invited: boolean;
  invites: { id: string; createdAt: string; expiresAt: string }[];
};

export async function partnerState(ctx: Ctx): Promise<PartnerState> {
  const me = personOf(ctx);
  const [partnerId, invited] = await Promise.all([partnerIdOf(ctx.db, me), wasInvited(ctx.db, me)]);
  const pending = partnerId || invited ? [] : await ctx.db.select({ id: invites.id, createdAt: invites.createdAt, expiresAt: invites.expiresAt }).from(invites).where(and(eq(invites.ownerId, me), live(new Date())));
  if (!partnerId) return { partner: null, sharing: false, theirs: false, notify: false, canInvite: !invited && !ctx.demo, invited, invites: pending.map((i) => ({ id: i.id, createdAt: i.createdAt.toISOString(), expiresAt: i.expiresAt.toISOString() })) };
  const [[other], rows] = await Promise.all([
    ctx.db.select({ name: users.name, email: users.email, invitedAt: users.invitedAt }).from(users).where(eq(users.id, partnerId)).limit(1),
    ctx.db.select().from(shares).where(or(and(eq(shares.ownerId, me), eq(shares.viewerId, partnerId)), and(eq(shares.ownerId, partnerId), eq(shares.viewerId, me)))),
  ]);
  const mine = rows.find((r) => r.ownerId === me);
  const theirs = rows.find((r) => r.ownerId === partnerId);
  const name = (other?.name ?? "Your partner").split(" ")[0];
  const shown = invited ? { name } : { name, email: other?.email, since: (other?.invitedAt ?? mine?.createdAt)?.toISOString() };
  return { partner: shown, sharing: !!mine?.on, theirs: !!theirs?.on, notify: !!theirs?.notify, canInvite: false, invited, invites: [] };
}

/** My switch: whether my partner may look at my Passbook. Turning it on needs a fresh "confirm it's you". */
export async function setShareOn(ctx: Ctx, on: boolean): Promise<{ previous: boolean }> {
  const me = personOf(ctx);
  const [row] = await ctx.db.select({ on: shares.on }).from(shares).where(eq(shares.ownerId, me)).limit(1);
  if (!row) throw new HttpError(404, "There’s no partner to share with yet.");
  if (on) assertFresh(ctx);
  await ctx.db.update(shares).set({ on, updatedAt: new Date() }).where(eq(shares.ownerId, me));
  return { previous: row.on };
}

/** Whether my partner's notes come to my phones (when they share). */
export async function setShareNotify(ctx: Ctx, notify: boolean): Promise<void> {
  await ctx.db.update(shares).set({ notify, updatedAt: new Date() }).where(eq(shares.viewerId, personOf(ctx)));
}

/** Ends the partnership both ways. Re-adding takes a new invite. */
export async function removePartner(ctx: Ctx): Promise<void> {
  const me = personOf(ctx);
  const partnerId = await partnerIdOf(ctx.db, me);
  if (!partnerId) return;
  await ctx.db.transaction(async (tx) => {
    await tx.delete(shares).where(or(eq(shares.ownerId, me), eq(shares.viewerId, me)));
    await tx.update(sessions).set({ viewingOwnerId: null }).where(or(and(eq(sessions.userId, me), eq(sessions.viewingOwnerId, partnerId)), and(eq(sessions.userId, partnerId), eq(sessions.viewingOwnerId, me))));
  });
}

/** Which Passbook this sign-in shows: a partner's (look only, while they share), or null for the person's own. */
export async function setViewing(ctx: Ctx, ownerId: string | null): Promise<void> {
  if (!ctx.sessionId) throw new HttpError(400, "This comes with your own account.");
  const me = personOf(ctx);
  if (ownerId !== null && (ownerId === me || !(await canSee(ctx.db, me, ownerId)))) throw new HttpError(403, "Your partner isn’t sharing their Passbook with you right now.");
  await ctx.db.update(sessions).set({ viewingOwnerId: ownerId }).where(and(eq(sessions.id, ctx.sessionId), eq(sessions.userId, me)));
}

/** The partner whose Passbook this person may look at right now, if any. */
export async function viewablePartner(ctx: Ctx): Promise<string | null> {
  const me = personOf(ctx);
  const partnerId = await partnerIdOf(ctx.db, me);
  return partnerId && (await canSee(ctx.db, me, partnerId)) ? partnerId : null;
}

const BANK_LIMIT_TEXT = "Accounts made from an invite can link up to three banks.";

/**
 * Before starting to link a new bank: an account made from an invite links at most three, ever (removing one
 * doesn't free its slot on the bank-data plan, which is the owner's), and asks for a link at most 10 times a day.
 */
export async function assertCanLinkBank(ctx: Ctx): Promise<void> {
  const me = personOf(ctx);
  const [row] = await ctx.db.select({ invitedAt: users.invitedAt, banksLinked: users.banksLinked }).from(users).where(eq(users.id, me)).limit(1);
  if (!row?.invitedAt) return;
  if (row.banksLinked >= INVITED_BANK_LIMIT) throw new HttpError(400, BANK_LIMIT_TEXT);
  await limitKey("link-bank", me, 10, 86_400_000);
}

/** Counts a new bank before it's linked, in one statement, so several at once can't slip past the limit. */
export async function claimBankSlot(ctx: Ctx): Promise<void> {
  const me = personOf(ctx);
  const [row] = await ctx.db
    .update(users)
    .set({ banksLinked: sql`${users.banksLinked} + 1` })
    .where(and(eq(users.id, me), or(isNull(users.invitedAt), lt(users.banksLinked, INVITED_BANK_LIMIT))))
    .returning({ banksLinked: users.banksLinked });
  if (!row) throw new HttpError(400, BANK_LIMIT_TEXT);
}
