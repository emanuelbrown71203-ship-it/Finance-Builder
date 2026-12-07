import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { items } from "@/db/schema";
import { plaidConfig } from "@/lib/config";
import { HttpError, readBody, withUser } from "@/server/http";
import { assertCanLinkBank, claimBankSlot } from "@/server/partners";
import { clearNewAccounts, exchangePublicToken, syncItem } from "@/server/plaid";

const Body = z.object({
  publicToken: z.string().min(1),
  institution: z.object({ id: z.string().nullish(), name: z.string().nullish() }).default({}),
  /** Set when the person repaired an existing connection instead of adding one. */
  repairedInstitutionId: z.string().optional(),
  /** Set when the person chose which of that bank's accounts to include (a new account was waiting). */
  accounts: z.boolean().optional(),
});

export const POST = withUser(async (ctx, request) => {
  if (ctx.demo || !plaidConfig()) throw new HttpError(400, "Bank linking isn’t set up yet.");
  const body = await readBody(request, Body);
  // After a repair the existing access token keeps working; just sync again.
  if (body.repairedInstitutionId) {
    // The connection being repaired must belong to the person asking.
    const [own] = await ctx.db.select({ id: items.id }).from(items).where(and(eq(items.id, body.repairedInstitutionId), eq(items.userId, ctx.userId))).limit(1);
    if (!own) throw new HttpError(404, "That connection wasn’t found.");
  }
  // A new bank: counted before it is linked (an account made from an invite links at most three, ever).
  if (!body.repairedInstitutionId) {
    await assertCanLinkBank(ctx);
    await claimBankSlot(ctx);
  }
  const itemId = body.repairedInstitutionId ?? (await exchangePublicToken(ctx.db, ctx.userId, body.publicToken, body.institution));
  // Accounts chosen: Home stops pointing at a new one, and the sync reads the accounts again, removing any the
  // person unticked (Plaid no longer shares them).
  const accountsChosen = Boolean(body.repairedInstitutionId && body.accounts);
  if (accountsChosen) await clearNewAccounts(ctx.db, ctx.userId, itemId);
  await syncItem(ctx.db, itemId, undefined, undefined, { accountsChosen });
  return { ok: true };
});
