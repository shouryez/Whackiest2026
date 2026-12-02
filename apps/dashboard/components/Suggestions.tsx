"use client";
/** "KaiseHo suggests": next best actions mined from all her data, each with the reason and a one-tap action. */
import { ArrowUpRight, Check, Lightbulb, Loader2 } from "lucide-react";
import { useState } from "react";
import { cx } from "@/components/ui";
import { post } from "@/lib/api";
import { useApi, useLive } from "@/lib/live";

interface Suggestion { id: string; priority: number; category: string; title: string; why: string; action?: { label: string; tool?: string; url?: string } }
const ICON: Record<string, string> = { health: "🩺", medicines: "💊", social: "💛", safety: "🛡️", home: "🏠", money: "💰", appointments: "📅", watch: "⌚" };

export function SuggestionsCard({ elderId, n }: { elderId: string; n: string }) {
  const { data, reload } = useApi<{ suggestions: Suggestion[] }>(`/elders/${elderId}/suggestions`);
  const { bump } = useLive();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});
  const list = (data?.suggestions ?? []).slice(0, 6);
  const run = async (s: Suggestion) => {
    setBusy(s.id);
    try {
      const r = await post<{ ok: boolean; error?: string }>(`/elders/${elderId}/suggestions/${s.id}/run`);
      setDone((d) => ({ ...d, [s.id]: r.ok ? "Done" : r.error ?? "Couldn't do it" }));
      bump(); setTimeout(reload, 1500);
    } catch (e) { setDone((d) => ({ ...d, [s.id]: (e as Error).message })); } finally { setBusy(null); }
  };
  return (
    <section className="k-hcard p-6">
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-2xl bg-saffron-soft text-saffron"><Lightbulb className="size-5" /></span>
        <div>
          <p className="text-[12px] font-medium text-muted">From everything KaiseHo knows about {n}</p>
          <h2 className="text-[16.5px] font-semibold tracking-[-0.015em]">KaiseHo suggests</h2>
        </div>
      </div>
      {!data ? <div className="mt-4 h-24 animate-pulse rounded-2xl bg-ink/[0.04]" /> : !list.length ? (
        <p className="mt-4 text-[13px] text-muted">Nothing needs you right now. KaiseHo keeps watching {n}&apos;s readings, medicines, people, appointments and bills.</p>
      ) : (
        <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          {list.map((s) => (
            <li key={s.id} className="flex flex-col rounded-2xl bg-ink/[0.035] p-4">
              <p className="text-[13.5px] font-semibold leading-snug"><span className="mr-1">{ICON[s.category] ?? "•"}</span>{s.title}</p>
              <p className="mt-1 flex-1 text-[12.5px] leading-snug text-muted">{s.why}</p>
              {s.action && (
                <div className="mt-3">
                  {done[s.id] ? <span className={cx("inline-flex items-center gap-1 text-[12px] font-semibold", done[s.id] === "Done" ? "text-good" : "text-danger")}><Check className="size-3.5" />{done[s.id]}</span>
                    : s.action.url ? <a href={s.action.url} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-full bg-saffron px-3 text-[12px] font-semibold text-white">{s.action.label}<ArrowUpRight className="size-3.5" /></a>
                    : <button onClick={() => run(s)} disabled={busy === s.id} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-saffron px-3 text-[12px] font-semibold text-white disabled:opacity-60">{busy === s.id && <Loader2 className="size-3.5 animate-spin" />}{s.action.label}</button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] text-faint">Also on Telegram (/suggest) and in Claude (get_suggestions). Actions go through the same approval rules as everything else.</p>
        <button onClick={async () => { setBusy("podcast"); try { const r = await post<{ sentTo: number; audio: boolean }>(`/elders/${elderId}/podcast`); setDone((d) => ({ ...d, podcast: r.sentTo ? `Sent to ${r.sentTo} on Telegram${r.audio ? " (audio)" : ""}` : "Couldn't send" })); } finally { setBusy(null); } }} disabled={busy === "podcast"} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink/[0.07] px-3 text-[12px] font-semibold disabled:opacity-60">{busy === "podcast" ? <Loader2 className="size-3.5 animate-spin" /> : "🎧"} {done.podcast ?? "Send this week's family podcast"}</button>
      </div>
    </section>
  );
}
