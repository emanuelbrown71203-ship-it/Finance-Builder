import { z } from "zod";
import { MAX_TAGGED, restoreEvent, restoreTags } from "@/server/events";
import { readBody, withUser } from "@/server/http";

const EventId = z.string().regex(/^e_[0-9a-f]{12}$/);

const Body = z
  .object({
    /** Undo of removing an event. */
    event: z.object({ id: EventId, name: z.string().min(1).max(80), createdAt: z.string().max(40), transactionIds: z.array(z.string().max(100)).max(5_000) }).optional(),
    /** Undo of tagging many purchases. */
    tags: z.object({ eventId: EventId, rows: z.array(z.object({ id: z.string().max(100), was: EventId.nullable() })).max(MAX_TAGGED) }).optional(),
  })
  .refine((b) => !!b.event !== !!b.tags, "Send one thing to undo.");

/** Undo for the Events screen: a removed event comes back, or purchases go back to the tags they had. */
export const POST = withUser(async (ctx, request) => {
  const body = await readBody(request, Body);
  if (body.event) await restoreEvent(ctx, body.event);
  if (body.tags) await restoreTags(ctx, body.tags);
  return { ok: true };
});
