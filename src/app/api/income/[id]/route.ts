import { z } from "zod";
import { lastTwelveMonths } from "@/lib/income";
import { readBody, withUser } from "@/server/http";
import { loadStream, removeStream, renameStream } from "@/server/streams";

/** One stream: its totals, year by year, who pays it and its deposits. */
export const GET = withUser<{ id: string }>(async (ctx, _request, { id }) => ({ today: ctx.today, months: lastTwelveMonths(ctx.today), stream: await loadStream(ctx, id) }), { view: true });

const Body = z.object({ name: z.string().min(1).max(80) });

export const PATCH = withUser<{ id: string }>(async (ctx, request, { id }) => renameStream(ctx, id, (await readBody(request, Body)).name));

/** Removes the stream. Its deposits stay as income, only without the label. Returns what Undo needs. */
export const DELETE = withUser<{ id: string }>(async (ctx, _request, { id }) => ({ undo: await removeStream(ctx, id) }));
