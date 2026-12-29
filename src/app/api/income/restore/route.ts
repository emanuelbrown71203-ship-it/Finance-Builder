import { z } from "zod";
import { readBody, withUser } from "@/server/http";
import { labelUndoSchema, restoreLabels, restoreStream, streamUndoSchema } from "@/server/streams";

const Body = z
  .object({
    /** Undo of removing a stream. */
    stream: streamUndoSchema.optional(),
    /** Undo of labelling deposits. */
    labels: labelUndoSchema.optional(),
  })
  .refine((b) => !!b.stream !== !!b.labels, "Send one thing to undo.");

/** Undo for income streams: a removed stream comes back (under a new id), or deposits go back to how they were. */
export const POST = withUser(async (ctx, request) => {
  const body = await readBody(request, Body);
  if (body.stream) return { ok: true, stream: await restoreStream(ctx, body.stream) };
  if (body.labels) await restoreLabels(ctx, body.labels);
  return { ok: true };
});
