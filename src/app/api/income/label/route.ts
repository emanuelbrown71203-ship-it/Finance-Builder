import { z } from "zod";
import { readBody, withUser } from "@/server/http";
import { labelIncome } from "@/server/streams";

const Body = z.object({
  transactionId: z.string().min(1).max(100),
  /** The stream to put it in, or null to take the label off. */
  streamId: z.string().regex(/^s_[0-9a-f]{12}$/).nullable(),
  /** Also every other deposit from the same payer, and the ones still to come. */
  every: z.boolean().default(false),
});

/** Says which stream of income a deposit belongs to. Returns how many were labelled and what Undo needs. */
export const POST = withUser(async (ctx, request) => {
  const body = await readBody(request, Body);
  return labelIncome(ctx, body.transactionId, body.streamId, body.every);
});
