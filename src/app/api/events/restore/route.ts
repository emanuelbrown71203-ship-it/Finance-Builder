import { z } from "zod";
import { eventUndoSchema, restoreEvent, restoreTags, tagUndoSchema } from "@/server/events";
import { readBody, withUser } from "@/server/http";

const Body = z
  .object({
    /** Undo of removing an event. */
    event: eventUndoSchema.optional(),
    /** Undo of tagging many purchases. */
    tags: tagUndoSchema.optional(),
  })
  .refine((b) => !!b.event !== !!b.tags, "Send one thing to undo.");

/** Undo for the Events screen: a removed event comes back, or purchases go back to the tags they had. */
export const POST = withUser(async (ctx, request) => {
  const body = await readBody(request, Body);
  if (body.event) await restoreEvent(ctx, body.event);
  if (body.tags) await restoreTags(ctx, body.tags);
  return { ok: true };
});
