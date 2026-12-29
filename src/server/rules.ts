import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { categoryRules, incomeStreamRules } from "@/db/schema";

/** merchant → category for one person, for sorting new transactions as they arrive. */
export async function loadRules(db: DB, userId: string): Promise<Map<string, string>> {
  const rows = await db.select({ merchantKey: categoryRules.merchantKey, category: categoryRules.category }).from(categoryRules).where(eq(categoryRules.userId, userId));
  return new Map(rows.map((r) => [r.merchantKey, r.category]));
}

/** payer → income stream for one person: money in from a remembered payer arrives labelled, and filed as income. */
export async function loadStreamRules(db: DB, userId: string): Promise<Map<string, string>> {
  const rows = await db.select({ merchantKey: incomeStreamRules.merchantKey, streamId: incomeStreamRules.streamId }).from(incomeStreamRules).where(eq(incomeStreamRules.userId, userId));
  return new Map(rows.map((r) => [r.merchantKey, r.streamId]));
}
