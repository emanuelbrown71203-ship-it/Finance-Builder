"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { IncomeScreen, StreamScreen } from "@/components/income";
import { Skeleton } from "@/components/ui";
import { useApi } from "@/components/use-api";
import type { Me } from "@/lib/types";

/** Income by stream ("Job", "Content creation"), and what each has brought in. One stream opens in place: /income?open=<id>. */
export default function IncomePage() {
  // Reading the address bar suspends during prerender, so the screen sits behind a boundary.
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-sheet" />}>
      <Income />
    </Suspense>
  );
}

function Income() {
  const open = useSearchParams().get("open") ?? "";
  const { data: me } = useApi<Me>("/api/me");
  // Looking at a partner's Passbook: everything is there to read, nothing to change.
  const viewing = Boolean(me?.viewing);
  return /^s_[0-9a-f]{12}$/.test(open) ? <StreamScreen key={open} id={open} viewing={viewing} /> : <IncomeScreen viewing={viewing} />;
}
