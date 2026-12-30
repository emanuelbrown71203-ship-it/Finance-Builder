import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addressOf, arrivedInPlace, keepPageStill, replaceInPlace } from "@/components/screen-scroll";

/*
 * On a phone the page itself never moves: the screen scrolls inside the shell, so the bottom bar has
 * nothing to be dragged along by (the owner's report: "every time I swipe up, my bottom bar goes with
 * it"). That only holds while nothing goes back to asking the page where it is, so the source is walked.
 */

const at = (href: string) => vi.stubGlobal("window", { location: { href } });

describe("a pop-up that changes the address keeps the screen where it is", () => {
  beforeEach(() => at("https://passbook.test/bills"));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const router = () => {
    const calls: { href: string; options?: { scroll?: boolean } }[] = [];
    return { calls, replace: (href: string, options?: { scroll?: boolean }) => void calls.push({ href, options }) };
  };

  it("reads an address as its path and what follows the question mark", () => {
    expect(addressOf("/bills?open=rent%20co")).toBe("/bills?open=rent+co");
    expect(addressOf("/bills")).toBe("/bills?");
    expect(addressOf("https://passbook.test/budget?category=food#top")).toBe("/budget?category=food");
  });

  it("changes the address without asking the framework to scroll", () => {
    const r = router();
    replaceInPlace(r, "/bills?open=rent");
    expect(r.calls).toEqual([{ href: "/bills?open=rent", options: { scroll: false } }]);
  });

  it("is remembered for the address it asked for, once", () => {
    replaceInPlace(router(), "/bills?open=rent");
    expect(arrivedInPlace("/bills?open=water")).toBe(false);
    expect(arrivedInPlace("/bills?open=rent")).toBe(true);
    // The next time the same address is reached (a link from Home, say), it starts at the top.
    expect(arrivedInPlace("/bills?open=rent")).toBe(false);
  });

  it("two in a row are both remembered", () => {
    const r = router();
    replaceInPlace(r, "/budget?category=food");
    replaceInPlace(r, "/budget?category=fun");
    expect(arrivedInPlace("/budget?category=food")).toBe(true);
    expect(arrivedInPlace("/budget?category=fun")).toBe(true);
  });

  it("asking for the address already showing leaves nothing behind", () => {
    const r = router();
    replaceInPlace(r, "/bills");
    expect(r.calls).toHaveLength(1);
    // Nothing changed, so nothing arrives; a later visit to Bills must not be taken for this one.
    expect(arrivedInPlace("/bills?")).toBe(false);
  });

  it("is forgotten if the address never arrives", () => {
    vi.useFakeTimers();
    replaceInPlace(router(), "/bills?open=rent");
    vi.advanceTimersByTime(6000);
    expect(arrivedInPlace("/bills?open=rent")).toBe(false);
  });
});

describe("the page itself is kept still while the screen scrolls inside the shell", () => {
  // An iPhone can slide the whole page up for its keyboard and leave it there; nobody could swipe it back.
  class Element {
    isContentEditable = false;
    constructor(public tagName: string) {}
  }
  const setUp = ({ narrow = true, focused = "BODY" } = {}) => {
    const heard = new Map<string, () => void>();
    const listen = (type: string, fn: () => void) => void heard.set(type, fn);
    const scrollTo = vi.fn();
    const removed: string[] = [];
    const unlisten = (type: string) => void removed.push(type);
    const doc = { activeElement: new Element(focused), addEventListener: listen, removeEventListener: unlisten };
    vi.stubGlobal("HTMLElement", Element);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", {
      addEventListener: listen,
      removeEventListener: unlisten,
      visualViewport: { addEventListener: listen, removeEventListener: unlisten },
      matchMedia: (query: string) => ({ matches: query === "(width < 64rem)" && narrow }),
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      scrollTo,
    });
    return { heard, scrollTo, doc, removed };
  };
  const moment = () => vi.advanceTimersByTime(150);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("puts the page back when it's found out of place", () => {
    const { heard, scrollTo } = setUp();
    keepPageStill();
    heard.get("scroll")!();
    expect(scrollTo).not.toHaveBeenCalled();
    moment();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("looks again when typing ends and when the keyboard goes away", () => {
    const { heard, scrollTo } = setUp();
    keepPageStill();
    heard.get("focusout")!();
    moment();
    heard.get("resize")!();
    moment();
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it("never while something is being typed into: that would hide it behind the keyboard", () => {
    for (const box of ["INPUT", "TEXTAREA", "SELECT"]) {
      const { heard, scrollTo } = setUp({ focused: box });
      keepPageStill();
      heard.get("scroll")!();
      moment();
      expect(scrollTo, box).not.toHaveBeenCalled();
    }
  });

  it("waits for the focus to land: moving from one box to the next is still typing", () => {
    const { heard, scrollTo, doc } = setUp({ focused: "INPUT" });
    keepPageStill();
    doc.activeElement = new Element("BODY");
    heard.get("focusout")!();
    doc.activeElement = new Element("TEXTAREA");
    moment();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("never on a wide screen, where the page is what scrolls", () => {
    const { heard, scrollTo } = setUp({ narrow: false });
    keepPageStill();
    heard.get("scroll")!();
    moment();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("stops when asked", () => {
    const { heard, scrollTo, removed } = setUp();
    const stop = keepPageStill();
    heard.get("scroll")!();
    stop();
    moment();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(removed.sort()).toEqual(["focusout", "resize", "scroll"]);
  });
});

describe("nothing asks the page itself where it is", () => {
  const root = join(__dirname, "..", "src");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
    });
  const offenders = (pattern: RegExp) =>
    files(root)
      .filter((f) => relative(root, f) !== join("components", "screen-scroll.ts"))
      .filter((f) => pattern.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f));

  it("how far down a screen is comes from screen-scroll (scrolledBy, atTop)", () => {
    expect(offenders(/window\.(scrollY|pageYOffset|scrollTo\()|documentElement\.scrollTop/)).toEqual([]);
  });

  it("a screen scrolling is heard through screen-scroll (onScreenScroll)", () => {
    expect(offenders(/window\.addEventListener\(\s*["']scroll["']/)).toEqual([]);
  });

  it("an address change that keeps its place goes through replaceInPlace", () => {
    expect(offenders(/scroll:\s*false|scroll=\{false\}/)).toEqual([]);
  });

  it("the bottom bar is part of the shell, not pinned to the page", () => {
    const shell = readFileSync(join(root, "components", "shell.tsx"), "utf8");
    const bar = /<nav aria-label="Main" className="([^"]*\btab-bar\b[^"]*)"/.exec(shell)?.[1] ?? "";
    expect(bar.split(" ")).toContain("absolute");
    expect(bar.split(" ")).not.toContain("fixed");
    expect(shell).toMatch(/className="app-shell [^"]*max-lg:fixed max-lg:inset-0/);
  });

  it("the shell has the last word on where a screen starts: ScreenMemory is drawn after the screen", () => {
    // The framework brings a new screen into view as it is drawn; what's drawn later runs later.
    const shell = readFileSync(join(root, "components", "shell.tsx"), "utf8");
    const screenAt = shell.indexOf("<div id={SCREEN_ID}");
    const memoryAt = shell.indexOf("<ScreenMemory />");
    expect(screenAt).toBeGreaterThan(0);
    expect(memoryAt).toBeGreaterThan(screenAt);
  });

  it("the screen can hold the focus, so keys scroll it", () => {
    const shell = readFileSync(join(root, "components", "shell.tsx"), "utf8");
    expect(shell).toMatch(/<div id=\{SCREEN_ID\} tabIndex=\{-1\}/);
  });
});
