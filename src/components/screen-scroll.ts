/*
 * Where a screen scrolls.
 *
 * On a phone the page itself never moves. An iPhone drags anything pinned to a moving page along with
 * it (the bottom bar used to ride up with every swipe), so the shell fills the display, the screen
 * scrolls inside it (the element with this id) and the bar sits outside what scrolls. On a wide screen
 * there is no bottom bar and the page scrolls as it always did.
 *
 * Anything that asks "how far down are we?" or "did it scroll?" asks here, never the window alone.
 */
export const SCREEN_ID = "screen";

const screen = () => document.getElementById(SCREEN_ID);

/** How far down the screen is scrolled, whichever of the two is doing the scrolling. */
export const scrolledBy = (): number => Math.max(window.scrollY, screen()?.scrollTop ?? 0);

/**
 * A screen shorter than the display can still move by a pixel on a phone (see `.screen` in globals.css),
 * so "at the top" allows for that pixel (a little over one on a display that doesn't count in whole pixels).
 */
export const atTop = (): boolean => scrolledBy() < 2;

/** Where the bottom bar shows and the screen scrolls inside the shell: the same width as `.screen` in globals.css. */
const inShell = () => window.matchMedia("(width < 64rem)").matches;

/** Something is being typed into (the phone's keyboard may be up). */
function typing(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

/** Back to the top of the screen, gently: what a tap on the place you're already on does. */
export function toTop(): void {
  const gently = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  screen()?.scrollTo({ top: 0, behavior: gently ? "smooth" : "auto" });
}

/**
 * Keeps the page itself where it belongs while the screen scrolls inside the shell. An iPhone can slide
 * the whole page up to show a box above its keyboard, and has been known to leave it there once the
 * keyboard closes; with a page that doesn't scroll, nobody could swipe it back. So whenever the page is
 * found out of place and nothing is being typed into, it's put back. Never while typing (that would
 * hide the box behind the keyboard), and never on a wide screen, where the page is what scrolls.
 * Returns how to stop.
 */
export function keepPageStill(): () => void {
  let timer = 0;
  const settle = () => {
    if (inShell() && !typing()) window.scrollTo(0, 0);
  };
  const soon = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(settle, 100);
  };
  window.addEventListener("scroll", soon, { passive: true });
  document.addEventListener("focusout", soon);
  window.visualViewport?.addEventListener("resize", soon);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("scroll", soon);
    document.removeEventListener("focusout", soon);
    window.visualViewport?.removeEventListener("resize", soon);
  };
}

/**
 * Hands the keyboard to the screen. Page Down, Space and the arrows scroll whatever holds the focus, and
 * on a page that doesn't scroll that has to be the screen (an iPad with a keyboard, a narrow window).
 * Left alone when the focus is already in the screen or in something being typed into, when a pop-up is
 * open, and on a wide screen.
 */
export function focusScreen(): void {
  const el = screen();
  if (!el || !inShell() || typing() || el.contains(document.activeElement) || document.querySelector("dialog[open]")) return;
  el.focus({ preventScroll: true });
}

/** Calls back whenever the screen scrolls. Returns how to stop. */
export function onScreenScroll(fn: (e: Event) => void): () => void {
  const el = screen();
  window.addEventListener("scroll", fn, { passive: true });
  el?.addEventListener("scroll", fn, { passive: true });
  return () => {
    window.removeEventListener("scroll", fn);
    el?.removeEventListener("scroll", fn);
  };
}

/** An address as the shell compares it: the path, and what follows the "?". */
export const addressOf = (href: string): string => {
  const url = new URL(href, window.location.href);
  return `${url.pathname}?${url.searchParams}`;
};

/** Addresses asked for in place, and when. Forgotten after a few seconds, so one that never arrives can't linger. */
const inPlace = new Map<string, number>();

/**
 * Changes the address without moving the screen: a pop-up opening or closing over the list behind it.
 *
 * The shell decides where a screen starts (ScreenMemory in shell.tsx): every change of address starts at
 * the top unless it was made here. Use this instead of `router.replace(href, { scroll: false })`, which
 * the shell can't tell from an ordinary move and would send to the top.
 */
export function replaceInPlace(router: { replace: (href: string, options?: { scroll?: boolean }) => void }, href: string): void {
  const to = addressOf(href);
  if (to !== addressOf(window.location.href)) inPlace.set(to, Date.now());
  router.replace(href, { scroll: false });
}

/** True, once, for an address `replaceInPlace` just asked for. */
export function arrivedInPlace(address: string): boolean {
  const asked = inPlace.get(address);
  inPlace.delete(address);
  return asked !== undefined && Date.now() - asked < 5000;
}
