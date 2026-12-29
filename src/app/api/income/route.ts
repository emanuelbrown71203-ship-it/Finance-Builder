import { z } from "zod";
import { readBody, withUser } from "@/server/http";
import { createStream, loadIncome } from "@/server/streams";

/** Income by stream: what each has brought in, the payers with no label yet, and other money in. */
export const GET = withUser(async (ctx) => loadIncome(ctx), { view: true });

const Body = z.object({ name: z.string().min(1).max(80) });

/** Makes a stream of income to label deposits with ("Job", "Content creation"). */
export const POST = withUser(async (ctx, request) => ({ stream: await createStream(ctx, (await readBody(request, Body)).name) }));
