"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { EventScreen, EventsList } from "@/components/events";
import { Skeleton } from "@/components/ui";
import { useApi } from "@/components/use-api";
import type { Me } from "@/lib/types";

/** Events and holidays ("DreamCon", "Christmas"), and what each cost. One event opens in place: /events?open=<id>. */
export default function EventsPage() {
  // Reading the address bar suspends during prerender, so the screen sits behind a boundary.
  return (
    <Suspense fallback={<Skeleton className="h-96 rounded-sheet" />}>
      <Events />
    </Suspense>
  );
}

function Events() {
  const open = useSearchParams().get("open") ?? "";
  const { data: me } = useApi<Me>("/api/me");
  // Looking at a partner's Passbook: everything is there to read, nothing to change.
  const viewing = Boolean(me?.viewing);
  return /^e_[0-9a-f]{12}$/.test(open) ? <EventScreen key={open} id={open} viewing={viewing} /> : <EventsList viewing={viewing} />;
}
