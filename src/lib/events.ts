import { dayOfMonth, formatMedium, formatShort, type ISODate } from "./dates";

/*
 * Events and holidays the owner tags purchases with ("DreamCon", "Christmas"): how their dates and
 * counts read on screen and in Nickel's answers.
 */

/** "Jul 24 to 27", "Dec 20, 2025 to Jan 3, 2026": when an event's purchases were made. The year is left out when it's this one. */
export function eventWhen(first: ISODate | null, last: ISODate | null, today: ISODate): string {
  if (!first || !last) return "No purchases yet";
  const year = (d: ISODate) => d.slice(0, 4);
  if (year(first) !== year(last)) return `${formatMedium(first)} to ${formatMedium(last)}`;
  const tail = year(first) === year(today) ? "" : `, ${year(first)}`;
  if (first === last) return `${formatShort(first)}${tail}`;
  return `${formatShort(first)} to ${first.slice(0, 7) === last.slice(0, 7) ? dayOfMonth(last) : formatShort(last)}${tail}`;
}

/** "9 purchases" */
export const purchases = (count: number) => (count === 0 ? "No purchases" : count === 1 ? "1 purchase" : `${count} purchases`);
