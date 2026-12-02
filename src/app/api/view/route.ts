import { z } from "zod";
import { readBody, withUser } from "@/server/http";
import { personOf, setViewing, viewablePartner } from "@/server/partners";
import { limitKey } from "@/server/rate-limit";

/**
 * Which Passbook this sign-in shows: the partner's (look only, while they share it) or the person's own.
 * Works from either, since it only changes the person's own sign-in.
 */
const Body = z.object({ partner: z.boolean() });

export const PUT = withUser(
  async (ctx, request) => {
    const { partner } = await readBody(request, Body);
    await limitKey("view-switch", personOf(ctx), 60, 3_600_000);
    if (!partner) {
      await setViewing(ctx, null);
      return { viewing: false };
    }
    const owner = await viewablePartner(ctx);
    await setViewing(ctx, owner ?? "nobody");
    return { viewing: true };
  },
  { view: "any" },
);
