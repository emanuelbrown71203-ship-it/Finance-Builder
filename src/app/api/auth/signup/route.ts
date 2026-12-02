import { z } from "zod";
import { isDemoMode, signupCode } from "@/lib/config";
import { signUp } from "@/server/auth";
import { getDb } from "@/db";
import { describeError } from "@/server/errors";
import { tellInviter } from "@/server/notifications";
import { BAD_INVITE, checkInvite } from "@/server/partners";
import { sameSecret } from "@/server/crypto";
import { HttpError, json, publicRoute } from "@/server/http";
import { limit, limitKey } from "@/server/rate-limit";

const Body = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(80),
  email: z.string().trim().email("Enter a valid email address.").max(200),
  password: z.string().min(10, "Use at least 10 characters.").max(200),
  code: z.string().trim().max(100).default(""),
  /** A partner invite from someone's Passbook (the link's token), instead of the invite code. */
  invite: z.string().trim().min(20).max(200).optional(),
});

/**
 * New accounts are by invitation. This is one household's app, on its owner's
 * bank-data account: a stranger who finds the address must not be able to
 * sign up. With no invite code set at all, sign-up is closed.
 */
export const POST = publicRoute(async (request) => {
  if (isDemoMode()) throw new HttpError(400, "Accounts are off while the app is showing sample data.");
  await limit(request, "signup", 8, 10 * 60_000);
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Check the form and try again.");
  const { invite, ...person } = parsed.data;
  const expected = signupCode();
  if (!expected && invite === undefined) throw new HttpError(403, "New accounts are closed.");
  // Every attempt, from every address together, is counted before the code or invite is looked at, in one
  // step, so a burst of guesses from many places can't all slip under the ceiling at once.
  // (One address alone can make 48 an hour, so it takes more than one to close sign-up for a while.)
  await limitKey("signup-attempt", "all", 60, 60 * 60_000);
  if (invite !== undefined) {
    // A partner invite: checked before anything else, so a bad one reveals nothing about existing accounts.
    if (!(await checkInvite(invite))) throw new HttpError(403, BAD_INVITE);
  } else if (!expected || !sameSecret(parsed.data.code, expected)) {
    // Checked before anything else, so nothing about existing accounts is revealed without it.
    throw new HttpError(403, "That invite code isn’t right.");
  }
  const result = await signUp({ ...person, invite });
  if (!result.ok) throw new HttpError(result.error === BAD_INVITE ? 403 : result.error.includes("already exists") ? 409 : 400, result.error);
  // Joined with an invite: the person who invited them hears about it (a note never holds up sign-up).
  if (invite !== undefined && result.userId) {
    try {
      await tellInviter(await getDb(), result.userId);
    } catch (error) {
      console.error("Couldn’t tell the inviter:", describeError(error));
    }
  }
  return json({ ok: true }, { headers: { "set-cookie": result.cookie } });
});
