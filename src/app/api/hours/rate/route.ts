import { z } from "zod";
import { readBody, withUser } from "@/server/http";
import { setPayRate } from "@/server/mutations";

/** The hourly rate from a work week on (null removes that week's rate, for Undo). */
const Body = z.object({
  fromWeek: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  cents: z.number().int().min(100).max(50_000).nullable(),
});

export const PUT = withUser(async (ctx, request) => {
  const { fromWeek, cents } = await readBody(request, Body);
  return setPayRate(ctx, cents, fromWeek);
});
