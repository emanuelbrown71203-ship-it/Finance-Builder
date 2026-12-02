import { withUser } from "@/server/http";
import { cancelInvite } from "@/server/partners";

/** Cancels an invite that hasn't been used. */
export const DELETE = withUser<{ id: string }>(async (ctx, _request, { id }) => {
  await cancelInvite(ctx, id.slice(0, 100));
  return { ok: true };
});
