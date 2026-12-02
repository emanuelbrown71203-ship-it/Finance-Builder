import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

// Partners are real accounts, so this file runs the app in real-accounts mode.
process.env.DEMO_MODE = "0";
process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
process.env.APP_URL = "https://passbook.test";
process.env.SIGNUP_CODE = "walnut-harbor-42";

import { POST as signupRoute } from "@/app/api/auth/signup/route";
import { GET as passkeysRoute } from "@/app/api/auth/passkeys/route";
import { POST as goalsPost } from "@/app/api/goals/route";
import { GET as meRoute } from "@/app/api/me/route";
import { GET as overviewRoute } from "@/app/api/overview/route";
import { GET as pushRoute } from "@/app/api/push/route";
import { PUT as viewRoute } from "@/app/api/view/route";
import { getDb, type DB } from "@/db";
import { invites, items, sessions, shares, users } from "@/db/schema";
import { changePassword, getContext, signOutEverywhere, signUp, type Ctx } from "@/server/auth";
import { assertCanLinkBank, canSee, cancelInvite, checkInvite, claimBankSlot, createInvite, partnerState, removePartner, setShareNotify, setShareOn, setViewing } from "@/server/partners";

const SITE = "https://passbook.test";
let db: DB;
let n = 0;

/** A signed-in person's context, as a request with their cookie would get it. */
async function ctxOf(cookie: string): Promise<Ctx> {
  const ctx = await getContext(new Request(SITE, { headers: { cookie: cookie.split(";")[0], "x-forwarded-for": `198.51.100.${++n}` } }));
  if (!ctx) throw new Error("not signed in");
  return ctx;
}

/** Cookies of the accounts made here, by session, so a test can read a sign-in again after changing it. */
const cookies = new Map<string, string>();

async function account(name: string, invite?: string) {
  const made = await signUp({ name, email: `${name.toLowerCase()}${Date.now()}${++n}@example.com`, password: "correct horse battery staple", invite });
  if (!made.ok) throw new Error(made.error);
  const ctx = await ctxOf(made.cookie);
  cookies.set(ctx.sessionId!, made.cookie);
  return ctx;
}

/** The same sign-in, read again (after its session row changed). */
const again = (ctx: Ctx) => ctxOf(cookies.get(ctx.sessionId!)!);

beforeAll(async () => {
  db = await getDb();
});

describe("invites", () => {
  it("makes the partner's account and links both ways: the inviter's Passbook shown, the partner's not yet", async () => {
    const owner = await account("Jordan");
    const { token, expiresAt } = await createInvite(owner);
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(new Date(expiresAt).getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    // Only a hash is kept.
    const [row] = await db.select().from(invites).where(eq(invites.ownerId, owner.userId));
    expect(row.tokenHash).not.toContain(token);
    expect(await checkInvite(token)).toEqual({ from: "Jordan" });

    const partner = await account("Riley", token);
    expect(await canSee(db, partner.userId, owner.userId)).toBe(true);
    expect(await canSee(db, owner.userId, partner.userId)).toBe(false);
    expect(await checkInvite(token)).toBeNull();
    expect(await partnerState(owner)).toMatchObject({ partner: { name: "Riley" }, sharing: true, theirs: false, canInvite: false });
    expect(await partnerState(partner)).toMatchObject({ partner: { name: "Jordan" }, sharing: false, theirs: true, canInvite: false, invited: true });
  });

  it("works once: used, cancelled, expired and made-up invites are all turned away the same way", async () => {
    const owner = await account("Casey");
    const { token } = await createInvite(owner);
    await account("Sam", token);
    await expect(account("Mallory", token)).rejects.toThrow("This invite can’t be used.");

    const other = await account("Drew");
    const second = await createInvite(other);
    const [live] = await db.select().from(invites).where(and(eq(invites.ownerId, other.userId)));
    await cancelInvite(other, live.id);
    await expect(account("Mallory", second.token)).rejects.toThrow("This invite can’t be used.");

    const third = await createInvite(other);
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.ownerId, other.userId));
    await expect(account("Mallory", third.token)).rejects.toThrow("This invite can’t be used.");
    await expect(account("Mallory", "not-a-real-invite-not-a-real-invite-12345")).rejects.toThrow("This invite can’t be used.");
    expect(await checkInvite("not-a-real-invite-not-a-real-invite-12345")).toBeNull();
    expect((await db.select().from(users).where(eq(users.name, "Mallory"))).length).toBe(0);
  });

  it("can't be used twice even at the same moment", async () => {
    const owner = await account("Avery");
    const { token } = await createInvite(owner);
    const tries = await Promise.allSettled([0, 1, 2].map((i) => signUp({ name: `Twin${i}`, email: `twin${i}${Date.now()}@example.com`, password: "correct horse battery staple", invite: token })));
    expect(tries.filter((t) => t.status === "fulfilled" && t.value.ok).length).toBe(1);
    expect((await db.select().from(shares).where(eq(shares.ownerId, owner.userId))).length).toBe(1);
  });

  it("only the owner invites: not an invited account, not anyone with a partner, and not more than three at once", async () => {
    const owner = await account("Morgan");
    const { token } = await createInvite(owner);
    const partner = await account("Quinn", token);
    await expect(createInvite(partner)).rejects.toThrow(/can’t invite/);
    await expect(createInvite(owner)).rejects.toThrow(/already have a partner/);

    const busy = await account("Parker");
    for (let i = 0; i < 3; i++) await createInvite(busy);
    await expect(createInvite(busy)).rejects.toThrow(/three/);
  });

  it("goes away with sign out everywhere (shares stay, so the real partner isn't cut off)", async () => {
    const owner = await account("Rowan");
    const { token } = await createInvite(owner);
    const partner = await account("Jamie", token);
    await createInvite(await account("Spare")); // someone else's, untouched
    const other = await account("Kai");
    const live = await createInvite(other);
    await signOutEverywhere(other);
    expect(await checkInvite(live.token)).toBeNull();
    expect(await canSee(db, partner.userId, owner.userId)).toBe(true);
  });
});

describe("the switches", () => {
  async function linked() {
    const owner = await account("Jordan");
    const { token } = await createInvite(owner);
    const partner = await account("Riley", token);
    return { owner, partner };
  }

  it("off at any time; on again only with a fresh “confirm it's you”", async () => {
    const { owner, partner } = await linked();
    await setShareOn(owner, false);
    expect(await canSee(db, partner.userId, owner.userId)).toBe(false);
    // Turning it on opens a way in: an old sign-in has to confirm first.
    await db.update(sessions).set({ authAt: new Date(Date.now() - 3_600_000) }).where(eq(sessions.id, owner.sessionId!));
    await expect(setShareOn(await again(owner), true)).rejects.toThrow(/Confirm/);
    await db.update(sessions).set({ authAt: new Date() }).where(eq(sessions.id, owner.sessionId!));
    await setShareOn(await again(owner), true);
    expect(await canSee(db, partner.userId, owner.userId)).toBe(true);
    // The partner lets the owner see hers.
    await setShareOn(partner, true);
    expect(await canSee(db, owner.userId, partner.userId)).toBe(true);
  });

  it("each side only changes its own: the owner's switch is the owner's, the notes choice is the viewer's", async () => {
    const { owner, partner } = await linked();
    // The partner turning "her" switch off only touches the share she owns, never the owner's.
    await setShareOn(partner, false);
    expect(await canSee(db, partner.userId, owner.userId)).toBe(true);
    await setShareNotify(partner, false);
    const [mine] = await db.select().from(shares).where(and(eq(shares.ownerId, owner.userId), eq(shares.viewerId, partner.userId)));
    expect(mine).toMatchObject({ on: true, notify: false });
  });

  it("looks at a partner's Passbook only while they allow it", async () => {
    const { owner, partner } = await linked();
    await setViewing(partner, owner.userId);
    await expect(setViewing(owner, partner.userId)).rejects.toThrow(/isn’t sharing/);
    await expect(setViewing(partner, "someone-else")).rejects.toThrow(/isn’t sharing/);
    await setViewing(partner, null);
  });

  it("remove ends it both ways", async () => {
    const { owner, partner } = await linked();
    await setShareOn(partner, true);
    await removePartner(partner);
    expect(await canSee(db, partner.userId, owner.userId)).toBe(false);
    expect(await canSee(db, owner.userId, partner.userId)).toBe(false);
    expect((await partnerState(owner)).partner).toBeNull();
    // The owner can invite again.
    await createInvite(owner);
  });
});

describe("the partner's own banks", () => {
  it("an invited account links at most three banks; the owner isn't limited", async () => {
    const owner = await account("Jordan");
    const { token } = await createInvite(owner);
    const partner = await account("Riley", token);
    for (let i = 0; i < 3; i++) await claimBankSlot(partner);
    await expect(assertCanLinkBank(partner)).rejects.toThrow(/three banks/);
    for (let i = 0; i < 4; i++) await claimBankSlot(owner);
    await assertCanLinkBank(owner);
  });
});

describe("signing up with an invite", () => {
  const req = (body: unknown) => new Request(`${SITE}/api/auth/signup`, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "x-forwarded-for": `203.0.113.${++n % 250}` }, body: JSON.stringify(body) });

  it("works with sign-up closed, and only with a good invite", async () => {
    const saved = process.env.SIGNUP_CODE;
    delete process.env.SIGNUP_CODE;
    try {
      const owner = await account("Jordan");
      const { token } = await createInvite(owner);
      const bad = await signupRoute(req({ name: "Mal", email: `mal${Date.now()}@example.com`, password: "correct horse battery staple", invite: "x".repeat(43) }));
      expect(bad.status).toBe(403);
      expect((await bad.json()).error).toBe("This invite can’t be used.");
      const none = await signupRoute(req({ name: "Mal", email: `mal${Date.now()}@example.com`, password: "correct horse battery staple" }));
      expect((await none.json()).error).toBe("New accounts are closed.");
      const good = await signupRoute(req({ name: "Riley", email: `riley${Date.now()}@example.com`, password: "correct horse battery staple", invite: token }));
      expect(good.status).toBe(200);
      expect(good.headers.get("set-cookie")).toMatch(/passbook_session=/);
    } finally {
      process.env.SIGNUP_CODE = saved;
    }
  });
});

describe("the look-only view", () => {
  const none = { params: Promise.resolve({}) };
  const call = (ctx: Ctx, path: string, method = "GET", body?: unknown) =>
    new Request(`${SITE}${path}`, { method, headers: { cookie: cookies.get(ctx.sessionId!)!.split(";")[0], origin: SITE, "content-type": "application/json", "x-forwarded-for": `198.51.100.${++n % 250}` }, body: body === undefined ? undefined : JSON.stringify(body) });

  async function viewing() {
    const owner = await account("Jordan");
    const { token } = await createInvite(owner);
    const partner = await account("Riley", token);
    expect((await viewRoute(call(partner, "/api/view", "PUT", { partner: true }), none)).status).toBe(200);
    return { owner, partner };
  }

  it("shows the partner's Passbook, read-only, to the person signed in", async () => {
    const { owner, partner } = await viewing();
    const ctx = await again(partner);
    expect(ctx).toMatchObject({ viewOnly: true, userId: owner.userId, actor: { id: partner.userId } });
    expect(ctx.user.email).toBe("");
    const overview = await overviewRoute(call(partner, "/api/overview"), none);
    expect(overview.status).toBe(200);
    expect((await overview.json()).firstName).toBe("Jordan");
    const me = await (await meRoute(call(partner, "/api/me"), none)).json();
    expect(me.user.email).toBe("");
    expect(me.viewing).toEqual({ name: "Jordan" });
  });

  it("changes nothing: writes and the owner's security screens are refused", async () => {
    const { partner } = await viewing();
    const write = await goalsPost(call(partner, "/api/goals", "POST", { name: "Sneaky", target: 100, saved: 0, monthlyContribution: 0, targetDate: null, accountId: null }), none);
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ viewOnly: true });
    expect((await passkeysRoute(call(partner, "/api/auth/passkeys"), none)).status).toBe(403);
    expect((await pushRoute(call(partner, "/api/push"), none)).status).toBe(403);
  });

  it("ends on the very next request when the owner turns their switch off", async () => {
    const { owner, partner } = await viewing();
    await setShareOn(owner, false);
    const ctx = await again(partner);
    expect(ctx.viewOnly).toBeUndefined();
    expect(ctx.userId).toBe(partner.userId);
    const [row] = await db.select({ viewing: sessions.viewingOwnerId }).from(sessions).where(eq(sessions.id, partner.sessionId!));
    expect(row.viewing).toBeNull();
    // And can't be switched back on from her side.
    expect((await viewRoute(call(partner, "/api/view", "PUT", { partner: true }), none)).status).toBe(403);
  });
});

describe("what the security review found", () => {
  async function linked() {
    const owner = await account("Jordan");
    const { token } = await createInvite(owner);
    const partner = await account("Riley", token);
    return { owner, partner };
  }

  it("counts every bank an invited account ever linked: removing one doesn't free its slot", async () => {
    const { partner } = await linked();
    for (let i = 0; i < 3; i++) {
      await claimBankSlot(partner);
      await db.insert(items).values({ id: `ever-${partner.userId}-${i}`, userId: partner.userId, institutionName: "Bank" });
    }
    await db.delete(items).where(eq(items.id, `ever-${partner.userId}-0`));
    await expect(assertCanLinkBank(partner)).rejects.toThrow(/three banks/);
    await expect(claimBankSlot(partner)).rejects.toThrow(/three banks/);
  });

  it("hands out at most three slots even when asked for at the same moment", async () => {
    const { partner } = await linked();
    const tries = await Promise.allSettled([0, 1, 2, 3, 4].map(() => claimBankSlot(partner)));
    expect(tries.filter((t) => t.status === "fulfilled").length).toBe(3);
  });

  it("stops sharing on sign out everywhere and on a new password (one tap with Face ID turns it back on)", async () => {
    const a = await linked();
    await signOutEverywhere(a.owner);
    expect(await canSee(db, a.partner.userId, a.owner.userId)).toBe(false);
    const b = await linked();
    await changePassword(b.owner, "correct horse battery staple", "a brand new horse battery staple");
    expect(await canSee(db, b.partner.userId, b.owner.userId)).toBe(false);
  });

  it("shows the inviter who joined: their email and when", async () => {
    const { owner, partner } = await linked();
    const mine = await partnerState(owner);
    expect(mine.partner?.email).toMatch(/^riley/);
    expect(mine.partner?.since).toBeTruthy();
    // The invited one sees a name, not the inviter's email.
    expect((await partnerState(partner)).partner?.email).toBeUndefined();
  });

  it("keeps an invited account invited even if the inviter's account is deleted", async () => {
    const { owner, partner } = await linked();
    await db.delete(users).where(eq(users.id, owner.userId));
    await expect(createInvite(await again(partner))).rejects.toThrow(/can’t invite/);
  });

  it("allows one partner each, enforced by the database", async () => {
    const { owner } = await linked();
    const other = await account("Mallory");
    await expect(db.insert(shares).values({ id: crypto.randomUUID(), ownerId: owner.userId, viewerId: other.userId, on: true })).rejects.toThrow();
  });
});
