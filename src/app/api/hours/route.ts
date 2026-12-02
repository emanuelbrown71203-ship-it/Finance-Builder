import { z } from "zod";
import { readBody, withUser } from "@/server/http";
import { clearHours, setupHours, setWeekHours } from "@/server/mutations";

/*
 * Paychecks worked out from hours: a week's hours (PUT), the one-time setup or putting a cleared one back
 * (POST), and starting over (DELETE, which hands back what it removed so Undo can restore it). Every value
 * is checked again in the mutations; these shapes only keep junk out.
 */

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Hours = z.number().min(0).max(100);

const Week = z.object({ weekStart: Day, hours: Hours.nullable() });

const Setup = z.object({
  seriesKey: z.string().min(4).max(200),
  weekStartDay: z.union([z.literal(0), z.literal(1)]),
  gapDays: z.number().int().min(0).max(20),
  rates: z.array(z.object({ fromWeek: Day, cents: z.number().int().min(100).max(50_000) })).max(20),
  weeks: z.array(z.object({ weekStart: Day, hours: Hours })).max(60),
});

export const PUT = withUser(async (ctx, request) => {
  const { weekStart, hours } = await readBody(request, Week);
  return setWeekHours(ctx, weekStart, hours);
});

export const POST = withUser(async (ctx, request) => {
  await setupHours(ctx, await readBody(request, Setup));
  return { ok: true };
});

export const DELETE = withUser(async (ctx) => ({ removed: await clearHours(ctx) }));
