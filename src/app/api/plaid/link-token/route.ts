import { z } from "zod";
import { plaidConfig } from "@/lib/config";
import { HttpError, readBody, withUser } from "@/server/http";
import { assertCanLinkBank } from "@/server/partners";
import { addAccountsLinkToken, createLinkToken } from "@/server/plaid";

const Body = z.object({
  institutionId: z.string().optional(),
  /** Choose which of a linked bank's accounts to include (a new vault, say): the same connection, no new bank slot. */
  accounts: z.boolean().optional(),
});

export const POST = withUser(async (ctx, request) => {
  if (ctx.demo || !plaidConfig()) throw new HttpError(400, "Bank linking isn’t set up yet.");
  const body = await readBody(request, Body);
  if (body.accounts) {
    if (!body.institutionId) throw new HttpError(400, "Which bank?");
    return { linkToken: await addAccountsLinkToken(ctx.db, ctx.userId, body.institutionId) };
  }
  // A new bank (not fixing one): an account made from an invite links at most three.
  if (!body.institutionId) await assertCanLinkBank(ctx);
  return { linkToken: await createLinkToken(ctx.db, ctx.userId, body.institutionId) };
});
