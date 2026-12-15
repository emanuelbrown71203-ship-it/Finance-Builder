"use client";

import { ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { category } from "@/lib/categories";
import { formatRelativeDay } from "@/lib/dates";
import { eventWhen, purchases } from "@/lib/events";
import { dollarsExact } from "@/lib/money";
import type { EventDetail, EventPayload, EventsPayload, EventView, TransactionsPayload } from "@/lib/types";
import { CategoryIcon } from "./category-icon";
import { SectionTabs } from "./nav";
import { nickelReact } from "./nickel/store";
import { PixelIcon } from "./pixel-icons";
import { Amount, TxList } from "./transactions";
import { Blocks, Button, Dialog, EmptyState, ErrorNote, Field, IconButton, Input, PageHeader, Sheet, SheetHeader, Skeleton, toast } from "./ui";
import { send, useApi } from "./use-api";

/*
 * Events and holidays ("DreamCon", "Christmas"): purchases tagged for one add up to what it cost.
 * A tag is only a label, so nothing here changes a budget.
 */

/** An event's total: what was spent, or what came back when only refunds are tagged. */
const cost = (total: number) => (total < 0 ? `${dollarsExact(-total)} back` : dollarsExact(total));
const summary = (e: EventView, today: string) => (e.count === 0 ? "Nothing tagged yet" : `${purchases(e.count)} · ${eventWhen(e.first, e.last, today)}`);

/** Names a new event, or renames one. */
function EventNameForm({ event, onDone, onCancel }: { event?: { id: string; name: string }; onDone: (made: { id: string; name: string }) => void; onCancel: () => void }) {
  const [name, setName] = useState(event?.name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const wanted = name.replace(/\s+/g, " ").trim();
    if (!wanted) return setError("Give it a name.");
    if (event && wanted === event.name) return onCancel();
    setSaving(true);
    setError(null);
    try {
      if (event) {
        const { previous } = await send<{ previous: string }>("PATCH", `/api/events/${event.id}`, { name: wanted });
        toast(`Renamed to ${wanted}`, { action: { label: "Undo", run: () => send("PATCH", `/api/events/${event.id}`, { name: previous }) } });
        onDone({ id: event.id, name: wanted });
      } else {
        onDone((await send<{ event: { id: string; name: string } }>("POST", "/api/events", { name: wanted })).event);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Try again.");
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <Field label="Name" hint={event ? undefined : "A trip, a convention, a holiday: anything you want one total for."}>
        {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoCapitalize="words" enterKeyHint="done" placeholder="DreamCon, Christmas…" autoFocus={!event} />}
      </Field>
      {error && <ErrorNote message={error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving}>
          {saving ? "Saving" : event ? "Save" : "Make event"}
        </Button>
      </div>
    </form>
  );
}

/** Every event, each with what it has cost. */
export function EventsList({ viewing }: { viewing: boolean }) {
  const router = useRouter();
  const { data, error, mutate } = useApi<EventsPayload>("/api/events");
  const [making, setMaking] = useState(false);
  const add = viewing ? undefined : (
    <Button size="sm" onClick={() => setMaking(true)}>
      <Plus size={16} aria-hidden /> New event
    </Button>
  );

  return (
    <>
      <PageHeader title="Spending" action={data && data.events.length > 0 ? add : undefined} />
      <SectionTabs />
      {error && !data ? (
        <ErrorNote message={error.message} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-48 rounded-sheet" />
      ) : data.events.length === 0 ? (
        <Sheet className="max-w-2xl">
          <EmptyState title="No events yet" action={add}>
            Tag the purchases that were for a trip, a convention or a holiday, like “DreamCon” or “Christmas”, and see what each one really cost. A tag is only a label: your budget stays the same.
          </EmptyState>
        </Sheet>
      ) : (
        <div className="max-w-2xl">
          <ul className="grid grid-cols-1 gap-3">
            {data.events.map((e) => (
              <li key={e.id}>
                {/* Two rows, so a long name and the amount never fight for the same line on a phone. */}
                <Link href={`/events?open=${e.id}`} className="edge block rounded-sheet bg-sheet p-4 shadow-card transition-colors hover:bg-sunk active:bg-sunk">
                  <span className="flex items-center gap-3">
                    <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--c-budget)] text-sheet">
                      <PixelIcon name="event" size={20} />
                    </span>
                    <span className="display line-clamp-2 min-w-0 flex-1 break-words text-[1.0625rem] leading-snug">{e.name}</span>
                    <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
                  </span>
                  <span className="mt-3 flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-small text-ink-3">{summary(e, data.today)}</span>
                    <span className="figure tabular shrink-0 text-[1.25rem]">{cost(e.total)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-4 px-1 text-small text-ink-3">A tag is only a label. Tagged purchases still count in their own category’s budget.</p>
        </div>
      )}
      <Dialog open={making} onClose={() => setMaking(false)} title="New event">
        {making && (
          <EventNameForm
            onCancel={() => setMaking(false)}
            onDone={(made) => {
              setMaking(false);
              // Straight into it, so purchases can be added right away.
              router.push(`/events?open=${made.id}`);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

/** One event: what it cost, where the money went, and every purchase tagged for it. */
export function EventScreen({ id, viewing }: { id: string; viewing: boolean }) {
  const router = useRouter();
  const { data, error, mutate } = useApi<EventPayload>(`/api/events/${id}`);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const back = { href: "/events", label: "Events" };
  // While another event's numbers are still on screen from before, wait for this one's.
  const event = data && data.event.id === id ? data.event : null;

  if (!event) {
    return (
      <>
        <PageHeader title="Event" back={back} />
        {error ? <ErrorNote message={error.message} onRetry={() => mutate()} /> : <Skeleton className="h-64 max-w-2xl rounded-sheet" />}
      </>
    );
  }

  const remove = async () => {
    setBusy(true);
    try {
      const { undo } = await send<{ undo: { transactionIds: string[] } }>("DELETE", `/api/events/${event.id}`);
      const kept = undo.transactionIds.length;
      router.replace("/events");
      toast(`Removed ${event.name}.${kept === 0 ? "" : kept === 1 ? " Its purchase is untouched." : ` Its ${kept} purchases are untouched.`}`, { action: { label: "Undo", run: () => send("POST", "/api/events/restore", { event: undo }) } });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn’t remove it. Try again.", { tone: "error" });
      setBusy(false);
    }
  };

  const top = Math.max(1, ...event.byCategory.map((c) => c.total));
  const addButton = viewing ? undefined : (
    <Button size="sm" onClick={() => setAdding(true)}>
      <Plus size={16} aria-hidden /> Add purchases
    </Button>
  );

  return (
    <>
      <PageHeader
        title={event.name}
        back={back}
        action={
          viewing ? undefined : (
            <IconButton label="Rename or remove" onClick={() => setEditing(true)}>
              <MoreHorizontal size={20} />
            </IconButton>
          )
        }
      />
      <div className="grid max-w-2xl grid-cols-1 gap-4">
        <section className="hero-card rounded-sheet p-5 sm:p-7">
          <p className="text-small font-semibold opacity-90">{summary(event, data!.today)}</p>
          <p className="figure hero-figure mt-3 text-[clamp(2.5rem,13vw,4.25rem)]">{dollarsExact(Math.abs(event.total))}</p>
          <h2 className="display mt-2 text-title">{event.total < 0 ? "came back" : "spent in all"}</h2>
          <p className="mt-2 opacity-95">Only a label: each purchase still counts in its own category’s budget.</p>
        </section>

        {event.byYear.length > 1 && (
          <Sheet>
            <SheetHeader title="Year by year" />
            <ul className="flex flex-col gap-2.5">
              {event.byYear.map((y) => (
                <li key={y.year} className="flex items-baseline justify-between gap-3">
                  <span>
                    <span className="font-bold">{y.year}</span>
                    <span className="text-small text-ink-3"> · {purchases(y.count)}</span>
                  </span>
                  <span className="tabular font-bold">{cost(y.total)}</span>
                </li>
              ))}
            </ul>
          </Sheet>
        )}

        {event.byCategory.length > 0 && (
          <Sheet>
            <SheetHeader title="Where it went" />
            <ul className="flex flex-col gap-3.5">
              {event.byCategory.map((c) => (
                <li key={c.category} className="flex items-center gap-3">
                  <CategoryIcon category={c.category} />
                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex items-baseline justify-between gap-3">
                      <span className="truncate font-bold">{category(c.category).label}</span>
                      <span className="tabular shrink-0">{cost(c.total)}</span>
                    </div>
                    <Blocks share={Math.max(0, c.total) / top} color="var(--accent)" label={`${category(c.category).label}: ${cost(c.total)}`} valueNow={Math.max(0, c.total)} valueMax={top} />
                  </div>
                </li>
              ))}
            </ul>
          </Sheet>
        )}

        <Sheet>
          <SheetHeader title="Purchases" action={event.count > 0 ? addButton : undefined} />
          {event.count === 0 ? (
            <EmptyState title="Nothing tagged yet" action={addButton}>
              Add the purchases that were for {event.name}. You can also tag one from its own screen: tap any purchase and pick the event.
            </EmptyState>
          ) : (
            <>
              <TxList transactions={event.transactions} today={data!.today} hideEvent />
              {event.count > event.transactions.length && <p className="mt-3 text-small text-ink-3">Showing the latest {event.transactions.length}. The total counts all {event.count}.</p>}
            </>
          )}
        </Sheet>
      </div>

      <Dialog open={adding} onClose={() => setAdding(false)} title={`Add to ${event.name}`}>
        {adding && <AddPurchases event={event} onClose={() => setAdding(false)} />}
      </Dialog>
      <Dialog open={editing} onClose={() => setEditing(false)} title={event.name}>
        {editing && (
          <div className="flex flex-col gap-5">
            <EventNameForm event={event} onCancel={() => setEditing(false)} onDone={() => setEditing(false)} />
            <div className="border-t border-line-soft pt-4">
              <Button variant="danger" size="sm" disabled={busy} onClick={remove}>
                Remove {event.name}
              </Button>
              <p className="mt-2 text-small text-ink-3">The purchases stay exactly as they are. Only the tag goes.</p>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}

const PAGE = 40;

/** Tick the purchases that were for this event: recent money out, or search for older ones. */
function AddPurchases({ event, onClose }: { event: EventDetail; onClose: () => void }) {
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const params = new URLSearchParams({ limit: String(limit), flow: "out" });
  if (q) params.set("q", q);
  const { data, error: loadError } = useApi<TransactionsPayload>(`/api/transactions?${params}`);
  // Ones already in this event have nothing to add; round-ups are spare change, not purchases.
  const rows = (data?.transactions ?? []).filter((t) => t.eventId !== event.id && !t.roundUp);

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };

  const add = async () => {
    setSaving(true);
    setError(null);
    try {
      const { tagged, undo } = await send<{ tagged: number; undo: unknown }>("POST", `/api/events/${event.id}/tag`, { ids: [...picked] });
      nickelReact({ type: "task", task: "tag", name: event.name });
      toast(`Added ${purchases(tagged).toLowerCase()} to ${event.name}`, { action: { label: "Undo", run: () => send("POST", "/api/events/restore", { tags: undo }) } });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t add them. Try again.");
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col">
      <div className="sticky top-0 z-10 -mx-5 flex flex-col gap-2 bg-sheet px-5 pb-3 sm:-mx-6 sm:px-6">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search purchases" aria-label="Search purchases" enterKeyHint="search" />
        <Button variant="primary" disabled={saving || picked.size === 0 || picked.size > 200} onClick={add} className="w-full">
          {saving ? "Adding" : picked.size === 0 ? "Tick the ones to add" : picked.size > 200 ? "Add up to 200 at a time" : `Add ${purchases(picked.size).toLowerCase()}`}
        </Button>
        {error && <ErrorNote message={error} />}
      </div>
      {loadError && !data ? (
        <ErrorNote message={loadError.message} />
      ) : !data ? (
        <Skeleton className="h-48" />
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-small text-ink-3">{q ? `Nothing matches “${q}”.` : "No purchases to add yet."}</p>
      ) : (
        <ul>
          {rows.map((t) => (
            <li key={t.id}>
              <label className="flex min-h-[56px] cursor-pointer items-center gap-3 rounded-2xl px-2 py-2 hover:bg-sunk">
                <input type="checkbox" checked={picked.has(t.id)} onChange={() => toggle(t.id)} className="size-5 shrink-0 accent-[var(--accent)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{t.name}</span>
                  <span className="block truncate text-small text-ink-3">
                    {formatRelativeDay(t.date, data.today)}, {category(t.category).label}
                    {t.eventName ? ` · in ${t.eventName} now` : ""}
                  </span>
                </span>
                <Amount cents={t.amount} neutral={t.category === "transfer"} />
              </label>
            </li>
          ))}
        </ul>
      )}
      {data?.hasMore && limit < 200 && (
        <Button size="sm" onClick={() => setLimit(Math.min(200, limit + PAGE))} className="mt-2 self-center">
          Show more
        </Button>
      )}
      {data?.hasMore && limit >= 200 && <p className="mt-3 text-center text-small text-ink-3">Search to find older ones.</p>}
    </div>
  );
}
