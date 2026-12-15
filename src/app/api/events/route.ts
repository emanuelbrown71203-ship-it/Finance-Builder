import { z } from "zod";
import { createEvent, loadEvents } from "@/server/events";
import { readBody, withUser } from "@/server/http";

/** The person's events and holidays, each with what it has cost. */
export const GET = withUser(async (ctx) => ({ today: ctx.today, events: await loadEvents(ctx) }), { view: true });

const Body = z.object({ name: z.string().min(1).max(80) });

/** Makes an event to tag purchases with ("DreamCon", "Christmas"). */
export const POST = withUser(async (ctx, request) => ({ event: await createEvent(ctx, (await readBody(request, Body)).name) }));
