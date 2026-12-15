import { z } from "zod";
import { loadEvent, removeEvent, renameEvent } from "@/server/events";
import { readBody, withUser } from "@/server/http";

/** One event: its total, the split by category and year, and its purchases. */
export const GET = withUser<{ id: string }>(async (ctx, _request, { id }) => ({ today: ctx.today, event: await loadEvent(ctx, id) }), { view: true });

const Body = z.object({ name: z.string().min(1).max(80) });

export const PATCH = withUser<{ id: string }>(async (ctx, request, { id }) => renameEvent(ctx, id, (await readBody(request, Body)).name));

/** Removes the event. Its purchases stay, only without the tag. Returns what Undo needs. */
export const DELETE = withUser<{ id: string }>(async (ctx, _request, { id }) => ({ undo: await removeEvent(ctx, id) }));
