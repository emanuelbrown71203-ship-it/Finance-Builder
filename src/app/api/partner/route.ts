import { z } from "zod";
import { readBody, withUser } from "@/server/http";
import { createInvite, partnerState, removePartner, setShareNotify, setShareOn } from "@/server/partners";

/*
 * The person's partner settings: who their partner is, whether they let them see their Passbook (look only),
 * whether their partner's notes come to their phone, inviting a partner, and removing one. Every change acts
 * on the person signed in, never on the Passbook they happen to be looking at.
 */

export const GET = withUser((ctx) => partnerState(ctx), { view: "any" });

/** My switch (turning it on needs a fresh "confirm it's you"), and whether my partner's notes reach me. */
const Change = z.object({ sharing: z.boolean().optional(), notify: z.boolean().optional() });

export const PUT = withUser(
  async (ctx, request) => {
    const { sharing, notify } = await readBody(request, Change);
    const previous = sharing === undefined ? null : (await setShareOn(ctx, sharing)).previous;
    if (notify !== undefined) await setShareNotify(ctx, notify);
    return { previous };
  },
  { view: "any" },
);

/** A one-time invite for a partner. Adds a way in, so it needs a fresh "confirm it's you". */
export const POST = withUser((ctx) => createInvite(ctx), { fresh: true });

/** Ends the partnership both ways. */
export const DELETE = withUser(async (ctx) => {
  await removePartner(ctx);
  return { ok: true };
});
