import { z } from "zod";
import { MAX_TAGGED, tagTransactions } from "@/server/events";
import { readBody, withUser } from "@/server/http";

const Body = z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_TAGGED) });

/** Tags many purchases with this event at once. Returns what Undo needs. */
export const POST = withUser<{ id: string }>(async (ctx, request, { id }) => tagTransactions(ctx, id, (await readBody(request, Body)).ids));
