import { z } from "zod";
import { isDemoMode } from "@/lib/config";
import { HttpError, publicRoute, readBody } from "@/server/http";
import { checkInvite } from "@/server/partners";
import { limit } from "@/server/rate-limit";

/**
 * Whether a partner invite can still be used, for the sign-up page: only "yes, from <first name>" or "no".
 * The token comes in the body (the link carries it after #, so it never reaches a server log). Limited per
 * address, so invites can't be guessed.
 */
const Body = z.object({ token: z.string().max(200) });

export const POST = publicRoute(async (request) => {
  if (isDemoMode()) throw new HttpError(400, "Accounts are off while the app is showing sample data.");
  await limit(request, "invite-check", 20, 10 * 60_000);
  const { token } = await readBody(request, Body);
  const invite = await checkInvite(token);
  return invite ? { valid: true, from: invite.from } : { valid: false };
});
