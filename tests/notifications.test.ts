import { createDecipheriv, createECDH, createHmac } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb, type DB } from "@/db";
import { accounts, goals as goalsTable, incomeStreams, invites, notificationsSent, pushRemoved, pushSubscriptions, recurringOverrides, sessions, shares, transactions, userSettings, users } from "@/db/schema";
import { seedDemo } from "@/db/seed";
import { DEMO_USER_ID, SESSION_COOKIE } from "@/lib/config";
import { billPaidNote, billsDueNote, budgetNote, lowBalanceNote, moneyInNote, noSpendStartNote, reviewNote, whenDue } from "@/lib/notifications";
import type { Ctx } from "@/server/auth";
import { endSession, signOutEverywhere } from "@/server/auth";
import { sha256 } from "@/server/crypto";
import { createGoal, markSavingDone, setBudget, setRecurringOverride } from "@/server/mutations";
import { addDevice, afterSync, getNotifySettings, listDevices, morningNotes, removedDevices, removeDevice, sendTest, setNotifySettings, tellInviter } from "@/server/notifications";
import { getRecurring, notifyFacts } from "@/server/queries";

/* ---------- what each note says ---------- */

describe("notification wording", () => {
  it("says when a followed bill is paid, with only the person's part of a shared one", () => {
    const n = billPaidNote({ txId: "t1", seriesKey: "out:the foundry", name: "Rent", amount: -75000, date: "2026-11-01", accountName: "Quicksilver", share: 0.5 });
    expect(n).toMatchObject({ ref: "paid:t1", title: "Rent is paid", body: "$750.00, your half from Quicksilver, Nov 1.", url: "/bills?open=out%3Athe%20foundry" });
    expect(billPaidNote({ txId: "t2", seriesKey: "out:geico", name: "Geico", amount: -13250, date: "2026-11-23", accountName: "", share: null }).body).toBe("$132.50, Nov 23.");
  });

  it("warns only when checking is short for bills it pays in the next few days", () => {
    const due = [{ key: "out:geico", name: "Geico", date: "2026-11-23", amount: -13250 }];
    expect(lowBalanceNote({ today: "2026-11-20", cash: 20000, cashName: "Checking", due })).toBeNull();
    expect(lowBalanceNote({ today: "2026-11-20", cash: 5000, cashName: "Checking", due: [] })).toBeNull();
    const one = lowBalanceNote({ today: "2026-11-20", cash: 5000, cashName: "Everyday Checking", due })!;
    expect(one).toMatchObject({ ref: "low:out:geico|2026-11-23", url: "/bills?open=out%3Ageico" });
    expect(one.body).toBe("Everyday Checking has $50.00, and Geico ($132.50) is due on Monday. Worth moving money in before then.");
    const two = lowBalanceNote({ today: "2026-11-20", cash: -1200, cashName: "Checking", due: [{ key: "card:a1", name: "Visa minimum payment", date: "2026-11-22", amount: -3500 }, ...due] })!;
    expect(two.ref).toBe("low:card:a1|2026-11-22");
    expect(two.body).toBe("Checking has $0.00, and 2 bills come to $167.50 by Monday. Worth moving money in before then.");
    expect(two.url).toBe("/bills");
  });

  it("leaves every dollar figure out when amounts are switched off (notes show on the lock screen)", () => {
    const paid = billPaidNote({ txId: "t1", seriesKey: "out:the foundry", name: "Rent", amount: -75000, date: "2026-11-01", accountName: "Quicksilver", share: 0.5 }, false);
    const low = lowBalanceNote({ today: "2026-11-20", cash: 5000, cashName: "Everyday Checking", due: [{ key: "out:geico", name: "Geico", date: "2026-11-23", amount: -13250 }] }, false)!;
    const review = reviewNote({ week: "2026-11-23", spent: 41000, spentBefore: 52000 }, false);
    const ns = noSpendStartNote({ month: "2026-11", end: "2026-11-30", left: 31000 }, false);
    expect(paid.body).toBe("Paid from Quicksilver, Nov 1.");
    expect(low.body).toBe("Everyday Checking may not cover Geico, due on Monday. Worth moving money in before then.");
    expect(review.body).toBe("Take two minutes to look back at last week and plan this one.");
    expect(ns.body).toBe("Bills only through Nov 30. Whatever’s left of November on the 1st can go to savings.");
    for (const n of [paid, low, review, ns]) expect(n.title + n.body).not.toMatch(/\$/);
  });

  it("words money in, bills due tomorrow and budgets, with and without amounts", () => {
    expect(moneyInNote({ txId: "t", kind: "paycheck", name: "Team Members", amount: 98812, accountName: "SoFi Checking" })).toMatchObject({ ref: "in:t", title: "Paycheck arrived", body: "$988.12 into SoFi Checking." });
    expect(moneyInNote({ txId: "t", kind: "deposit", name: "Cash App", amount: 75000, accountName: "SoFi Checking" }).body).toBe("$750.00 from Cash App into SoFi Checking.");
    expect(moneyInNote({ txId: "t", kind: "refund", name: "Target", amount: 2500, accountName: "Quicksilver" })).toMatchObject({ title: "Refund from Target", body: "$25.00 back on Quicksilver." });
    expect(moneyInNote({ txId: "t", kind: "paycheck", name: "Team Members", amount: 98812, accountName: "SoFi Checking" }, false).body).toBe("Into SoFi Checking.");
    expect(moneyInNote({ txId: "t", kind: "deposit", name: "Cash App", amount: 75000, accountName: "SoFi Checking" }, false).body).toBe("From Cash App into SoFi Checking.");
    // A deposit in one of the person's income streams says which, and opens that stream.
    const videos = { id: "s_111111111111", name: "Content creation" };
    expect(moneyInNote({ txId: "t", kind: "deposit", name: "Vidco", amount: 10058, accountName: "SoFi Checking", stream: videos })).toMatchObject({ ref: "in:t", title: "Content creation: money in", body: "$100.58 from Vidco into SoFi Checking.", url: "/income?open=s_111111111111" });
    expect(moneyInNote({ txId: "t", kind: "deposit", name: "Vidco", amount: 10058, accountName: "SoFi Checking", stream: videos }, false)).toMatchObject({ title: "Content creation: money in", body: "From Vidco into SoFi Checking." });
    // A paycheck is still a paycheck, whatever stream it's in.
    expect(moneyInNote({ txId: "t", kind: "paycheck", name: "Team Members", amount: 98812, accountName: "SoFi Checking", stream: { id: "s_222222222222", name: "Job" } })).toMatchObject({ title: "Paycheck arrived", body: "$988.12 into SoFi Checking.", url: "/transactions" });

    expect(billsDueNote({ tomorrow: "2026-11-21", bills: [] })).toBeNull();
    const rent = { key: "out:the foundry", name: "Rent", amount: -75000, share: 0.5 };
    const phoneBill = { key: "out:mint mobile", name: "Mint Mobile", amount: -4500, share: null };
    expect(billsDueNote({ tomorrow: "2026-12-01", bills: [rent] })).toMatchObject({ ref: "due:2026-12-01", title: "Rent is due tomorrow", body: "$750.00 (your half).", url: "/bills?open=out%3Athe%20foundry" });
    expect(billsDueNote({ tomorrow: "2026-12-01", bills: [phoneBill, rent] })).toMatchObject({ title: "2 bills due tomorrow", body: "Rent $750.00 (your half) · Mint Mobile $45.00. $795.00 in all.", url: "/bills" });
    expect(billsDueNote({ tomorrow: "2026-12-01", bills: [phoneBill, rent] }, false)!.body).toBe("Rent, Mint Mobile.");

    const dining = { category: "dining", label: "Restaurants & coffee", month: "2026-11", budget: 20000 };
    expect(budgetNote({ ...dining, spent: 15000 })).toBeNull();
    expect(budgetNote({ ...dining, spent: 16000 })).toMatchObject({ ref: "budget-close:2026-11:dining", title: "Restaurants & coffee is close to its budget", body: "$160 of $200 spent, $40 left for November." });
    expect(budgetNote({ ...dining, spent: 24500 })).toMatchObject({ ref: "budget-over:2026-11:dining", title: "Restaurants & coffee is over budget", body: "$45 over: $245 of $200 in November." });
    expect(budgetNote({ ...dining, budget: 0, spent: 1200 })!.body).toBe("$12 spent, with nothing planned for it in November.");
    expect(budgetNote({ ...dining, budget: 0, spent: 0 })).toBeNull();
    expect(budgetNote({ ...dining, spent: 24500 }, false)!.body).toBe("Over its budget for November.");
    for (const n of [moneyInNote({ txId: "t", kind: "refund", name: "Target", amount: 2500, accountName: "Quicksilver" }, false), billsDueNote({ tomorrow: "2026-12-01", bills: [rent] }, false)!, budgetNote({ ...dining, spent: 16000 }, false)!]) expect(n.title + n.body).not.toMatch(/\$/);
  });

  it("words the weekly review and the no-spend week", () => {
    expect(reviewNote({ week: "2026-11-23", spent: 41000, spentBefore: 52000 }).body).toBe("Last week: $410 spent, $110 less than the week before. Take two minutes to look back and plan this week.");
    expect(reviewNote({ week: "2026-11-23", spent: 41000, spentBefore: 0 }).body).toBe("Last week: $410 spent. Take two minutes to look back and plan this week.");
    expect(reviewNote({ week: "2026-11-23", spent: 1, spentBefore: 0 }).ref).toBe("review:2026-11-23");
    const ns = noSpendStartNote({ month: "2026-11", end: "2026-11-30", left: 31000 });
    expect(ns).toMatchObject({ ref: "nospend:2026-11", title: "No-spend week starts today" });
    expect(ns.body).toBe("Bills only through Nov 30. About $310 of November is left, and whatever’s still there on the 1st can go to savings.");
    expect(noSpendStartNote({ month: "2026-11", end: "2026-11-30", left: -500 }).body).toBe("Bills only through Nov 30. Every day you skip spending helps.");
    expect([whenDue("2026-11-20", "2026-11-20"), whenDue("2026-11-21", "2026-11-20"), whenDue("2026-11-24", "2026-11-20")]).toEqual(["today", "tomorrow", "on Tuesday"]);
  });
});

/* ---------- sending, on the sample household ---------- */

const today = "2026-11-19";
let db: DB;
let ctx: Ctx;
/** The sample person, signed in on a device (notifications are tied to the sign-in they were turned on from). */
let me: Ctx;
const SESSION = "notify-test-session";
const signIn = () => db.insert(sessions).values({ id: SESSION, userId: DEMO_USER_ID, expiresAt: new Date(Date.now() + 30 * 86_400_000) }).onConflictDoNothing();

/** A pretend phone: its keys, and reading what it's sent the way a real one would. */
function phone(n = 1) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = Buffer.alloc(16, n);
  return {
    endpoint: `https://web.push.apple.com/device-${n}-${ecdh.getPublicKey().toString("hex").slice(0, 12)}`,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
    read(body: Uint8Array): { title: string; body: string; url: string; tag: string } {
      const b = Buffer.from(body);
      const salt = b.subarray(0, 16);
      const asPublic = b.subarray(21, 21 + b[20]);
      const shared = ecdh.computeSecret(asPublic);
      const h = (s: Buffer, ikm: Buffer, info: Buffer, len: number) => createHmac("sha256", createHmac("sha256", s).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, len);
      const ikm = h(auth, shared, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic]), 32);
      const d = createDecipheriv("aes-128-gcm", h(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16), h(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12));
      const data = b.subarray(21 + b[20]);
      d.setAuthTag(data.subarray(data.length - 16));
      const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
      return JSON.parse(plain.subarray(0, plain.length - 1).toString());
    },
  };
}

/** A push service that answers with `status`, and remembers what it was sent. */
function service(status = 201) {
  const sent: { url: string; body: Uint8Array }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), body: init!.body as Uint8Array });
    return new Response(null, { status });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

async function clear() {
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, DEMO_USER_ID));
  await db.delete(pushRemoved).where(eq(pushRemoved.userId, DEMO_USER_ID));
  await db.delete(notificationsSent).where(eq(notificationsSent.userId, DEMO_USER_ID));
  await db.update(recurringOverrides).set({ notifyPaid: false }).where(eq(recurringOverrides.userId, DEMO_USER_ID));
  await db.delete(userSettings).where(eq(userSettings.userId, DEMO_USER_ID));
  // The older checks count notes one kind at a time; the newer kinds are switched on where they're tested.
  await db.insert(userSettings).values({ userId: DEMO_USER_ID, notifyMoneyIn: false, notifyBillDue: false, notifyBudget: false, notifySavings: false });
}

beforeAll(async () => {
  process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 4).toString("base64");
  db = await getDb();
  await seedDemo(db, today, new Date("2026-11-19T20:00:00Z"));
  ctx = { db, userId: DEMO_USER_ID, user: { id: DEMO_USER_ID, name: "Sam", email: "demo@passbook.local" }, today, demo: true };
  me = { ...ctx, demo: false, sessionId: SESSION };
  await clear();
  await signIn();
});

afterAll(async () => {
  await clear();
  await db.delete(sessions).where(eq(sessions.id, SESSION));
  await db.delete(users).where(eq(users.id, "notify-other"));
});

describe("phone notifications", () => {
  it("keeps a device sealed, lists it by a fingerprint only, and refuses addresses that aren't push services", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await addDevice(me, p, "iPhone");
    const list = await listDevices(me);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ label: "iPhone", match: sha256(p.endpoint).slice(0, 16), lastSentAt: null });
    const [row] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, DEMO_USER_ID));
    expect(row.subscriptionEnc).not.toContain("push.apple.com");
    expect(row.subscriptionEnc).not.toContain(p.keys.auth);
    await expect(addDevice(me, { ...phone(2), endpoint: "https://evil.example/collect" }, "iPhone")).rejects.toThrow(/wasn’t recognised/);
    await expect(addDevice(me, { ...phone(2), endpoint: "http://169.254.169.254/latest" }, "iPhone")).rejects.toThrow();
    await expect(addDevice(me, { ...phone(2), keys: { p256dh: phone(3).keys.p256dh, auth: "c2hvcnQ" } }, "iPhone")).rejects.toThrow();
    await clear();
  });

  it("keeps ten devices at most, and one person can't remove another's", async () => {
    for (let i = 1; i <= 11; i++) await addDevice(me, phone(i), `Device ${i}`);
    expect(await listDevices(me)).toHaveLength(10);
    await db.insert(users).values({ id: "notify-other", email: "other@passbook.local", name: "Other" }).onConflictDoNothing();
    await db.insert(sessions).values({ id: "notify-other-session", userId: "notify-other", expiresAt: new Date(Date.now() + 30 * 86_400_000) }).onConflictDoNothing();
    const other: Ctx = { ...me, userId: "notify-other", user: { id: "notify-other", name: "Other", email: "other@passbook.local" }, sessionId: "notify-other-session" };
    const theirs = phone(20);
    await addDevice(other, theirs, "iPad");
    const [theirDevice] = await listDevices(other);
    await removeDevice(me, { id: theirDevice.id });
    await removeDevice(me, { endpoint: theirs.endpoint });
    expect(await listDevices(other)).toHaveLength(1);
    // A device belongs to whoever turned it on last.
    const mine = phone(1);
    await addDevice(me, mine, "iPhone");
    await addDevice(other, mine, "iPhone");
    expect((await listDevices(me)).some((d) => d.match === sha256(mine.endpoint).slice(0, 16))).toBe(false);
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, "notify-other"));
    await clear();
  });

  it("tells you once when a bill you follow is paid, and only once it's settled", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    const loan = (await getRecurring(ctx)).series.find((s) => s.name === "Cedar Lending Student Loan")!;
    expect(loan.notifyPaid).toBe(false);
    await setRecurringOverride(ctx, loan.key, { notifyPaid: true });
    expect((await getRecurring(ctx)).series.find((s) => s.key === loan.key)!.notifyPaid).toBe(true);

    const push = service();
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0].url).toBe(p.endpoint);
    expect(p.read(push.sent[0].body)).toEqual({ title: "Cedar Lending Student Loan is paid", body: "$240.00 from Everyday Checking, Nov 18.", url: `/bills?open=${encodeURIComponent(loan.key)}`, tag: `paid:${loan.key}` });
    expect((await listDevices(me))[0].lastSentAt).not.toBeNull();

    // Never twice.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T21:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(1);

    // A payment still pending isn't "paid" yet.
    await db.delete(notificationsSent).where(eq(notificationsSent.userId, DEMO_USER_ID));
    const payment = loan.history[loan.history.length - 1];
    await db.update(transactions).set({ pending: true }).where(and(eq(transactions.userId, DEMO_USER_ID), eq(transactions.id, payment.id)));
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(1);
    await db.update(transactions).set({ pending: false }).where(and(eq(transactions.userId, DEMO_USER_ID), eq(transactions.id, payment.id)));
    await clear();
  });

  it("sends nothing to nobody: without a device, nothing is worked out or recorded", async () => {
    const loan = (await getRecurring(ctx)).series.find((s) => s.name === "Cedar Lending Student Loan")!;
    await setRecurringOverride(ctx, loan.key, { notifyPaid: true });
    const push = service();
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(0);
    expect(await db.select().from(notificationsSent).where(eq(notificationsSent.userId, DEMO_USER_ID))).toHaveLength(0);
    await clear();
  });

  it("forgets a device that's gone, and tries a note again when the push service failed", async () => {
    const loan = (await getRecurring(ctx)).series.find((s) => s.name === "Cedar Lending Student Loan")!;
    await setRecurringOverride(ctx, loan.key, { notifyPaid: true });
    await addDevice(me, phone(1), "iPhone");
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), service(500).fetchImpl);
    expect(await db.select().from(notificationsSent).where(eq(notificationsSent.userId, DEMO_USER_ID))).toHaveLength(0);
    const [row] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, DEMO_USER_ID));
    expect(row.failures).toBe(1);
    const later = service();
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:30:00Z"), later.fetchImpl);
    expect(later.sent).toHaveLength(1);

    await db.delete(notificationsSent).where(eq(notificationsSent.userId, DEMO_USER_ID));
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), service(410).fetchImpl);
    expect(await listDevices(me)).toHaveLength(0);
    await clear();
  });

  it("only counts bills the bank account pays when checking is short, and says so once", async () => {
    // On the 20th: Geico (from checking) is due on the 23rd; Adobe goes on the card on the 21st, so its money isn't needed yet.
    const ctx20 = { ...ctx, today: "2026-11-20" };
    const facts = await notifyFacts(ctx20);
    expect(facts.due.map((d) => d.name)).toEqual(["Geico"]);
    const [checking] = await db.select().from(accounts).where(and(eq(accounts.userId, DEMO_USER_ID), eq(accounts.subtype, "checking")));
    await db.update(accounts).set({ balance: 5000, available: 5000 }).where(eq(accounts.id, checking.id));
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    const push = service();
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-20T15:00:00Z"), push.fetchImpl);
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-20T18:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(1);
    expect(p.read(push.sent[0].body).title).toBe("Not enough for a bill coming up");
    // Switched off: nothing.
    await db.delete(notificationsSent).where(eq(notificationsSent.userId, DEMO_USER_ID));
    await setNotifySettings(me, { lowBalance: false });
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-20T15:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(1);
    await db.update(accounts).set({ balance: checking.balance, available: checking.available }).where(eq(accounts.id, checking.id));
    await clear();
  });

  it("sends Monday's weekly review and the no-spend week's first morning, as chosen", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await db.delete(userSettings).where(eq(userSettings.userId, DEMO_USER_ID));
    expect(await getNotifySettings(db, DEMO_USER_ID)).toEqual({ lowBalance: true, weeklyReview: true, noSpend: true, amounts: true, moneyIn: true, billDue: true, budget: true, savings: true });
    await setNotifySettings(me, { moneyIn: false, billDue: false, budget: false, savings: false });
    const push = service();
    // Monday the 23rd.
    await morningNotes(db, new Date("2026-11-23T13:05:00Z"), push.fetchImpl);
    await morningNotes(db, new Date("2026-11-23T13:30:00Z"), push.fetchImpl);
    const titles = push.sent.map((s) => p.read(s.body).title);
    expect(titles.filter((t) => t === "Your weekly review is ready")).toHaveLength(1);
    // Tuesday the 24th: November's last seven days start.
    await morningNotes(db, new Date("2026-11-24T13:05:00Z"), push.fetchImpl);
    const last = p.read(push.sent[push.sent.length - 1].body);
    expect(last).toMatchObject({ title: "No-spend week starts today", url: "/" });
    expect(last.body).toMatch(/^Bills only through Nov 30\./);
    // Not sent again on Tuesday: once a week.
    const monday = push.sent.length;
    await morningNotes(db, new Date("2026-11-24T13:30:00Z"), push.fetchImpl);
    expect(push.sent.slice(monday).map((s) => p.read(s.body).title)).not.toContain("Your weekly review is ready");
    // Switched off: no review the next Monday.
    await setNotifySettings(me, { weeklyReview: false });
    const before = push.sent.length;
    await morningNotes(db, new Date("2026-11-30T13:05:00Z"), push.fetchImpl);
    expect(push.sent.slice(before).map((s) => p.read(s.body).title)).not.toContain("Your weekly review is ready");
    await clear();
  });

  it("a device's notes end with its sign-in: signing out, a sign-in ended elsewhere, or two weeks unused", async () => {
    // Signing out on the device: it's forgotten at once.
    const token = "notify-test-token";
    await db.insert(sessions).values({ id: sha256(token), userId: DEMO_USER_ID, expiresAt: new Date(Date.now() + 86_400_000) });
    await addDevice({ ...me, sessionId: sha256(token) }, phone(1), "iPhone");
    await endSession(db, new Request("http://localhost/api/auth/logout", { headers: { cookie: `${SESSION_COOKIE}=${token}` } }));
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, DEMO_USER_ID))).toHaveLength(0);

    // A sign-in ended some other way (a new password on another device, the old ones cleared away).
    await addDevice(me, phone(2), "iPhone");
    await db.delete(sessions).where(eq(sessions.id, SESSION));
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, DEMO_USER_ID))).toHaveLength(0);
    await signIn();

    // Unused for over two weeks: one last note with nothing about money in it, then it's forgotten.
    const p = phone(3);
    await addDevice(me, p, "iPhone");
    await db.update(sessions).set({ lastSeenAt: new Date(Date.now() - 15 * 86_400_000) }).where(eq(sessions.id, SESSION));
    const push = service();
    expect(await sendTest(me, undefined, push.fetchImpl)).toEqual({ sent: 0, devices: 0 });
    expect(push.sent.map((x) => p.read(x.body))).toEqual([{ title: "Notifications are paused", body: "Your sign-in on this device has ended. Open Passbook and sign in to get notes again.", url: "/", tag: "paused" }]);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, DEMO_USER_ID))).toHaveLength(0);
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, SESSION));

    // Turning them on needs a sign-in (outside the sample household).
    await expect(addDevice({ ...me, sessionId: undefined }, phone(4), "iPhone")).rejects.toThrow(/from the app itself/);
    await clear();
  });

  it("a device removed from the list stays off until it's switched on from the device itself", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPad");
    const [d] = await listDevices(me);
    await removeDevice(me, { id: d.id });
    expect(await listDevices(me)).toHaveLength(0);
    const push = service();
    expect(await sendTest(me, undefined, push.fetchImpl)).toEqual({ sent: 0, devices: 0 });
    // The app quietly putting it back is refused…
    await addDevice(me, p, "iPad", { auto: true });
    expect(await listDevices(me)).toHaveLength(0);
    // It stays removed after that sign-in ends and a new one starts, and the app is told to leave it be.
    await db.delete(sessions).where(eq(sessions.id, SESSION));
    await signIn();
    await addDevice(me, p, "iPad", { auto: true });
    expect(await listDevices(me)).toHaveLength(0);
    expect(await removedDevices(me)).toEqual([sha256(p.endpoint).slice(0, 16)]);
    // A renewed push address for it is the same device: still off, under the new address too.
    const renewed = phone(5);
    await addDevice(me, renewed, "iPad", { auto: true, replaces: p.endpoint });
    await addDevice(me, renewed, "iPad", { auto: true });
    expect(await listDevices(me)).toHaveLength(0);
    expect((await removedDevices(me)).sort()).toEqual([sha256(p.endpoint).slice(0, 16), sha256(renewed.endpoint).slice(0, 16)].sort());
    // …switching it on there works.
    await addDevice(me, p, "iPad");
    expect(await listDevices(me)).toHaveLength(1);
    expect(await removedDevices(me)).toEqual([sha256(renewed.endpoint).slice(0, 16)]);
    // And a renewed address takes over from the old one, rather than adding a second device.
    await addDevice(me, renewed, "iPad", { replaces: p.endpoint });
    const list = await listDevices(me);
    expect(list.map((d) => d.match)).toEqual([sha256(renewed.endpoint).slice(0, 16)]);
    await clear();
  });

  it("on the sample household, which every visitor shares, nobody's devices are listed and a test reaches only the asker", async () => {
    const mine = phone(1);
    const theirs = phone(2);
    await addDevice(ctx, mine, "iPhone");
    await addDevice(ctx, theirs, "iPhone");
    expect(await listDevices(ctx)).toEqual([]);
    const push = service();
    expect(await sendTest(ctx, undefined, push.fetchImpl)).toEqual({ sent: 0, devices: 0 });
    expect(await sendTest(ctx, mine.endpoint, push.fetchImpl)).toEqual({ sent: 1, devices: 1 });
    expect(push.sent.map((x) => x.url)).toEqual([mine.endpoint]);
    // And one visitor can't remove another's from a list.
    const [row] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpointHash, sha256(theirs.endpoint)));
    await removeDevice(ctx, { id: row.id });
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, row.id))).toHaveLength(1);
    await clear();
  });

  it("the day's notes also come with the first bank update after 8 a.m., never at night", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    const push = service();
    // Monday the 23rd, 3 a.m. in New York: bills only.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-23T08:00:00Z"), push.fetchImpl);
    expect(push.sent.map((x) => p.read(x.body).title)).not.toContain("Your weekly review is ready");
    // 9 a.m.: the review comes with it, once.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-23T14:00:00Z"), push.fetchImpl);
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-23T16:00:00Z"), push.fetchImpl);
    expect(push.sent.map((x) => p.read(x.body).title).filter((t) => t === "Your weekly review is ready")).toHaveLength(1);
    await clear();
  });

  it("only calls money in a refund when it has a reason to, and names the income stream it's in", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await setNotifySettings(me, { moneyIn: true });
    const own = await db.select().from(accounts).where(eq(accounts.userId, DEMO_USER_ID));
    const checking = own.find((a) => a.subtype === "checking")!;
    await db.insert(incomeStreams).values({ id: "s_a0a0a0a0a0a0", userId: DEMO_USER_ID, name: "Videos" });
    const row = (id: string, date: string, amount: number, name: string, category: string, extra: object = {}) => ({ id, userId: DEMO_USER_ID, accountId: checking.id, plaidTransactionId: `test-${id}`, date, name, rawName: name, amount, category, ...extra });
    await db.insert(transactions).values([
      // A payout from a company the person also pays a small subscription to, filed by the bank as "other".
      row("rf-sub", "2026-11-05", -1399, "VIDCO", "entertainment"),
      row("rf-payout", "2026-11-19", 10058, "VIDCO", "other"),
      // Money back from a shop where more than that was spent this month.
      row("rf-bought", "2026-11-10", -31200, "PARTS BARN", "shopping"),
      row("rf-back", "2026-11-19", 3745, "PARTS BARN", "shopping"),
      // The bank says it's a return, though nothing was bought there lately.
      row("rf-says", "2026-11-19", 1200, "GARDEN SHED (RETURN)", "shopping"),
      // A deposit the person put in a stream.
      row("rf-stream", "2026-11-19", 5000, "CLIPCO", "income", { streamId: "s_a0a0a0a0a0a0", categoryLocked: true }),
    ]);
    const push = service();
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), push.fetchImpl);
    const notes = push.sent.map((x) => p.read(x.body));
    const about = (text: string) => notes.find((n) => n.body.includes(text))!;
    expect(about("$100.58")).toMatchObject({ title: "Money in", url: "/transactions" });
    expect(about("$100.58").body).toMatch(/^\$100\.58 from Vidco into /);
    expect(about("$37.45").title).toBe("Refund from Parts Barn");
    expect(about("$12.00").title).toMatch(/^Refund from Garden Shed/);
    expect(about("$50.00")).toMatchObject({ title: "Videos: money in", url: "/income?open=s_a0a0a0a0a0a0" });
    await db.delete(transactions).where(inArray(transactions.id, ["rf-sub", "rf-payout", "rf-bought", "rf-back", "rf-says", "rf-stream"]));
    await db.delete(incomeStreams).where(eq(incomeStreams.id, "s_a0a0a0a0a0a0"));
    await clear();
  });

  it("tells you when money comes in: paychecks, refunds and money sent, never money moved between your own accounts", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await setNotifySettings(me, { moneyIn: true });
    const own = await db.select().from(accounts).where(eq(accounts.userId, DEMO_USER_ID));
    const checking = own.find((a) => a.subtype === "checking")!;
    const savings = own.find((a) => a.subtype === "savings")!;
    const card = own.find((a) => a.type === "credit")!;
    const row = (id: string, accountId: string, amount: number, name: string, category: string, pending = false) => ({ id, userId: DEMO_USER_ID, accountId, plaidTransactionId: `test-${id}`, date: "2026-11-19", name, rawName: name, amount, category, pending });
    await db.insert(transactions).values([
      row("in-partner", checking.id, 75000, "CASH APP*JORDAN", "transfer"),
      row("in-move-out", savings.id, -20000, "TRANSFER TO CHECKING", "transfer"),
      row("in-move-in", checking.id, 20000, "TRANSFER FROM SAVINGS", "transfer"),
      row("in-refund", card.id, 2500, "TARGET", "shopping"),
      row("in-venmo", checking.id, 4000, "VENMO CASHOUT", "income", true),
      row("in-roundup", savings.id, 37, "ROUNDUP", "transfer"),
    ]);
    const push = service();
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), push.fetchImpl);
    const notes = push.sent.map((x) => p.read(x.body));
    expect(notes.map((n) => n.title).sort()).toEqual(["Money in", "Money in", "Refund from Target"]);
    expect(notes.find((n) => n.title === "Refund from Target")!.body).toBe(`$25.00 back on ${card.name}.`);
    expect(notes.some((n) => n.body.startsWith("$750.00 from ") && n.body.endsWith(`into ${checking.name}.`))).toBe(true);
    expect(notes.some((n) => n.body.startsWith("$40.00 from "))).toBe(true);
    expect(notes.every((n) => n.url === "/transactions")).toBe(true);
    // The pending deposit settling is the same money: no second note.
    await db.update(transactions).set({ pending: false }).where(eq(transactions.id, "in-venmo"));
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T21:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(3);
    await db.delete(transactions).where(inArray(transactions.id, ["in-partner", "in-move-out", "in-move-in", "in-refund", "in-venmo", "in-roundup"]));
    await clear();
  });

  it("says when a budget is close (80%) and again when it's over, once each", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await setNotifySettings(me, { budget: true });
    // Health: $70.74 of $85 is 83%.
    await setBudget(ctx, "health", 8500);
    const push = service();
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), push.fetchImpl);
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T21:00:00Z"), push.fetchImpl);
    const notes = push.sent.map((x) => p.read(x.body));
    expect(notes.map((n) => n.title).sort()).toEqual(["Entertainment is over budget", "Groceries is over budget", "Health is close to its budget", "Shopping is over budget"]);
    expect(notes.find((n) => n.title.startsWith("Health"))).toEqual({ title: "Health is close to its budget", body: "$71 of $85 spent, $14 left for November.", url: "/budget?category=health", tag: "budget:health" });
    expect(notes.find((n) => n.title.startsWith("Shopping"))!.body).toBe("$34 over: $284 of $250 in November.");
    // Going over afterwards is its own note.
    await setBudget(ctx, "health", 7000);
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T22:00:00Z"), push.fetchImpl);
    expect(p.read(push.sent[push.sent.length - 1].body).title).toBe("Health is over budget");
    expect(push.sent).toHaveLength(5);
    await setBudget(ctx, "health", 9000);
    await clear();
  });

  it("reminds you the day before a bill is due, in one note", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await setNotifySettings(me, { billDue: true });
    const push = service();
    // Friday the 20th, 10 a.m.: Adobe is due on the 21st.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-20T15:00:00Z"), push.fetchImpl);
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-20T17:00:00Z"), push.fetchImpl);
    expect(push.sent.map((x) => p.read(x.body))).toEqual([{ title: "Adobe Creative Cloud is due tomorrow", body: "$22.99.", url: `/bills?open=${encodeURIComponent("out:adobe creative cloud")}`, tag: "due" }]);
    await clear();
  });

  it("reminds you to put a paycheck's savings aside the day after payday, and once more two days later", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await setNotifySettings(me, { savings: true });
    const goalId = await createGoal(ctx, { name: "Test: Car", target: 5_000_000, saved: 0, monthlyContribution: 0, targetDate: null, accountId: null, paycheckShare: 0.1 });
    const push = service();
    // The Nov 13 paycheck is in: on the 14th, one note.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-14T15:00:00Z"), push.fetchImpl);
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-14T18:00:00Z"), push.fetchImpl);
    const first = push.sent.map((x) => p.read(x.body)).filter((n) => n.title.includes("Test: Car"));
    expect(first).toEqual([{ title: "Time to save for Test: Car", body: "Put $284.63 toward it from your Nov 13 paycheck. Tap to mark it done, save less or skip it.", url: `/budget?save=${encodeURIComponent(`${goalId}|2026-11-13`)}`, tag: `save:${goalId}` }]);
    // On the 16th, still not done: once more.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-16T15:00:00Z"), push.fetchImpl);
    const titles = push.sent.map((x) => p.read(x.body).title).filter((t) => t.includes("Test: Car"));
    expect(titles).toEqual(["Time to save for Test: Car", "Still to save for Test: Car"]);
    // A to-do already days old when reminders start gets just the one "still to save" note.
    await db.delete(notificationsSent).where(eq(notificationsSent.userId, DEMO_USER_ID));
    const fresh = push.sent.length;
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-18T15:00:00Z"), push.fetchImpl);
    expect(push.sent.slice(fresh).map((x) => p.read(x.body).title).filter((t) => t.includes("Test: Car"))).toEqual(["Still to save for Test: Car"]);
    // Done: no more.
    await markSavingDone(ctx, goalId, "2026-11-13", 28_463);
    const before = push.sent.length;
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-19T20:00:00Z"), push.fetchImpl);
    expect(push.sent.slice(before).map((x) => p.read(x.body).title).filter((t) => t.includes("Test: Car"))).toEqual([]);
    await db.delete(goalsTable).where(eq(goalsTable.id, goalId));
    await clear();
  });

  it("never buzzes at night: what's waiting goes out after 8 a.m.", async () => {
    const p = phone(1);
    await addDevice(me, p, "iPhone");
    await setNotifySettings(me, { moneyIn: true, billDue: true, budget: true });
    const loan = (await getRecurring(ctx)).series.find((s) => s.name === "Cedar Lending Student Loan")!;
    await setRecurringOverride(ctx, loan.key, { notifyPaid: true });
    const push = service();
    // 11 p.m. on the 19th in New York.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-20T04:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(0);
    expect(await morningNotes(db, new Date("2026-11-20T04:00:00Z"), push.fetchImpl)).toEqual({ people: 0 });
    // 8:30 the next morning, it all comes.
    await afterSync(db, DEMO_USER_ID, new Date("2026-11-20T13:30:00Z"), push.fetchImpl);
    expect(push.sent.map((x) => p.read(x.body).title)).toContain("Cedar Lending Student Loan is paid");
    await clear();
  });

  it("the test button reaches every device, and signing out everywhere stops them all", async () => {
    const a = phone(1);
    const b = phone(2);
    await addDevice(me, a, "iPhone");
    await addDevice(me, b, "iPad");
    const push = service();
    expect(await sendTest(me, undefined, push.fetchImpl)).toEqual({ sent: 2, devices: 2 });
    expect(a.read(push.sent.find((x) => x.url === a.endpoint)!.body).title).toBe("Notifications are on");
    // Not recorded: it can be sent again.
    expect(await sendTest(me, undefined, push.fetchImpl)).toEqual({ sent: 2, devices: 2 });
    await signOutEverywhere(me);
    expect(await listDevices(me)).toHaveLength(0);
    await clear();
  });
});

describe("a partner's notes", () => {
  const PARTNER = "notify-partner";
  let partner: Ctx;
  const daytime = new Date("2026-11-19T20:00:00Z");

  beforeAll(async () => {
    await db.insert(users).values({ id: PARTNER, email: "partner@passbook.local", name: "Riley Park" }).onConflictDoNothing();
    await db.insert(sessions).values({ id: "notify-partner-session", userId: PARTNER, expiresAt: new Date(Date.now() + 30 * 86_400_000) }).onConflictDoNothing();
    partner = { ...me, userId: PARTNER, user: { id: PARTNER, name: "Riley Park", email: "partner@passbook.local" }, sessionId: "notify-partner-session" };
    await db.insert(shares).values({ id: "share-sam-riley", ownerId: DEMO_USER_ID, viewerId: PARTNER, on: true, notify: true }).onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(shares).where(eq(shares.viewerId, PARTNER));
    await db.delete(invites).where(eq(invites.ownerId, DEMO_USER_ID));
    await db.delete(users).where(eq(users.id, PARTNER));
  });

  async function follow() {
    await clear();
    await db.delete(notificationsSent).where(eq(notificationsSent.userId, PARTNER));
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, PARTNER));
    const loan = (await getRecurring(ctx)).series.find((s) => s.name === "Cedar Lending Student Loan")!;
    await setRecurringOverride(ctx, loan.key, { notifyPaid: true });
    return loan;
  }

  it("go to the partner's phone too, named as yours, even when you have no phone set up", async () => {
    const loan = await follow();
    const herPhone = phone(30);
    await addDevice(partner, herPhone, "iPhone");
    const push = service();
    await afterSync(db, DEMO_USER_ID, daytime, push.fetchImpl);
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0].url).toBe(herPhone.endpoint);
    expect(herPhone.read(push.sent[0].body)).toEqual({ title: "Sam’s Passbook: Cedar Lending Student Loan is paid", body: "$240.00 from Everyday Checking, Nov 18.", url: `/bills?open=${encodeURIComponent(loan.key)}&partner=1`, tag: `shared:paid:${loan.key}` });
    // Recorded under her, apart from her own notes.
    const [row] = await db.select().from(notificationsSent).where(eq(notificationsSent.userId, PARTNER));
    expect(row.ref).toBe(`shared:${DEMO_USER_ID}:paid:${loan.history[loan.history.length - 1].id}`);
    await afterSync(db, DEMO_USER_ID, daytime, push.fetchImpl);
    expect(push.sent).toHaveLength(1);
  });

  it("follow your “Show amounts”, and stop when you stop sharing or she turns them off", async () => {
    await follow();
    const herPhone = phone(31);
    await addDevice(partner, herPhone, "iPhone");
    await setNotifySettings(me, { amounts: false });
    const push = service();
    await afterSync(db, DEMO_USER_ID, daytime, push.fetchImpl);
    expect(herPhone.read(push.sent[0].body).body).not.toMatch(/\$/);

    await db.delete(notificationsSent).where(eq(notificationsSent.userId, PARTNER));
    await db.update(shares).set({ on: false }).where(eq(shares.id, "share-sam-riley"));
    await afterSync(db, DEMO_USER_ID, daytime, push.fetchImpl);
    expect(push.sent).toHaveLength(1);

    await db.update(shares).set({ on: true, notify: false }).where(eq(shares.id, "share-sam-riley"));
    await afterSync(db, DEMO_USER_ID, daytime, push.fetchImpl);
    expect(push.sent).toHaveLength(1);
    await db.update(shares).set({ notify: true }).where(eq(shares.id, "share-sam-riley"));
  });

  it("still tells you when someone joined at night: with the first note of the morning", async () => {
    await follow();
    await signIn();
    const myPhone = phone(33);
    await addDevice(me, myPhone, "iPhone");
    await db.insert(invites).values({ id: "invite-night", ownerId: DEMO_USER_ID, tokenHash: "night-hash", expiresAt: new Date(Date.now() + 3_600_000), usedAt: new Date(), usedBy: PARTNER }).onConflictDoNothing();
    const push = service();
    await tellInviter(db, PARTNER, new Date("2026-11-19T07:00:00Z"), push.fetchImpl);
    expect(push.sent).toHaveLength(0);
    await afterSync(db, DEMO_USER_ID, daytime, push.fetchImpl);
    const joined = push.sent.filter((x) => myPhone.read(x.body).title === "Riley joined Passbook");
    expect(joined).toHaveLength(1);
    await afterSync(db, DEMO_USER_ID, daytime, push.fetchImpl);
    expect(push.sent.filter((x) => myPhone.read(x.body).title === "Riley joined Passbook")).toHaveLength(1);
    await db.delete(invites).where(eq(invites.id, "invite-night"));
    await clear();
  });

  it("tells you when someone joins with your invite", async () => {
    await follow();
    await signIn();
    const myPhone = phone(32);
    await addDevice(me, myPhone, "iPhone");
    await db.insert(invites).values({ id: "invite-used", ownerId: DEMO_USER_ID, tokenHash: "used-hash", expiresAt: new Date(Date.now() + 3_600_000), usedAt: new Date(), usedBy: PARTNER });
    const push = service();
    await tellInviter(db, PARTNER, daytime, push.fetchImpl);
    expect(push.sent).toHaveLength(1);
    expect(myPhone.read(push.sent[0].body)).toMatchObject({ title: "Riley joined Passbook", url: "/settings" });
    await clear();
  });
});
