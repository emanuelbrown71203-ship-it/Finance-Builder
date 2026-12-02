"use client";

import { Clock } from "lucide-react";
import { useState } from "react";
import { addDays, formatShort, weekday, type ISODate } from "@/lib/dates";
import {
  parseHours,
  payWeeks,
  periodEndChoices,
  rateWeekChoices,
  type PaySetup,
  type WeekStartDay,
} from "@/lib/finance/paycheck-hours";
import { dollars, dollarsExact, parseDollarsToCents } from "@/lib/money";
import type { HoursPayload } from "@/lib/types";
import {
  Button,
  Field,
  Fold,
  Input,
  MoneyInput,
  Segmented,
  Select,
  cx,
  toast,
} from "./ui";
import { send } from "./use-api";

/*
 * Paychecks worked out from hours, in the Paychecks sheet. Once: which day the work week starts, which two
 * weeks a paycheck pays for, the hourly rate (optional) and the hours behind the last few paychecks. Then,
 * each week: that week's hours, and the coming paycheck updates. Every change has Undo.
 */

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayName = (d: ISODate) => `${DAYS[weekday(d)]}, ${formatShort(d)}`;
/** "Nov 8 – 14", or "Nov 29 – Dec 5" across months. */
export function weekRange(weekStart: ISODate): string {
  const end = addDays(weekStart, 6);
  return end.slice(5, 7) === weekStart.slice(5, 7)
    ? `${formatShort(weekStart)} – ${Number(end.slice(8))}`
    : `${formatShort(weekStart)} – ${formatShort(end)}`;
}
const hoursText = (h: number) =>
  `${Number.isInteger(h) ? h : h.toFixed(2).replace(/0$/, "")} h`;

/** How sure the estimate is, in a line. */
export function sureLine(points: number, within: number | null): string {
  if (points < 2 || within === null)
    return "Rough until a few more paychecks come in.";
  return within < 100
    ? `Usually within a dollar of what lands`
    : `Usually within ${dollars(within)} of what lands`;
}

/** One week's box: saves when you leave it or press return, with Undo. */
function WeekBox({
  weekStart,
  hours,
  usual,
  label,
}: {
  weekStart: ISODate;
  hours: number | null;
  usual: number | null;
  label: string;
}) {
  const [value, setValue] = useState(hours === null ? "" : String(hours));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const text = value.trim();
    const next = text === "" ? null : parseHours(text);
    if (text !== "" && next === null)
      return setError("Hours from 0 to 100, like 34.5.");
    setError(null);
    if (next === hours) return;
    setBusy(true);
    try {
      const { previous } = await send<{ previous: number | null }>(
        "PUT",
        "/api/hours",
        { weekStart, hours: next },
      );
      toast(
        next === null
          ? `Cleared the week of ${formatShort(weekStart)}`
          : `${hoursText(next)} for the week of ${formatShort(weekStart)}`,
        {
          action: {
            label: "Undo",
            run: () =>
              send("PUT", "/api/hours", { weekStart, hours: previous }),
          },
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="py-2">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="block font-bold">{weekRange(weekStart)}</span>
          <span className="block text-small text-ink-3">{label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="w-24 shrink-0">
            <Input
              aria-label={`Hours, week of ${formatShort(weekStart)}`}
              inputMode="decimal"
              enterKeyHint="done"
              className="tabular text-right"
              placeholder={usual === null ? "Hours" : String(usual)}
              value={value}
              disabled={busy}
              onChange={(e) => setValue(e.target.value)}
              onBlur={() => void save()}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
          </span>
          <span className="text-small font-bold text-ink-3">h</span>
        </span>
      </div>
      {error && <p className="mt-1 text-small text-bad">{error}</p>}
    </li>
  );
}

/** The hourly rate, and changing it from this week on (with Undo). */
function RateRow({ hours, today }: { hours: HoursPayload; today: ISODate }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(
    hours.rate ? String(hours.rate.cents / 100) : "",
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A raise is often noticed only once a bigger paycheck lands, so it can start a few weeks back.
  const choices = rateWeekChoices(today, hours.setup!.weekStartDay);
  const [fromWeek, setFromWeek] = useState(choices[0]);

  const save = async () => {
    const cents = parseDollarsToCents(value);
    if (cents === null || cents < 100 || cents > 50_000)
      return setError("An hourly rate from $1 to $500, like 17.50.");
    setBusy(true);
    setError(null);
    try {
      const { previous } = await send<{ previous: number | null }>(
        "PUT",
        "/api/hours/rate",
        { fromWeek, cents },
      );
      toast(
        `${dollarsExact(cents)} an hour from the week of ${formatShort(fromWeek)}`,
        {
          action: {
            label: "Undo",
            run: () =>
              send("PUT", "/api/hours/rate", { fromWeek, cents: previous }),
          },
        },
      );
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <div className="flex min-h-12 items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block font-bold">
            {hours.rate
              ? `${dollarsExact(hours.rate.cents)} an hour`
              : "No hourly rate"}
          </span>
          <span className="block text-small text-ink-3">
            {hours.rate
              ? "Counts overtime past 40 hours a week."
              : "Optional: with it, overtime and raises are counted."}
          </span>
        </span>
        <Button size="sm" onClick={() => setEditing(true)}>
          {hours.rate ? "Change" : "Add"}
        </Button>
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="Hourly rate" error={error}>
        {(id) => (
          <MoneyInput
            id={id}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="17.50"
          />
        )}
      </Field>
      <Field
        label="Starting"
        hint="Earlier weeks keep the rate they had. Got a raise a while ago? Pick the week it started."
      >
        {(id) => (
          <Select
            id={id}
            value={fromWeek}
            onChange={(e) => setFromWeek(e.target.value)}
          >
            {choices.map((w, i) => (
              <option key={w} value={w}>
                {i === 0
                  ? `This week (${weekRange(w)})`
                  : i === 1
                    ? `Last week (${weekRange(w)})`
                    : `The week of ${weekRange(w)}`}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="flex gap-2">
        <Button variant="primary" type="submit" disabled={busy}>
          Save
        </Button>
        <Button variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Once it's set up: the weeks to fill in, earlier weeks, the rate, how sure it is, and starting over. */
function HoursList({ hours, today }: { hours: HoursPayload; today: ISODate }) {
  const [busy, setBusy] = useState(false);
  const startOver = async () => {
    setBusy(true);
    try {
      const { removed } = await send<{ removed: unknown }>(
        "DELETE",
        "/api/hours",
      );
      toast("Paychecks are back to the usual", {
        action: removed
          ? { label: "Undo", run: () => send("POST", "/api/hours", removed) }
          : undefined,
      });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn’t do that. Try again.", {
        tone: "error",
      });
    } finally {
      setBusy(false);
    }
  };
  const byPayday = new Map<ISODate, HoursPayload["earlier"]>();
  for (const w of hours.earlier)
    byPayday.set(w.payday, [...(byPayday.get(w.payday) ?? []), w]);

  return (
    <section className="mb-4 rounded-2xl border border-line-soft p-3">
      <h3 className="flex items-center gap-2 font-bold">
        <Clock size={17} aria-hidden /> Your hours
      </h3>
      <p className="mt-0.5 text-small text-ink-3">
        Put in each week’s hours when it ends
        {hours.usual !== null
          ? `. A week not in yet counts as your usual ${hoursText(hours.usual)}`
          : ""}
        .
      </p>
      {hours.weeks.length > 0 ? (
        <ul className="mt-1 divide-y divide-line-soft">
          {hours.weeks.map((w) => (
            <WeekBox
              key={`${w.weekStart}|${w.hours}`}
              weekStart={w.weekStart}
              hours={w.hours}
              usual={hours.usual}
              label={`For your ${formatShort(w.payday)} paycheck`}
            />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-small text-ink-2">
          The weeks for your next paycheck show here once they start.
        </p>
      )}
      {hours.model && (
        <p className="mt-2 text-small text-ink-3">{`Learned from ${hours.model.points} ${hours.model.points === 1 ? "paycheck" : "paychecks"}. ${sureLine(hours.model.points, hours.model.within)}.`}</p>
      )}
      {byPayday.size > 0 && (
        <Fold
          title="Earlier weeks"
          summary="What it learns from"
          className="mt-2"
        >
          <p className="text-small text-ink-3">
            The hours behind paychecks that came in. Fill in or fix any, and the
            estimate learns from them.
          </p>
          {[...byPayday].map(([payday, weeks]) => (
            <div key={payday} className="mt-2">
              <p className="text-small font-bold text-ink-2">
                {formatShort(payday)} paycheck
              </p>
              <ul className="divide-y divide-line-soft">
                {weeks.map((w) => (
                  <WeekBox
                    key={`${w.weekStart}|${w.hours}`}
                    weekStart={w.weekStart}
                    hours={w.hours}
                    usual={null}
                    label={w.hours === null ? "Not in yet" : "In"}
                  />
                ))}
              </ul>
            </div>
          ))}
        </Fold>
      )}
      <div className="mt-3 border-t border-line-soft pt-2">
        <RateRow
          key={
            hours.rate ? `${hours.rate.fromWeek}|${hours.rate.cents}` : "none"
          }
          hours={hours}
          today={today}
        />
      </div>
      <div className="mt-2 flex justify-end">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void startOver()}
        >
          Start over
        </Button>
      </div>
    </section>
  );
}

type Step = "intro" | "week" | "period" | "rate" | "hours";

/** The one-time setup, a step at a time. */
function HoursSetup({
  candidate,
}: {
  candidate: NonNullable<HoursPayload["candidate"]>;
}) {
  const latest = candidate.paychecks[0];
  const [step, setStep] = useState<Step>("intro");
  const [day, setDay] = useState<WeekStartDay>(0);
  const [end, setEnd] = useState<ISODate | null>(null);
  const [rate, setRate] = useState("");
  const [hours, setHours] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ends = periodEndChoices(latest.date, day);
  const chosenEnd = end && ends.includes(end) ? end : ends[0];
  const setup: PaySetup = {
    seriesKey: candidate.seriesKey,
    weekStartDay: day,
    gapDays: Math.round(
      (Date.parse(latest.date) - Date.parse(chosenEnd)) / 86_400_000,
    ),
  };
  const paychecks = candidate.paychecks.map((p) => ({
    ...p,
    weeks: payWeeks(p.date, setup),
  }));

  const finish = async () => {
    setError(null);
    const weeks: { weekStart: ISODate; hours: number }[] = [];
    for (const p of paychecks) {
      for (const w of p.weeks) {
        const text = (hours[w] ?? "").trim();
        if (text === "") continue;
        const h = parseHours(text);
        if (h === null)
          return setError(
            `Hours from 0 to 100 for the week of ${formatShort(w)}, like 34.5.`,
          );
        if (!weeks.some((x) => x.weekStart === w))
          weeks.push({ weekStart: w, hours: h });
      }
    }
    if (
      !paychecks.some((p) =>
        p.weeks.every((w) => weeks.some((x) => x.weekStart === w)),
      )
    )
      return setError("Fill in both weeks of at least one paycheck.");
    const cents = rate.trim() === "" ? null : parseDollarsToCents(rate);
    if (cents !== null && (cents < 100 || cents > 50_000))
      return setError("An hourly rate from $1 to $500, like 17.50.");
    const oldest = paychecks[paychecks.length - 1].weeks[0];
    setBusy(true);
    try {
      await send("POST", "/api/hours", {
        ...setup,
        rates: cents === null ? [] : [{ fromWeek: oldest, cents }],
        weeks,
      });
      toast("Your coming paychecks now come from your hours");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t save. Try again.");
      setBusy(false);
    }
  };

  const nav = (back: Step | null, next: Step | "finish", label = "Next") => (
    <div className="mt-3 flex gap-2">
      <Button
        variant="primary"
        disabled={busy}
        onClick={() => (next === "finish" ? void finish() : setStep(next))}
      >
        {label}
      </Button>
      {back && (
        <Button variant="ghost" onClick={() => setStep(back)}>
          Back
        </Button>
      )}
    </div>
  );

  return (
    <section className="mb-4 rounded-2xl border border-line-soft p-3">
      {step === "intro" && (
        <>
          <h3 className="flex items-center gap-2 font-bold">
            <Clock size={17} aria-hidden /> Paid by the hour?
          </h3>
          <p className="mt-1 text-small text-ink-2">
            Put in each week’s hours and Passbook works out what will land, with
            taxes and benefits already taken out, from your past paychecks. No
            dollar amounts to type.
          </p>
          <Button
            className="mt-3 w-full"
            variant="primary"
            onClick={() => setStep("week")}
          >
            Work out paychecks from my hours
          </Button>
        </>
      )}
      {step === "week" && (
        <>
          <p className="text-small font-bold text-ink-3">Step 1 of 4</p>
          <h3 className="mt-0.5 font-bold">Your work week starts on</h3>
          <div className="mt-2">
            <Segmented
              full
              label="Your work week starts on"
              value={String(day)}
              onChange={(v) => {
                setDay(Number(v) as WeekStartDay);
                setEnd(null);
              }}
              options={[
                { value: "0", label: "Sunday" },
                { value: "1", label: "Monday" },
              ]}
            />
          </div>
          {nav("intro", "period")}
        </>
      )}
      {step === "period" && (
        <>
          <p className="text-small font-bold text-ink-3">Step 2 of 4</p>
          <h3 className="mt-0.5 font-bold">
            Which weeks does a paycheck pay for?
          </h3>
          <p className="mt-1 text-small text-ink-2">
            Your {candidate.seriesName} paycheck on {dayName(latest.date)} (
            {dollarsExact(latest.amount)}) paid for the two weeks ending… Your
            pay stub shows it as the pay period.
          </p>
          <div
            className="mt-2 flex flex-col gap-2"
            role="radiogroup"
            aria-label="Pay period end"
          >
            {ends.map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={chosenEnd === d}
                onClick={() => setEnd(d)}
                className={cx(
                  "min-h-12 rounded-control border-2 px-3.5 text-left",
                  chosenEnd === d
                    ? "border-accent-text bg-accent-soft font-bold"
                    : "border-line",
                )}
              >
                {dayName(d)}
                <span className="block text-small font-normal text-ink-3">
                  {formatShort(addDays(d, -13))} to {formatShort(d)}
                </span>
              </button>
            ))}
          </div>
          {nav("week", "rate")}
        </>
      )}
      {step === "rate" && (
        <>
          <p className="text-small font-bold text-ink-3">Step 3 of 4</p>
          <h3 className="mt-0.5 font-bold">Your hourly rate</h3>
          <div className="mt-2">
            <Field
              label="Before taxes (optional)"
              hint="With it, overtime past 40 hours a week and raises are counted. You can skip it."
            >
              {(id) => (
                <MoneyInput
                  id={id}
                  value={rate}
                  onChange={(e) => setRate(e.target.value)}
                  placeholder="17.50"
                />
              )}
            </Field>
          </div>
          {nav("period", "hours", rate.trim() ? "Next" : "Skip")}
        </>
      )}
      {step === "hours" && (
        <>
          <p className="text-small font-bold text-ink-3">Step 4 of 4</p>
          <h3 className="mt-0.5 font-bold">Hours behind your last paychecks</h3>
          <p className="mt-1 text-small text-ink-2">
            From your pay stubs or work app. At least one paycheck’s two weeks;
            more makes the estimate closer.
          </p>
          {paychecks.map((p) => (
            <div key={p.date} className="mt-3">
              <p className="flex justify-between text-small font-bold text-ink-2">
                <span>{formatShort(p.date)} paycheck</span>
                <span className="tabular">{dollarsExact(p.amount)}</span>
              </p>
              <ul className="divide-y divide-line-soft">
                {p.weeks.map((w) => (
                  <li key={w} className="flex items-center gap-3 py-1.5">
                    <span className="min-w-0 flex-1 font-bold">
                      {weekRange(w)}
                    </span>
                    <span className="w-24 shrink-0">
                      <Input
                        aria-label={`Hours, week of ${formatShort(w)}`}
                        inputMode="decimal"
                        enterKeyHint="next"
                        className="tabular text-right"
                        placeholder="Hours"
                        value={hours[w] ?? ""}
                        onChange={(e) =>
                          setHours({ ...hours, [w]: e.target.value })
                        }
                      />
                    </span>
                    <span className="text-small font-bold text-ink-3">h</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {error && <p className="mt-2 text-small text-bad">{error}</p>}
          {nav("rate", "finish", "Finish")}
        </>
      )}
    </section>
  );
}

/** The top of the Paychecks sheet: the setup, or the weekly hours once it's set up. Nothing without a regular paycheck. */
export function HoursSection({
  hours,
  today,
}: {
  hours: HoursPayload;
  today: ISODate;
}) {
  if (hours.setup) return <HoursList hours={hours} today={today} />;
  if (hours.candidate) return <HoursSetup candidate={hours.candidate} />;
  return null;
}
