import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * The look-only view (a partner's Passbook) may reach only these. Every route file is walked, so a route
 * added later is closed to it by default; adding one here is a deliberate, reviewed choice.
 */
const READ = [
  "accounts GET",
  "budget GET",
  "categories GET",
  "debt GET",
  "events GET",
  "events/[id] GET",
  "game GET",
  "goals GET",
  "goals/[id] GET",
  "income GET",
  "income/[id] GET",
  "investments GET",
  "me GET",
  "names GET",
  "net-worth GET",
  "nickel GET",
  "nickel/ask GET",
  "overview GET",
  "recap GET",
  "recurring GET",
  "rules GET",
  "transactions GET",
];
/** Act on the person signed in (never on the partner's data), so they work in either view. */
const EITHER = ["partner GET", "partner PUT", "view PUT"];

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routeFiles(path) : name === "route.ts" ? [path] : [];
  });
}

describe("which routes the look-only view can reach", () => {
  it("is exactly the list: reads of the partner's Passbook, and switching back", async () => {
    const root = join(process.cwd(), "src/app/api");
    const found: { read: string[]; either: string[] } = { read: [], either: [] };
    for (const file of routeFiles(root)) {
      const route = relative(root, file).replace(/\/route\.ts$/, "");
      const mod = (await import(file)) as Record<string, unknown>;
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        const view = (mod[method] as { view?: unknown } | undefined)?.view;
        if (view === true) found.read.push(`${route} ${method}`);
        if (view === "any") found.either.push(`${route} ${method}`);
      }
    }
    expect(found.read.sort()).toEqual([...READ].sort());
    expect(found.either.sort()).toEqual([...EITHER].sort());
    // Only reads.
    expect(found.read.every((r) => r.endsWith(" GET"))).toBe(true);
  });
});
