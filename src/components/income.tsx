"use client";

import { ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatShort, monthName, monthOf } from "@/lib/dates";
import { deposits, labelledMessage, type Payer } from "@/lib/income";
import { dollars, dollarsExact } from "@/lib/money";
import type { IncomePayload, StreamPayload } from "@/lib/types";
import { Columns } from "./charts";
import { nickelReact } from "./nickel/store";
import { PixelIcon } from "./pixel-icons";
import { TxList } from "./transactions";
import { Blocks, Button, Dialog, EmptyState, ErrorNote, Field, IconButton, Input, PageHeader, Sheet, SheetHeader, Skeleton, Tag, toast } from "./ui";
import { send, useApi } from "./use-api";

/*
 * Income streams: the owner's own names for where money comes from ("Job", "Content creation"). A deposit
 * put in one counts as income, a payer can be remembered so new deposits label themselves, and each stream
 * keeps a running total.
 */

type Named = { id: string; name: string };

/** Labels a deposit (or every one from its payer), cheers, and offers Undo. */
async function label(txId: string, payer: string, stream: Named | null, every: boolean) {
  const { labelled, undo } = await send<{ labelled: number; undo: unknown }>("POST", "/api/income/label", { transactionId: txId, streamId: stream?.id ?? null, every });
  if (stream) nickelReact({ type: "task", task: "stream", name: stream.name });
  toast(labelledMessage(stream, payer, every, labelled), { action: { label: "Undo", run: () => send("POST", "/api/income/restore", { labels: undo }) } });
}

/** Names a new stream, or renames one. */
function StreamNameForm({ stream, inside, onDone, onCancel }: { stream?: Named; /** Inside another form's sheet: no form of its own. */ inside?: boolean; onDone: (made: Named) => void; onCancel: () => void }) {
  const [name, setName] = useState(stream?.name ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const wanted = name.replace(/\s+/g, " ").trim();
    if (!wanted) return setError("Give it a name.");
    if (stream && wanted === stream.name) return onCancel();
    setSaving(true);
    setError(null);
    try {
      if (stream) {
        const { previous } = await send<{ previous: string }>("PATCH", `/api/income/${stream.id}`, { name: wanted });
        toast(`Renamed to ${wanted}`, { action: { label: "Undo", run: () => send("PATCH", `/api/income/${stream.id}`, { name: previous }) } });
        onDone({ id: stream.id, name: wanted });
      } else {
        onDone((await send<{ stream: Named }>("POST", "/api/income", { name: wanted })).stream);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Try again.");
      setSaving(false);
    }
  };

  const fields = (
    <>
      <Field label="Name" hint={stream ? undefined : "A job, a channel, a side gig: anything that pays you."}>
        {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoCapitalize="words" enterKeyHint="done" placeholder="Job, Content creation…" autoFocus={!stream} />}
      </Field>
      {error && <ErrorNote message={error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type={inside ? "button" : "submit"} onClick={inside ? () => void save() : undefined} disabled={saving}>
          {saving ? "Saving" : stream ? "Save" : "Make stream"}
        </Button>
      </div>
    </>
  );
  return inside ? (
    <div className="flex flex-col gap-4">{fields}</div>
  ) : (
    <form onSubmit={save} className="flex flex-col gap-4">
      {fields}
    </form>
  );
}

const StreamIcon = () => (
  <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-[var(--c-activity)] text-sheet">
    <PixelIcon name="income" size={20} />
  </span>
);

/** Twelve months of income as columns. Every other month is named, so the names fit on a phone. */
function Months({ months, values, label }: { months: string[]; values: number[]; label: string }) {
  return <Columns label={label} height={180} series={[{ name: "Came in", color: "var(--series-1)" }]} groups={months.map((m, i) => ({ key: m, label: (months.length - 1 - i) % 2 === 0 ? monthName(m).slice(0, 3) : "", values: [Math.max(0, values[i] ?? 0)] }))} />;
}

/** One tap puts every deposit from a payer in a stream. */
function PickStream({ payer, streams, onClose }: { payer: Payer; streams: Named[]; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(streams.length === 0);
  const [error, setError] = useState<string | null>(null);
  // A name with nothing to go by (only numbers) can't be remembered: that deposit is labelled alone.
  const every = payer.key !== "";

  const pick = async (stream: Named) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await label(payer.txId, payer.name, stream, every);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Try again.");
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-small text-ink-2">
        {every ? `Every deposit from ${payer.name} goes in the stream you pick, and new ones will on their own.` : "This deposit goes in the stream you pick."} You can Undo straight after.
      </p>
      {making ? (
        <div className="rounded-control border border-line-soft p-3">
          <p className="mb-2 font-bold">New stream</p>
          <StreamNameForm inside onCancel={() => (streams.length === 0 ? onClose() : setMaking(false))} onDone={(made) => void pick(made)} />
        </div>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {streams.map((s) => (
              <li key={s.id}>
                <button type="button" disabled={busy} onClick={() => pick(s)} className="edge flex min-h-[56px] w-full items-center gap-3 rounded-[14px] bg-sheet px-3 py-2 text-left font-bold shadow-card active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:opacity-50">
                  <StreamIcon />
                  <span className="min-w-0 flex-1 break-words">{s.name}</span>
                </button>
              </li>
            ))}
          </ul>
          <Button size="sm" onClick={() => setMaking(true)} className="self-start">
            <Plus size={16} aria-hidden /> New stream
          </Button>
        </>
      )}
      {error && <ErrorNote message={error} />}
    </div>
  );
}

/** Income, stream by stream: what each has brought in, who still has no label, and other money in. */
export function IncomeScreen({ viewing }: { viewing: boolean }) {
  const { data, error, mutate } = useApi<IncomePayload>("/api/income");
  const [making, setMaking] = useState(false);
  const [payer, setPayer] = useState<Payer | null>(null);
  const add = viewing ? undefined : (
    <Button size="sm" onClick={() => setMaking(true)}>
      <Plus size={16} aria-hidden /> New stream
    </Button>
  );

  if (!data) {
    return (
      <>
        <PageHeader title="Income" />
        {error ? <ErrorNote message={error.message} onRetry={() => mutate()} /> : <Skeleton className="h-96 max-w-2xl rounded-sheet" />}
      </>
    );
  }

  const year = data.today.slice(0, 4);
  const nothing = data.total.count === 0 && data.streams.length === 0 && data.other.length === 0;
  const top = Math.max(1, ...data.streams.map((s) => s.year));

  return (
    <>
      <PageHeader title="Income" action={data.streams.length > 0 ? add : undefined} />
      {nothing ? (
        <Sheet className="max-w-2xl">
          <EmptyState title="No income yet" action={add}>
            When money comes in, name where it’s from, like “Job” or “Content creation”, and see what each one brings in.
          </EmptyState>
        </Sheet>
      ) : (
        <div className="grid max-w-2xl grid-cols-1 gap-4">
          <section className="hero-card rounded-sheet p-5 sm:p-7">
            <p className="text-small font-semibold opacity-90">Money you’ve made in {year}</p>
            <p className="figure hero-figure mt-3 text-[clamp(2.25rem,12vw,4.25rem)]">{dollars(data.total.year)}</p>
            <h2 className="display mt-2 text-title">so far this year</h2>
            <p className="mt-2 opacity-95">
              {data.total.month > 0 ? `${dollarsExact(data.total.month)} of it in ${monthName(monthOf(data.today))}` : `Nothing yet in ${monthName(monthOf(data.today))}`}
              {data.total.lastYear > 0 ? `. Last year: ${dollars(data.total.lastYear)}` : ""}.
            </p>
          </section>

          {data.streams.length === 0 ? (
            <Sheet>
              <EmptyState title="Name where your money comes from" action={add}>
                Make a stream for each way you earn, like “Job” or “Content creation”. Passbook keeps a running total for each, and files new deposits on its own once it knows who pays you.
              </EmptyState>
            </Sheet>
          ) : (
            <section aria-label="Your streams">
              <div className="mb-2 flex items-baseline justify-between px-1">
                <h2 className="display text-[1.0625rem]">Your streams</h2>
                <span className="text-small text-ink-3">This year</span>
              </div>
              <ul className="grid grid-cols-1 gap-3">
                {data.streams.map((s) => (
                  <li key={s.id}>
                    <Link href={`/income?open=${s.id}`} className="edge block rounded-sheet bg-sheet p-4 shadow-card transition-colors hover:bg-sunk active:bg-sunk">
                      <span className="flex items-center gap-3">
                        <StreamIcon />
                        <span className="display line-clamp-2 min-w-0 flex-1 break-words text-[1.0625rem] leading-snug">{s.name}</span>
                        <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
                      </span>
                      <span className="mt-3 flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate text-small text-ink-3">{s.count === 0 ? "Nothing in it yet" : s.month > 0 ? `${dollarsExact(s.month)} this month` : `Last on ${formatShort(s.last!)}`}</span>
                        <span className="figure tabular shrink-0 text-[1.25rem]">{dollars(s.year)}</span>
                      </span>
                      <span className="mt-2.5 block">
                        <Blocks share={s.year / top} color="var(--c-activity)" label={`${s.name}: ${dollars(s.year)} this year`} valueNow={s.year} valueMax={top} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {data.unlabelled.payers.length > 0 && (
            <Sheet>
              <SheetHeader title="No stream yet" hint={viewing ? "Income that hasn’t been given a stream." : "Income that hasn’t been given a stream. Tap one to say where it’s from."} />
              <ul>
                {data.unlabelled.payers.map((p) => (
                  <li key={p.key || p.txId}>
                    <button type="button" disabled={viewing} onClick={() => setPayer(p)} className="flex min-h-[60px] w-full items-center gap-3 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-sunk active:bg-sunk disabled:hover:bg-transparent">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-bold">{p.name}</span>
                        <span className="block truncate text-small text-ink-3">
                          {deposits(p.count)} · last {formatShort(p.last)}
                        </span>
                      </span>
                      <span className="tabular shrink-0 font-medium text-good">{dollarsExact(p.total)}</span>
                      {!viewing && <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />}
                    </button>
                  </li>
                ))}
              </ul>
            </Sheet>
          )}

          {data.total.count > 0 && (
            <Sheet>
              <SheetHeader title="Month by month" hint="Everything counted as income, the last twelve months." />
              <Months months={data.months} values={data.total.months} label="Income in each of the last twelve months" />
            </Sheet>
          )}

          {data.other.length > 0 && (
            <Sheet>
              <SheetHeader title="Other money in" hint={viewing ? "Money that came in lately but isn’t counted as income, like a refund." : "Money that came in lately but isn’t counted as income, like a refund. If one was really pay, tap it and pick its income stream."} />
              <TxList transactions={data.other} today={data.today} />
            </Sheet>
          )}
        </div>
      )}

      <Dialog open={making} onClose={() => setMaking(false)} title="New stream">
        {making && (
          <StreamNameForm
            onCancel={() => setMaking(false)}
            onDone={(made) => {
              setMaking(false);
              toast(data.unlabelled.payers.length > 0 ? `Made ${made.name}. Tap who pays it under “No stream yet”.` : `Made ${made.name}. Open a deposit and pick it under Income stream.`);
            }}
          />
        )}
      </Dialog>
      <Dialog open={payer !== null} onClose={() => setPayer(null)} title={payer ? `Where is ${payer.name} from?` : ""}>
        {payer && <PickStream key={payer.txId} payer={payer} streams={data.streams} onClose={() => setPayer(null)} />}
      </Dialog>
    </>
  );
}

/** One stream: what it has brought in, month by month and year by year, who pays it, and its deposits. */
export function StreamScreen({ id, viewing }: { id: string; viewing: boolean }) {
  const router = useRouter();
  const { data, error, mutate } = useApi<StreamPayload>(`/api/income/${id}`);
  const [editing, setEditing] = useState(false);
  const [payer, setPayer] = useState<(Payer & { remembered: boolean }) | null>(null);
  const [busy, setBusy] = useState(false);
  const back = { href: "/income", label: "Income" };
  // While another stream's numbers are still on screen from before, wait for this one's.
  const stream = data && data.stream.id === id ? data.stream : null;

  if (!stream) {
    return (
      <>
        <PageHeader title="Income stream" back={back} />
        {error ? <ErrorNote message={error.message} onRetry={() => mutate()} /> : <Skeleton className="h-64 max-w-2xl rounded-sheet" />}
      </>
    );
  }

  const remove = async () => {
    setBusy(true);
    try {
      const { undo } = await send<{ undo: { transactionIds: string[] } }>("DELETE", `/api/income/${stream.id}`);
      router.replace("/income");
      toast(`Removed ${stream.name}.${undo.transactionIds.length === 0 ? "" : " Its deposits still count as income."}`, { action: { label: "Undo", run: () => send("POST", "/api/income/restore", { stream: undo }) } });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn’t remove it. Try again.", { tone: "error" });
      setBusy(false);
    }
  };

  /** Starts or stops adding every deposit from a payer to this stream. */
  const setPayerRule = async (p: Payer & { remembered: boolean }, on: boolean) => {
    setBusy(true);
    try {
      await label(p.txId, p.name, on ? stream : null, true);
      setPayer(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn’t save. Try again.", { tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const also = [stream.lastYear > 0 ? `${dollars(stream.lastYear)} last year` : "", stream.all > stream.year + stream.lastYear ? `${dollars(stream.all)} in all` : ""].filter(Boolean);

  return (
    <>
      <PageHeader
        title={stream.name}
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
          <p className="text-small font-semibold opacity-90">{stream.count === 0 ? "Nothing in it yet" : `${deposits(stream.count)} · last ${formatShort(stream.last!)}`}</p>
          <p className="figure hero-figure mt-3 text-[clamp(2.25rem,12vw,4.25rem)]">{dollars(stream.year)}</p>
          <h2 className="display mt-2 text-title">this year</h2>
          <p className="mt-2 opacity-95">
            {stream.month > 0 ? `${dollarsExact(stream.month)} in ${monthName(monthOf(data!.today))}` : `Nothing yet in ${monthName(monthOf(data!.today))}`}
            {also.length > 0 ? ` · ${also.join(" · ")}` : ""}
          </p>
        </section>

        {stream.count === 0 ? (
          <Sheet>
            <EmptyState title="Nothing in it yet">
              Open any deposit and pick {stream.name} under Income stream, or go back and tap who pays it under “No stream yet”.
            </EmptyState>
          </Sheet>
        ) : (
          <>
            <Sheet>
              <SheetHeader title="Month by month" />
              <Months months={data!.months} values={stream.months} label={`${stream.name} in each of the last twelve months`} />
            </Sheet>

            {stream.byYear.length > 1 && (
              <Sheet>
                <SheetHeader title="Year by year" />
                <ul className="flex flex-col gap-2.5">
                  {stream.byYear.map((y) => (
                    <li key={y.year} className="flex items-baseline justify-between gap-3">
                      <span>
                        <span className="font-bold">{y.year}</span>
                        <span className="text-small text-ink-3"> · {deposits(y.count).toLowerCase()}</span>
                      </span>
                      <span className="tabular font-bold">{dollarsExact(y.total)}</span>
                    </li>
                  ))}
                </ul>
              </Sheet>
            )}

            <Sheet>
              <SheetHeader title="Who pays it" />
              <ul>
                {stream.from.map((p) => (
                  <li key={p.key || p.txId}>
                    <button type="button" disabled={viewing || p.key === ""} onClick={() => setPayer(p)} className="flex min-h-[60px] w-full items-center gap-3 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-sunk active:bg-sunk disabled:hover:bg-transparent">
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-bold">{p.name}</span>
                          {p.remembered && <Tag tone="mint">Automatic</Tag>}
                        </span>
                        <span className="block truncate text-small text-ink-3">
                          {deposits(p.count)} · last {formatShort(p.last)}
                        </span>
                      </span>
                      <span className="tabular shrink-0 font-medium">{dollarsExact(p.total)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Sheet>

            <Sheet>
              <SheetHeader title="Deposits" />
              <TxList transactions={stream.transactions} today={data!.today} hideStream />
              {stream.count > stream.transactions.length && <p className="mt-3 text-small text-ink-3">Showing the latest {stream.transactions.length}. The totals count all {stream.count}.</p>}
            </Sheet>
          </>
        )}
      </div>

      <Dialog open={payer !== null} onClose={() => setPayer(null)} title={payer?.name ?? ""}>
        {payer && (
          <div className="flex flex-col gap-4">
            <p className="text-ink-2">{payer.remembered ? `New deposits from ${payer.name} go in ${stream.name} on their own.` : `These were added one at a time. New deposits from ${payer.name} aren’t added on their own.`}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button onClick={() => setPayer(null)}>Close</Button>
              {payer.remembered ? (
                <Button variant="danger" disabled={busy} onClick={() => setPayerRule(payer, false)}>
                  Stop adding {payer.name}
                </Button>
              ) : (
                <Button variant="primary" disabled={busy} onClick={() => setPayerRule(payer, true)}>
                  Add every one from now on
                </Button>
              )}
            </div>
            {payer.remembered && <p className="text-small text-ink-3">Its deposits come out of {stream.name} and stay counted as income. You can Undo straight after.</p>}
          </div>
        )}
      </Dialog>
      <Dialog open={editing} onClose={() => setEditing(false)} title={stream.name}>
        {editing && (
          <div className="flex flex-col gap-5">
            <StreamNameForm stream={stream} onCancel={() => setEditing(false)} onDone={() => setEditing(false)} />
            <div className="border-t border-line-soft pt-4">
              <Button variant="danger" size="sm" disabled={busy} onClick={remove}>
                Remove {stream.name}
              </Button>
              <p className="mt-2 text-small text-ink-3">Its deposits stay counted as income. Only the label goes.</p>
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
