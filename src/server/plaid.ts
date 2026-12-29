import { timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import { Configuration, CountryCode, PlaidApi, PlaidEnvironments, Products, type AccountBase, type Transaction as PlaidTransaction } from "plaid/legacy";
import type { DB } from "@/db";
import { accounts, balanceSnapshots, holdings, items, transactions } from "@/db/schema";
import { categoryFromPlaid, isOwnVaultMove, isReturnedPayment } from "@/lib/categories";
import { payerCanFile } from "@/lib/income";
import { APP_NAME, DEFAULT_TIMEZONE, plaidConfig } from "@/lib/config";
import { addDays, todayIn, type ISODate } from "@/lib/dates";
import { merchantKey } from "@/lib/finance/recurring";
import { SecretFormatError, decryptSecret, encryptSecret, sha256 } from "./crypto";
import { HttpError, describeError } from "./errors";
import { loadRules, loadStreamRules } from "./rules";
import { checkBills } from "./tasks-link";
import { afterSync } from "./notifications";

/**
 * Bank connections through Plaid.
 *
 * Flow: the browser opens Plaid Link with a link token → the person signs in
 * to their bank → we exchange the public token for an access token (stored
 * encrypted) → we sync. After that Plaid calls our webhook whenever the bank
 * has something new and we sync again.
 */

export type PlaidLike = Pick<PlaidApi, "accountsGet" | "transactionsSync" | "investmentsHoldingsGet" | "liabilitiesGet" | "transactionsRefresh">;

let cached: PlaidApi | null = null;

export function plaidClient(): PlaidApi {
  const config = plaidConfig();
  if (!config) throw new Error("Plaid is not configured. Set PLAID_CLIENT_ID and PLAID_SECRET.");
  cached ??= new PlaidApi(
    new Configuration({
      basePath: PlaidEnvironments[config.env],
      baseOptions: { headers: { "PLAID-CLIENT-ID": config.clientId, "PLAID-SECRET": config.secret } },
    }),
  );
  return cached;
}

/**
 * A failed Plaid call, reduced to what is safe to keep: Plaid's own error
 * code and message and the HTTP status. The error the Plaid library throws
 * also carries the request it sent, which holds our Plaid secret and the
 * bank's access token, so that error is never passed on, stored or logged.
 */
export class PlaidFailure extends Error {
  constructor(
    public code: string | undefined,
    public plaidMessage: string | undefined,
    public status: number | undefined,
  ) {
    super(code ? `Plaid said ${code}` : "Plaid could not be reached");
    this.name = "PlaidFailure";
  }
}

/** Runs one Plaid call. Whatever goes wrong comes out as a PlaidFailure with nothing secret in it. */
async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PlaidFailure) throw error;
    const response = (error as { response?: { status?: unknown; data?: { error_code?: unknown; error_message?: unknown } } } | null)?.response;
    const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 300) : undefined);
    throw new PlaidFailure(text(response?.data?.error_code), text(response?.data?.error_message), typeof response?.status === "number" ? response.status : undefined);
  }
}

/** Plaid’s code and message for a failure, when it was Plaid that failed. */
function plaidError(error: unknown): { error_code?: string; error_message?: string } {
  return error instanceof PlaidFailure ? { error_code: error.code, error_message: error.plaidMessage } : {};
}

/** The label a bank token is sealed with, so it only opens on its owner's rows. */
const bankOwner = (userId: string) => `bank:${userId}`;

export async function createLinkToken(db: DB, userId: string, itemId?: string): Promise<string> {
  const config = plaidConfig()!;
  const base = {
    user: { client_user_id: userId },
    client_name: APP_NAME,
    language: "en",
    country_codes: [CountryCode.Us],
    webhook: config.webhookUrl,
    redirect_uri: config.redirectUri,
  };

  if (itemId) {
    // Update mode: the bank needs the person to sign in again.
    const [item] = await db.select().from(items).where(and(eq(items.id, itemId), eq(items.userId, userId))).limit(1);
    if (!item?.accessTokenEnc) throw new HttpError(400, "That connection can’t be repaired. Remove it and link again.");
    const accessToken = decryptSecret(item.accessTokenEnc, bankOwner(userId));
    const response = await call(() => plaidClient().linkTokenCreate({ ...base, access_token: accessToken }));
    return response.data.link_token;
  }

  const response = await call(() =>
    plaidClient().linkTokenCreate({
      ...base,
      products: [Products.Transactions],
      // Pulled in when the bank offers them, without blocking banks that don’t.
      required_if_supported_products: [Products.Investments, Products.Liabilities],
      transactions: { days_requested: 730 },
    }),
  );
  return response.data.link_token;
}

/**
 * Opens a bank already linked so the person can choose which of its accounts Passbook sees (a new vault,
 * say). It's the same connection: no new one is made, so no bank slot is used.
 */
export async function addAccountsLinkToken(db: DB, userId: string, itemId: string, client: Pick<PlaidApi, "linkTokenCreate"> = plaidClient()): Promise<string> {
  const [item] = await db.select().from(items).where(and(eq(items.id, itemId), eq(items.userId, userId))).limit(1);
  if (!item?.accessTokenEnc) throw new HttpError(404, "That bank wasn’t found.");
  const config = plaidConfig();
  const accessToken = decryptSecret(item.accessTokenEnc, bankOwner(userId));
  const response = await call(() =>
    client.linkTokenCreate({
      user: { client_user_id: userId },
      client_name: APP_NAME,
      language: "en",
      country_codes: [CountryCode.Us],
      webhook: config?.webhookUrl,
      redirect_uri: config?.redirectUri,
      access_token: accessToken,
      update: { account_selection_enabled: true },
    }),
  );
  return response.data.link_token;
}

/** After the person chose accounts: the bank's new-account flag is cleared (their own connection only). */
export async function clearNewAccounts(db: DB, userId: string, itemId: string): Promise<void> {
  await db.update(items).set({ newAccountsAt: null }).where(and(eq(items.id, itemId), eq(items.userId, userId)));
}

export async function exchangePublicToken(db: DB, userId: string, publicToken: string, institution: { id?: string | null; name?: string | null }): Promise<string> {
  const exchange = await call(() => plaidClient().itemPublicTokenExchange({ public_token: publicToken })).catch((error: unknown) => {
    // A token Plaid refuses (expired, already used, made up) is the request's fault, not ours.
    if (error instanceof PlaidFailure && error.status && error.status < 500) throw new HttpError(400, "That bank link didn’t finish. Try linking again.");
    throw error;
  });
  const id = crypto.randomUUID();
  await db.insert(items).values({
    id,
    userId,
    plaidItemId: exchange.data.item_id,
    institutionId: institution.id ?? null,
    institutionName: institution.name || "Linked account",
    accessTokenEnc: encryptSecret(exchange.data.access_token, bankOwner(userId)),
  });
  return id;
}

/**
 * Tells Plaid to switch one bank connection off. Nothing of ours is deleted here.
 * Throws if Plaid couldn't be told, because then the connection may still be
 * live there and our copy of its token is the only way to switch it off later.
 */
async function revokeAtPlaid(item: typeof items.$inferSelect): Promise<void> {
  if (!item.accessTokenEnc || !plaidConfig()) return;
  let accessToken: string;
  try {
    accessToken = decryptSecret(item.accessTokenEnc, bankOwner(item.userId));
  } catch (error) {
    if (error instanceof SecretFormatError) {
      // Not in a format this app writes: no key will ever open it, so it can't be used to switch the
      // connection off. Keeping it would only make this bank impossible to remove.
      console.error(`A stored bank token is unreadable (Plaid item ${item.plaidItemId ?? "unknown"}); removing it without telling Plaid.`);
      return;
    }
    // It is in the right format but won't open. That usually means this site's encryption key is not
    // the one it was sealed with, which can be put right. Throwing the token away now would leave
    // the connection live at Plaid with no way to switch it off, so it is kept.
    console.error(`A stored bank token would not open (Plaid item ${item.plaidItemId ?? "unknown"}): ${describeError(error)}`);
    throw new HttpError(502, `Couldn’t disconnect ${item.institutionName}: its saved connection can’t be read right now, so nothing was removed here.`);
  }
  try {
    await call(() => plaidClient().itemRemove({ access_token: accessToken }));
  } catch (error) {
    const code = plaidError(error).error_code;
    // Already gone at Plaid: nothing left to switch off.
    if (code === "ITEM_NOT_FOUND" || code === "INVALID_ACCESS_TOKEN") return;
    console.error("Plaid itemRemove failed:", describeError(error));
    throw new HttpError(502, `Couldn’t disconnect ${item.institutionName} just now, so nothing was removed here. Try again in a minute.`);
  }
}

export async function removeItem(db: DB, userId: string, itemId: string): Promise<void> {
  const [item] = await db.select().from(items).where(and(eq(items.id, itemId), eq(items.userId, userId))).limit(1);
  if (!item) return;
  await revokeAtPlaid(item);
  await db.delete(items).where(and(eq(items.id, item.id), eq(items.userId, userId)));
}

/**
 * Switches off every bank connection a person has, at Plaid, before their
 * account is deleted. Deletes nothing here: if any bank can't be switched
 * off this throws and the account, with every token, is still intact.
 */
export async function revokeAllForUser(db: DB, userId: string): Promise<void> {
  const rows = await db.select().from(items).where(eq(items.userId, userId));
  for (const item of rows) {
    await revokeAtPlaid(item);
    // If a later bank can't be switched off and the person keeps their account after all, this one
    // shows as needing to be linked again, which is the truth.
    await db.update(items).set({ status: "needs_reauth", error: "This bank was disconnected. Remove it and link it again to keep it up to date." }).where(and(eq(items.id, item.id), eq(items.userId, userId)));
  }
}

/* ---------- sync ---------- */

const toCents = (amount: number | null | undefined): number | null => (amount === null || amount === undefined ? null : Math.round(amount * 100));

function ourAccountType(a: AccountBase): string {
  const t = String(a.type);
  if (t === "credit" || t === "loan" || t === "depository") return t;
  if (t === "investment" || t === "brokerage") return "investment";
  return "depository";
}

function assetClassFor(securityType: string | null | undefined): string {
  switch (securityType) {
    case "equity":
      return "stocks";
    case "etf":
    case "mutual fund":
      return "funds";
    case "fixed income":
      return "bonds";
    case "cash":
      return "cash";
    case "cryptocurrency":
      return "crypto";
    default:
      return "other";
  }
}

/**
 * `accountsChosen`: the person has just chosen which of this bank's accounts to share ("Choose accounts"), so an
 * account the bank no longer returns was unticked and is removed with its history. Never on an ordinary update.
 */
export async function syncItem(db: DB, itemId: string, client: PlaidLike = plaidClient(), now: Date = new Date(), options: { accountsChosen?: boolean } = {}): Promise<void> {
  const [item] = await db.select().from(items).where(eq(items.id, itemId)).limit(1);
  if (!item?.accessTokenEnc) return;
  const accessToken = decryptSecret(item.accessTokenEnc, bankOwner(item.userId));
  const today = todayIn(DEFAULT_TIMEZONE, now);
  const firstSync = item.cursor === null;

  try {
    const accountMap = await syncAccounts(db, item, accessToken, client, options.accountsChosen ?? false);
    const cursor = await syncTransactions(db, item, accessToken, accountMap, client, now);
    const accountRows = await db.select().from(accounts).where(eq(accounts.itemId, item.id));
    if (accountRows.some((a) => a.type === "investment")) await syncHoldings(db, item.userId, accessToken, accountMap, client);
    if (accountRows.some((a) => a.type === "credit" || a.type === "loan")) await syncLiabilities(db, item.id, accessToken, client);
    await snapshotBalances(db, item.userId, today);
    if (firstSync) await backfillSnapshots(db, item.userId, accountRows, today);
    await db.update(items).set({ cursor, status: "ok", error: null, lastSyncedAt: now }).where(eq(items.id, item.id));
    // New payments may have settled bills kept in Tasks for Two.
    await checkBills(db, item.userId).catch((error) => console.error("Tasks for Two check failed:", describeError(error)));
  } catch (error) {
    const e = plaidError(error);
    const needsReauth = e.error_code === "ITEM_LOGIN_REQUIRED" || e.error_code === "PENDING_EXPIRATION";
    await db
      .update(items)
      // Only Plaid's own wording is shown to the person. Anything else (a network or database
      // failure) gets a plain line, so nothing internal ends up on the Accounts screen.
      .set({ status: needsReauth ? "needs_reauth" : "error", error: (e.error_code && e.error_message) || "Couldn’t sync just now. It will try again." })
      .where(eq(items.id, item.id));
    // A failure with no Plaid code is ours or the network's: pass it on. It is already free of secrets.
    if (!e.error_code) throw error;
    console.error("Plaid sync failed:", e.error_code);
  }
}

/** How often one bank can be asked to check for new transactions on demand. */
const REFRESH_EVERY_MS = 5 * 60_000;

/**
 * Asks Plaid to check a bank for new transactions now, instead of at its next scheduled check (Plaid
 * checks one to four times a day). Plaid answers at once and fetches in the background; anything new
 * arrives a little later through the webhook. Only when the person pulls to refresh, and at most once
 * every five minutes per bank: each call can be billed on a paid Plaid plan (it's included on the Trial
 * plan the owner uses, and they agreed to it). It never fails a refresh: a bank or plan that doesn't offer
 * it simply waits for the schedule. Returns whether Plaid took the request.
 */
export async function refreshItem(db: DB, itemId: string, client: PlaidLike = plaidClient(), now: Date = new Date()): Promise<boolean> {
  const [item] = await db.select().from(items).where(eq(items.id, itemId)).limit(1);
  if (!item?.accessTokenEnc || item.status === "needs_reauth") return false;
  if (item.refreshedAt && now.getTime() - item.refreshedAt.getTime() < REFRESH_EVERY_MS) return false;
  // Noted first, so two pulls at once can't both ask.
  const claimed = await db
    .update(items)
    .set({ refreshedAt: now })
    .where(and(eq(items.id, item.id), item.refreshedAt ? eq(items.refreshedAt, item.refreshedAt) : isNull(items.refreshedAt)))
    .returning({ id: items.id });
  if (claimed.length === 0) return false;
  try {
    await call(() => client.transactionsRefresh({ access_token: decryptSecret(item.accessTokenEnc!, bankOwner(item.userId)) }));
    return true;
  } catch (error) {
    console.error("Plaid on-demand refresh skipped:", describeError(error));
    return false;
  }
}

/**
 * "Refresh now": with `refresh`, first asks each bank to check for anything new (see refreshItem), then
 * syncs what Plaid has. Says whether any bank is still checking, so the app can look again shortly.
 */
export async function syncAllForUser(db: DB, userId: string, options: { refresh?: boolean; client?: PlaidLike } = {}): Promise<{ refreshing: boolean }> {
  const rows = await db.select({ id: items.id }).from(items).where(eq(items.userId, userId));
  let refreshing = false;
  if (options.refresh) {
    for (const row of rows) if (await refreshItem(db, row.id, options.client)) refreshing = true;
  }
  for (const row of rows) await syncItem(db, row.id, options.client);
  return { refreshing };
}

/**
 * Upserts the item’s accounts and returns plaid_account_id → our account id. With `chosen` (the person just chose
 * which accounts to share), this bank's accounts missing from the reply are removed; a reply with none removes nothing.
 */
async function syncAccounts(db: DB, item: typeof items.$inferSelect, accessToken: string, client: PlaidLike, chosen: boolean): Promise<Map<string, string>> {
  const response = await call(() => client.accountsGet({ access_token: accessToken }));
  const existing = await db.select({ id: accounts.id, plaidAccountId: accounts.plaidAccountId }).from(accounts).where(eq(accounts.itemId, item.id));
  const map = new Map(existing.map((a) => [a.plaidAccountId!, a.id]));

  for (const a of response.data.accounts) {
    const type = ourAccountType(a);
    const owed = type === "credit" || type === "loan";
    const current = toCents(a.balances.current) ?? 0;
    const values = {
      name: a.name,
      institutionName: item.institutionName,
      mask: a.mask ?? null,
      type,
      subtype: a.subtype ? String(a.subtype) : null,
      // Debts count against net worth, so they’re stored negative.
      balance: owed ? -current : current,
      available: toCents(a.balances.available),
      creditLimit: toCents(a.balances.limit),
      currency: a.balances.iso_currency_code ?? "USD",
    };
    const id = map.get(a.account_id);
    if (id) {
      await db.update(accounts).set(values).where(eq(accounts.id, id));
    } else {
      const newId = crypto.randomUUID();
      await db.insert(accounts).values({ id: newId, userId: item.userId, itemId: item.id, plaidAccountId: a.account_id, ...values });
      map.set(a.account_id, newId);
    }
  }
  const shared = new Set(response.data.accounts.map((a) => a.account_id));
  if (chosen && shared.size > 0) {
    for (const [plaidAccountId, id] of map) {
      if (shared.has(plaidAccountId)) continue;
      await db.delete(accounts).where(and(eq(accounts.id, id), eq(accounts.itemId, item.id)));
      map.delete(plaidAccountId);
    }
  }
  return map;
}

function txValues(t: PlaidTransaction) {
  return {
    date: t.date,
    name: t.merchant_name || t.name,
    rawName: t.name,
    // Plaid reports money out as positive; we store money out as negative.
    amount: -Math.round(t.amount * 100),
    pending: t.pending,
  };
}

async function syncTransactions(db: DB, item: typeof items.$inferSelect, accessToken: string, accountMap: Map<string, string>, client: PlaidLike, now: Date): Promise<string | null> {
  const startCursor = item.cursor ?? undefined;
  let added: PlaidTransaction[] = [];
  let modified: PlaidTransaction[] = [];
  let removed: string[] = [];
  let cursor = startCursor;

  // Collect every page before writing: if the data changes mid-pagination
  // Plaid asks us to restart from the cursor we began with.
  for (let attempt = 0; ; attempt++) {
    try {
      added = [];
      modified = [];
      removed = [];
      cursor = startCursor;
      for (let hasMore = true; hasMore; ) {
        const pageCursor = cursor;
        const page = await call(() => client.transactionsSync({ access_token: accessToken, cursor: pageCursor, count: 500 }));
        added.push(...page.data.added);
        modified.push(...page.data.modified);
        removed.push(...page.data.removed.map((r) => r.transaction_id));
        cursor = page.data.next_cursor;
        hasMore = page.data.has_more;
      }
      break;
    } catch (error) {
      if (plaidError(error).error_code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" && attempt < 3) continue;
      throw error;
    }
  }

  const incoming = [...added, ...modified];
  const lookupIds = [...new Set(incoming.flatMap((t) => [t.transaction_id, ...(t.pending_transaction_id ? [t.pending_transaction_id] : [])]))];
  const existing = new Map<string, { id: string; categoryLocked: boolean }>();
  for (let i = 0; i < lookupIds.length; i += 500) {
    const rows = await db
      .select({ id: transactions.id, plaidId: transactions.plaidTransactionId, categoryLocked: transactions.categoryLocked })
      .from(transactions)
      .where(and(eq(transactions.userId, item.userId), inArray(transactions.plaidTransactionId, lookupIds.slice(i, i + 500))));
    for (const r of rows) existing.set(r.plaidId!, { id: r.id, categoryLocked: r.categoryLocked });
  }

  // Merchants the owner has given a fixed category beat the bank's guess.
  const rules = await loadRules(db, item.userId);
  // Payers the owner put in an income stream: money in from them is that stream's income.
  const streamRules = await loadStreamRules(db, item.userId);
  // What kind of account each one is: a payer only files money into a bank account (`payerCanFile`).
  const accountTypes = new Map<string, string>();
  if (streamRules.size > 0) {
    const kinds = await db.select({ id: accounts.id, type: accounts.type }).from(accounts).where(eq(accounts.userId, item.userId));
    for (const a of kinds) accountTypes.set(a.id, a.type);
  }
  const inserts: (typeof transactions.$inferInsert)[] = [];
  // Rows whose Plaid id we’ve taken over, so the matching "removed" entry doesn’t delete them.
  const adopted = new Set<string>();
  for (const t of incoming) {
    const accountId = accountMap.get(t.account_id);
    if (!accountId) continue;
    // A bounced payment isn't spending, whatever the bank files it under. Nor is money moved to or from the
    // person's own vault income or spending: unless they filed it themselves, it's a transfer.
    const guess = isOwnVaultMove(t.name) ? "transfer" : categoryFromPlaid(t.personal_finance_category?.primary, t.personal_finance_category?.detailed);
    const payer = merchantKey(t.merchant_name || t.name);
    // Money in from a payer remembered for an income stream is income in that stream, before any category
    // remembered for the same company (that one is about what's bought there). Never the person's own money
    // (a round-up, a vault move) or money back (on a card, a refund): `payerCanFile`.
    const remembered = isReturnedPayment(t.name) ? undefined : streamRules.get(payer);
    const streamId =
      remembered && payerCanFile({ amount: txValues(t).amount, accountType: accountTypes.get(accountId) ?? "", category: guess, name: t.merchant_name || t.name, bankText: t.name }) ? remembered : undefined;
    const category = isReturnedPayment(t.name) ? "transfer" : streamId ? "income" : (rules.get(payer) ?? guess);
    // Filed by a remembered payer, it's locked the way the person's own label is: a later bank update can't
    // move it, and it stays income if it's taken out of the stream or the stream is removed.
    const filed = streamId ? { category, streamId, categoryLocked: true } : { category };
    // When a pending charge posts, Plaid sends a new transaction that points at
    // the pending one. Updating that row keeps the person’s category and note.
    const match = existing.get(t.transaction_id) ?? (t.pending_transaction_id ? existing.get(t.pending_transaction_id) : undefined);
    if (match) {
      if (t.pending_transaction_id) adopted.add(t.pending_transaction_id);
      await db
        .update(transactions)
        .set({ ...txValues(t), accountId, plaidTransactionId: t.transaction_id, ...(match.categoryLocked ? {} : filed) })
        .where(and(eq(transactions.id, match.id), eq(transactions.userId, item.userId)));
    } else {
      inserts.push({ id: crypto.randomUUID(), userId: item.userId, accountId, plaidTransactionId: t.transaction_id, streamId: null, createdAt: now, ...filed, ...txValues(t) });
      existing.set(t.transaction_id, { id: inserts[inserts.length - 1].id, categoryLocked: Boolean(streamId) });
    }
  }
  for (let i = 0; i < inserts.length; i += 400) await db.insert(transactions).values(inserts.slice(i, i + 400)).onConflictDoNothing();

  const toRemove = removed.filter((id) => !adopted.has(id));
  for (let i = 0; i < toRemove.length; i += 500) {
    await db.delete(transactions).where(and(eq(transactions.userId, item.userId), inArray(transactions.plaidTransactionId, toRemove.slice(i, i + 500))));
  }
  return cursor ?? null;
}

async function syncHoldings(db: DB, userId: string, accessToken: string, accountMap: Map<string, string>, client: PlaidLike): Promise<void> {
  let data;
  try {
    data = (await call(() => client.investmentsHoldingsGet({ access_token: accessToken }))).data;
  } catch (error) {
    // Not every institution or Plaid plan supports investments; cash data still syncs.
    const code = plaidError(error).error_code;
    if (code && code !== "ITEM_LOGIN_REQUIRED") return;
    throw error;
  }
  const securities = new Map(data.securities.map((s) => [s.security_id, s]));
  const rows: (typeof holdings.$inferInsert)[] = [];
  for (const h of data.holdings) {
    const accountId = accountMap.get(h.account_id);
    if (!accountId) continue;
    const security = securities.get(h.security_id);
    rows.push({
      id: crypto.randomUUID(),
      userId,
      accountId,
      symbol: security?.ticker_symbol ?? null,
      name: security?.name ?? "Unnamed holding",
      assetClass: assetClassFor(security?.type),
      quantity: h.quantity,
      price: toCents(h.institution_price) ?? 0,
      value: toCents(h.institution_value) ?? 0,
      costBasis: toCents(h.cost_basis),
    });
  }
  const accountIds = [...new Set(data.accounts.map((a) => accountMap.get(a.account_id)).filter((id): id is string => Boolean(id)))];
  if (accountIds.length === 0) return;
  await db.delete(holdings).where(and(eq(holdings.userId, userId), inArray(holdings.accountId, accountIds)));
  for (let i = 0; i < rows.length; i += 400) await db.insert(holdings).values(rows.slice(i, i + 400));
}

async function syncLiabilities(db: DB, itemId: string, accessToken: string, client: PlaidLike): Promise<void> {
  let liabilities;
  try {
    liabilities = (await call(() => client.liabilitiesGet({ access_token: accessToken }))).data.liabilities;
  } catch (error) {
    const code = plaidError(error).error_code;
    if (code && code !== "ITEM_LOGIN_REQUIRED") return;
    throw error;
  }
  const updates: { plaidAccountId: string | null; due: string | null; minimum: number | null; apr: number | null }[] = [
    ...(liabilities.credit ?? []).map((c) => ({
      plaidAccountId: c.account_id,
      due: c.next_payment_due_date,
      minimum: toCents(c.minimum_payment_amount),
      apr: c.aprs.find((a) => String(a.apr_type) === "purchase_apr")?.apr_percentage ?? c.aprs[0]?.apr_percentage ?? null,
    })),
    ...(liabilities.student ?? []).map((s) => ({ plaidAccountId: s.account_id, due: s.next_payment_due_date, minimum: toCents(s.minimum_payment_amount), apr: s.interest_rate_percentage })),
    ...(liabilities.mortgage ?? []).map((m) => ({ plaidAccountId: m.account_id, due: m.next_payment_due_date, minimum: toCents(m.next_monthly_payment), apr: m.interest_rate.percentage })),
  ];
  for (const u of updates) {
    if (!u.plaidAccountId) continue;
    await db.update(accounts).set({ nextPaymentDueDate: u.due, minimumPayment: u.minimum, aprPercent: u.apr }).where(and(eq(accounts.itemId, itemId), eq(accounts.plaidAccountId, u.plaidAccountId)));
  }
}

/** Records today’s balance for every account the person has. */
export async function snapshotBalances(db: DB, userId: string, today: ISODate): Promise<void> {
  const rows = await db.select({ id: accounts.id, balance: accounts.balance }).from(accounts).where(eq(accounts.userId, userId));
  if (rows.length === 0) return;
  await db
    .insert(balanceSnapshots)
    .values(rows.map((a) => ({ userId, accountId: a.id, date: today, balance: a.balance })))
    .onConflictDoUpdate({ target: [balanceSnapshots.accountId, balanceSnapshots.date], set: { balance: sql`excluded.balance` } });
}

/**
 * Rebuilds past daily balances for newly linked accounts so charts don’t
 * start from nothing. Cash and card balances are walked backwards through
 * their transactions (accurate). Investments and loans have no transaction
 * trail here, so they’re held at today’s value (an estimate).
 */
async function backfillSnapshots(db: DB, userId: string, accountRows: (typeof accounts.$inferSelect)[], today: ISODate): Promise<void> {
  const rows: (typeof balanceSnapshots.$inferInsert)[] = [];
  let earliest = today;
  for (const account of accountRows) {
    if (account.type !== "depository" && account.type !== "credit") continue;
    const daily = await db
      .select({ date: transactions.date, total: sql<number>`sum(${transactions.amount})::float8` })
      .from(transactions)
      .where(and(eq(transactions.accountId, account.id), eq(transactions.pending, false)))
      .groupBy(transactions.date);
    const byDate = new Map(daily.map((d) => [d.date, Number(d.total)]));
    const first = daily.reduce((min, d) => (d.date < min ? d.date : min), today);
    if (first < earliest) earliest = first;
    let balance = account.balance;
    for (let date = today; date > first; ) {
      // Yesterday’s closing balance is today’s minus everything that happened today.
      balance -= byDate.get(date) ?? 0;
      date = addDays(date, -1);
      rows.push({ userId, accountId: account.id, date, balance });
    }
  }
  for (const account of accountRows) {
    if (account.type === "depository" || account.type === "credit" || earliest === today) continue;
    rows.push({ userId, accountId: account.id, date: earliest, balance: account.balance });
  }
  for (let i = 0; i < rows.length; i += 800) await db.insert(balanceSnapshots).values(rows.slice(i, i + 800)).onConflictDoNothing();
}

/* ---------- webhooks ---------- */

/** Plaid's signing keys, remembered for an hour at most, so a key Plaid retires stops being trusted soon after. `null` is a key id Plaid didn't recognise, remembered briefly. */
const keyCache = new Map<string, { jwk: JWK | null; until: number }>();
const KEY_TTL = 3_600_000;
const MISS_TTL = 5 * 60_000;
const MAX_KEYS = 100;
/**
 * Plaid is asked about key ids it hasn't told us about yet at most 3 times a minute for each sender, and
 * 30 times a minute in all. Plaid sends from a few addresses of its own, so made-up webhooks from
 * elsewhere can't use up its share.
 */
const LOOKUPS_EACH = 3;
const LOOKUPS_ALL = 30;
const lookups = new Map<string, number[]>();

function mayLookUp(from: string): boolean {
  const now = Date.now();
  let all = 0;
  for (const [sender, times] of lookups) {
    const recent = times.filter((at) => at > now - 60_000);
    if (recent.length === 0) lookups.delete(sender);
    else lookups.set(sender, recent);
    all += recent.length;
  }
  const mine = lookups.get(from) ?? [];
  if (mine.length >= LOOKUPS_EACH || all >= LOOKUPS_ALL) return false;
  lookups.set(from, [...mine, now]);
  return true;
}

async function signingKey(kid: string, from: string): Promise<JWK | null> {
  const hit = keyCache.get(kid);
  if (hit && hit.until > Date.now()) return hit.jwk;
  // Made-up key ids could otherwise send Plaid a request each, until Plaid starts refusing ours, real
  // webhooks included. Plaid uses one key for months, and sends a webhook again when one is turned away.
  if (!mayLookUp(from)) return null;
  let jwk: JWK | null = null;
  try {
    const response = await call(() => plaidClient().webhookVerificationKeyGet({ key_id: kid }));
    const key = response.data.key as unknown as JWK & { expired_at?: number | null };
    // A key Plaid has retired is no longer trusted.
    if (!key.expired_at) jwk = key;
  } catch (error) {
    // Only "no such key" (Plaid answers 400) is remembered. Plaid being unreachable, busy or
    // rate limiting us is not the same thing, and remembering it would turn real webhooks away.
    if (!(error instanceof PlaidFailure) || error.status !== 400) throw error;
  }
  if (keyCache.size >= MAX_KEYS) {
    // Ids Plaid didn't know go first, so a flood of made-up ones never pushes out the real key.
    for (const [id, entry] of keyCache) if (!entry.jwk || entry.until <= Date.now()) keyCache.delete(id);
    if (keyCache.size >= MAX_KEYS) keyCache.clear();
  }
  keyCache.set(kid, { jwk, until: Date.now() + (jwk ? KEY_TTL : MISS_TTL) });
  return jwk;
}

/**
 * Confirms a webhook really came from Plaid.
 * https://plaid.com/docs/api/webhooks/webhook-verification/
 */
export async function verifyWebhook(rawBody: string, signedJwt: string | null, from = "unknown"): Promise<boolean> {
  if (!signedJwt || signedJwt.length > 4000) return false;
  try {
    const header = decodeProtectedHeader(signedJwt);
    if (header.alg !== "ES256" || !header.kid || !/^[A-Za-z0-9_-]{1,64}$/.test(header.kid)) return false;
    const jwk = await signingKey(header.kid, from);
    if (!jwk) return false;
    const { payload } = await jwtVerify(signedJwt, await importJWK(jwk, "ES256"), { algorithms: ["ES256"], maxTokenAge: "5 min" });
    const claimed = Buffer.from(String(payload.request_body_sha256 ?? ""), "hex");
    const actual = Buffer.from(sha256(rawBody), "hex");
    return claimed.length === actual.length && timingSafeEqual(claimed, actual);
  } catch {
    return false;
  }
}

export async function handleWebhook(db: DB, body: { webhook_type?: string; webhook_code?: string; item_id?: string; error?: { error_message?: string } | null }): Promise<void> {
  if (!body.item_id) return;
  const [item] = await db.select({ id: items.id, userId: items.userId }).from(items).where(eq(items.plaidItemId, body.item_id)).limit(1);
  if (!item) return;

  const code = body.webhook_code ?? "";
  if (body.webhook_type === "ITEM") {
    if (code === "NEW_ACCOUNTS_AVAILABLE") {
      // A new account (a new vault, say): the person adds it to this same connection from Home or Accounts.
      await db.update(items).set({ newAccountsAt: new Date() }).where(eq(items.id, item.id));
    } else if (code === "ERROR" || code === "PENDING_EXPIRATION" || code === "PENDING_DISCONNECT") {
      await db.update(items).set({ status: "needs_reauth", error: body.error?.error_message ?? "Your bank needs you to sign in again." }).where(eq(items.id, item.id));
    } else if (code === "LOGIN_REPAIRED") {
      await syncItem(db, item.id);
    }
    return;
  }
  // TRANSACTIONS: SYNC_UPDATES_AVAILABLE, HOLDINGS / LIABILITIES: DEFAULT_UPDATE.
  if (["TRANSACTIONS", "HOLDINGS", "INVESTMENTS_TRANSACTIONS", "LIABILITIES"].includes(body.webhook_type ?? "")) {
    await syncItem(db, item.id);
    // Phone notifications: a followed bill just paid, or checking short for one coming up. (This already
    // runs after Plaid has had its answer, so nothing waits on it.)
    await afterSync(db, item.userId).catch((error) => console.error("Notifications failed:", describeError(error)));
  }
}
