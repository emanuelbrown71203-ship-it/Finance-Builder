"use client";

import { Eye, Heart, Link2, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Me } from "@/lib/types";
import { Switch } from "./settings-sections";
import { Button, Sheet, SheetHeader, confirm, toast } from "./ui";
import { send, useApi } from "./use-api";

/*
 * Partners: one invite links two accounts. Each has their own Passbook and decides whether the other may
 * look at theirs (look only). Settings has the switches; a banner shows whose Passbook is on screen.
 */

type PartnerState = {
  partner: { name: string; email?: string; since?: string } | null;
  sharing: boolean;
  theirs: boolean;
  notify: boolean;
  canInvite: boolean;
  invited: boolean;
  invites: { id: string; createdAt: string; expiresAt: string }[];
};

const fail = (e: unknown) => toast(e instanceof Error ? e.message : "Couldn’t do that. Try again.", { tone: "error" });

/** Shows a partner's Passbook (look only), or the person's own again. A full page load, so nothing of one is left showing in the other. */
export async function switchView(partner: boolean, to = "/") {
  try {
    await send("PUT", "/api/view", { partner });
    window.location.assign(to);
  } catch (e) {
    fail(e);
  }
}

/** The Partner section of Settings. */
export function PartnerSection({ demo }: { demo: boolean }) {
  const { data } = useApi<PartnerState>(demo ? null : "/api/partner");
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const invite = async () => {
    setBusy(true);
    try {
      const { token } = await send<{ token: string; expiresAt: string }>("POST", "/api/partner");
      // The token rides after #, so it never reaches a server log.
      setLink(`${window.location.origin}/signup#invite=${token}`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const share = async () => {
    if (!link) return;
    try {
      if (navigator.share) await navigator.share({ title: "Join me on Passbook", url: link });
      else {
        await navigator.clipboard.writeText(link);
        toast("Link copied. It works once, for 24 hours.");
      }
    } catch {
      // Closing the share sheet isn't a problem.
    }
  };
  const copy = async () => {
    if (!link) return;
    await navigator.clipboard.writeText(link).then(() => toast("Link copied. It works once, for 24 hours."), fail);
  };
  const setSharing = async (on: boolean) => {
    if (!data?.partner) return;
    const name = data.partner.name;
    await send<{ previous: boolean }>("PUT", "/api/partner", { sharing: on }).then(
      ({ previous }) => toast(on ? `${name} can see your Passbook (look only)` : `${name} can’t see your Passbook now`, { action: { label: "Undo", run: () => send("PUT", "/api/partner", { sharing: previous }) } }),
      fail,
    );
  };
  const setNotify = (on: boolean) => send("PUT", "/api/partner", { notify: on }).catch(fail);
  const remove = async () => {
    if (!data?.partner) return;
    const name = data.partner.name;
    if (!(await confirm({ title: `Remove ${name}?`, body: `Neither of you will see the other’s Passbook, and ${name}’s notes stop. Linking again takes a new invite. Your own Passbooks aren’t touched.`, confirmLabel: "Remove", danger: true }))) return;
    await send("DELETE", "/api/partner").then(() => toast(`${name} is removed`), fail);
  };
  const cancel = (id: string) => send("DELETE", `/api/partner/invites/${encodeURIComponent(id)}`).then(() => toast("Invite cancelled"), fail);

  return (
    <Sheet>
      <SheetHeader title="Partner" hint="See each other’s Passbook, look only. Each of you decides whether the other can see yours, and can switch it off any time." />
      {demo ? (
        <p className="text-ink-2">This comes with your own account. The sample household has no one to invite.</p>
      ) : !data ? null : data.partner ? (
        <>
          <p className="flex items-center gap-2 font-bold">
            <Heart size={18} aria-hidden className="text-accent-text" /> {data.partner.name}
          </p>
          {data.partner.email && (
            <p className="mt-0.5 break-all text-small text-ink-3">
              {data.partner.email}
              {data.partner.since ? `, joined ${new Date(data.partner.since).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : ""}. Not who you invited? Remove them.
            </p>
          )}
          <div className="mt-3 flex min-h-12 items-center justify-between gap-4 border-t border-line-soft pt-3">
            <div>
              <p className="font-bold">Let {data.partner.name} see my Passbook</p>
              <p className="text-small text-ink-3">{data.sharing ? "On: look only. They can’t change anything." : "Off: nothing of yours shows for them."}</p>
            </div>
            <Switch checked={data.sharing} onChange={(on) => void setSharing(on)} label={`Let ${data.partner.name} see my Passbook`} />
          </div>
          <div className="mt-3 flex min-h-12 items-center justify-between gap-4 border-t border-line-soft pt-3">
            <div>
              <p className="font-bold">{data.partner.name}’s notes on my phone</p>
              <p className="text-small text-ink-3">{data.theirs ? "Their paycheck, bills due and the like, named as theirs." : `Only while ${data.partner.name} shares their Passbook with you.`}</p>
            </div>
            <Switch checked={data.notify} onChange={(on) => void setNotify(on)} label={`${data.partner.name}’s notes on my phone`} />
          </div>
          {data.theirs && (
            <Button className="mt-4 w-full" onClick={() => void switchView(true)}>
              <Eye size={18} /> See {data.partner.name}’s Passbook
            </Button>
          )}
          <div className="mt-3 flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => void remove()}>
              Remove {data.partner.name}
            </Button>
          </div>
        </>
      ) : data.canInvite ? (
        <>
          {link ? (
            <div className="rounded-2xl border border-line-soft p-3">
              <p className="font-bold">Send this link to your partner</p>
              <p className="mt-0.5 text-small text-ink-3">It works once, for 24 hours. They make their own sign-in; you’ll get a note when they join.</p>
              <p className="mt-2 break-all rounded-control bg-sunk px-3 py-2 text-small">{link}</p>
              <div className="mt-3 flex gap-2">
                <Button variant="primary" onClick={() => void share()}>
                  <Share2 size={17} /> Share
                </Button>
                <Button onClick={() => void copy()}>
                  <Link2 size={17} /> Copy link
                </Button>
              </div>
            </div>
          ) : (
            <Button className="w-full" variant="primary" disabled={busy} onClick={() => void invite()}>
              <Heart size={18} /> Invite your partner
            </Button>
          )}
          {data.invites.length > 0 && (
            <ul className="mt-3 divide-y divide-line-soft border-t border-line-soft">
              {data.invites.map((i) => (
                <li key={i.id} className="flex min-h-12 items-center justify-between gap-3 py-2">
                  <span className="text-small text-ink-2">Invite waiting, works until {new Date(i.expiresAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}</span>
                  <Button size="sm" variant="ghost" onClick={() => void cancel(i.id)}>
                    Cancel
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-ink-2">No partner linked right now.</p>
      )}
    </Sheet>
  );
}

/**
 * Over every screen while looking at a partner's Passbook: whose it is, and the way back. Also handles a note
 * from the partner's Passbook (`?partner=1`): it opens that screen in the look-only view.
 */
export function ViewBanner({ me }: { me: Me | undefined }) {
  useEffect(() => {
    if (!me) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("partner") !== "1") return;
    url.searchParams.delete("partner");
    const to = `${url.pathname}${url.search}`;
    if (!me.viewing && me.partner?.theirs) void switchView(true, to);
    else window.history.replaceState(null, "", to);
  }, [me]);
  if (!me?.viewing) return null;
  return (
    <div role="status" className="sticky top-0 z-30 -mx-4 mb-2 flex items-center justify-between gap-3 bg-canary px-4 py-2 text-canary-ink sm:-mx-6 lg:-mx-8 lg:px-8">
      <span className="flex min-w-0 items-center gap-2">
        <Eye size={17} aria-hidden className="shrink-0" />
        <span className="min-w-0 leading-tight">
          <span className="block truncate font-bold">{me.viewing.name}’s Passbook</span>
          <span className="block text-small">Look only</span>
        </span>
      </span>
      <Button size="sm" onClick={() => void switchView(false)}>
        Back to mine
      </Button>
    </div>
  );
}

/** On You: a way into the partner's Passbook when they share it. */
export function PartnerRow({ me }: { me: Me | undefined }) {
  if (!me?.partner?.theirs || me.viewing) return null;
  return (
    <Sheet>
      <button type="button" onClick={() => void switchView(true)} className="-mx-1 flex min-h-[64px] w-[calc(100%+0.5rem)] items-center gap-3 rounded-2xl px-1 text-left active:bg-sunk">
        <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-sky text-sky-ink">
          <Eye size={19} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-bold">See {me.partner.name}’s Passbook</span>
          <span className="block text-small text-ink-3">Look only: nothing there can be changed from here</span>
        </span>
      </button>
    </Sheet>
  );
}
