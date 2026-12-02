"use client";
/**
 * Emergency timeline: what KaiseHo did, second by second, after an urgent alert. Built from the
 * recorded trace (alert created → Telegram to each child → briefing calls → who picked up →
 * connected to her). "Replay" plays it back at real pace so the room can watch the clock.
 */
import { BellRing, CheckCircle2, Clock3, PhoneCall, Play, ShieldAlert, Siren, Users } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cx } from "@/components/ui";
import { api, post } from "@/lib/api";
import { useApi } from "@/lib/live";

interface Step { t: number; type: string; label?: string; to?: string; status?: string; relation?: string; severity?: string; tool?: string }
interface Trace { traceId: string; kind: string; title: string; startedAt: string; steps: Step[] }
interface TraceLite { traceId: string; kind: string; title: string; startedAt: string; steps: number }

const ICON: Record<string, typeof Siren> = { "alert.created": Siren, "alert.notified": BellRing, "briefing.calling": PhoneCall, "alert.acked": CheckCircle2, "bridge.updated": Users, "tool.called": ShieldAlert };
const sec = (ms: number) => (ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

export function EmergencyTimeline({ elderId, n }: { elderId: string; n: string }) {
  const { data: list, reload } = useApi<{ traces: TraceLite[] }>(`/elders/${elderId}/traces`);
  const [drill, setDrill] = useState<"idle" | "running">("idle");
  const runDrill = async () => {
    setDrill("running");
    try { const r = await post<{ alertId: string }>("/demo/drill", { elderId }); setTimeout(() => { reload(); setSel(r.alertId); }, 800); setTimeout(() => { reload(); setSel(null); setTimeout(() => setSel(r.alertId), 50); setDrill("idle"); }, 9500); } catch { setDrill("idle"); }
  };
  const drillButton = <button onClick={runDrill} disabled={drill === "running"} className="flex items-center gap-1.5 rounded-full bg-ink/[0.07] px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-60"><Siren className="size-3.5" />{drill === "running" ? "Drill running…" : "Run a safe drill"}</button>;
  const emergencies = useMemo(() => (list?.traces ?? []).filter((t) => t.kind === "emergency"), [list]);
  const [sel, setSel] = useState<string | null>(null);
  const [trace, setTrace] = useState<Trace | null>(null);
  const [shown, setShown] = useState<number>(Infinity);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => { if (!sel && emergencies[0]) setSel(emergencies[0].traceId); }, [emergencies, sel]);
  useEffect(() => {
    if (!sel) return;
    timers.current.forEach(clearTimeout); setShown(Infinity);
    void api<Trace>(`/elders/${elderId}/traces/${sel}`).then(setTrace).catch(() => setTrace(null));
  }, [sel, elderId]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const replay = () => {
    if (!trace) return;
    timers.current.forEach(clearTimeout); timers.current = []; setShown(0);
    trace.steps.forEach((s, i) => timers.current.push(setTimeout(() => setShown(i + 1), Math.min(s.t, 60_000) + 400)));
  };

  const steps = trace?.steps ?? [];
  const firstTelegram = steps.find((s) => s.type === "alert.notified" && s.status === "delivered");
  const firstCall = steps.find((s) => s.type === "briefing.calling");
  const acked = steps.find((s) => s.type === "alert.acked");
  const connected = steps.find((s) => s.type === "bridge.updated" && /connected|joined|in_call|talking/i.test(s.label ?? ""));
  const delivered = steps.filter((s) => s.type === "alert.notified" && s.status === "delivered").length;

  if (!list) return <div className="k-hcard h-64 animate-pulse" />;
  if (!emergencies.length) {
    return (
      <section className="k-hcard p-6">
        <p className="text-[15px] font-semibold">No emergencies recorded</p>
        <div className="mb-3">{drillButton}</div>
        <p className="mt-1 text-[13px] text-muted">When an urgent alert happens (a fall, chest pain, a scam with money lost), KaiseHo records every step here: who was told, who was called, who picked up, and when {n} was connected to family.</p>
      </section>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      <section className="k-hcard p-5 lg:col-span-4">
        <p className="text-[13px] font-semibold">Urgent moments</p>
        <ul className="mt-3 space-y-1.5">
          {emergencies.map((t) => (
            <li key={t.traceId}>
              <button onClick={() => setSel(t.traceId)} className={cx("w-full rounded-xl px-3 py-2 text-left text-[12.5px] transition", sel === t.traceId ? "bg-danger-soft text-danger" : "hover:bg-ink/[0.04]")}>
                <b className="block truncate font-semibold">{t.title}</b>
                <span className="text-[11px] text-muted">{new Date(t.startedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · {t.steps} steps</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="k-hcard p-5 lg:col-span-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[10.5px] tracking-[0.16em] text-muted uppercase">Response timeline</p>
            <h2 className="mt-1 text-[20px] font-medium tracking-[-0.02em]">{trace?.title ?? "…"}</h2>
          </div>
          <div className="flex gap-2">{drillButton}<button onClick={replay} className="flex items-center gap-1.5 rounded-full bg-danger px-3.5 py-1.5 text-[12.5px] font-semibold text-white"><Play className="size-3.5" />Replay in real time</button></div>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            ["Family told", firstTelegram ? sec(firstTelegram.t) : "—", `${delivered} Telegram message${delivered === 1 ? "" : "s"}`],
            ["First phone ringing", firstCall ? sec(firstCall.t) : "—", firstCall?.to ?? "no call needed"],
            ["Someone on it", acked ? sec(acked.t) : "—", acked?.label?.replace(/^✅\s*/, "") ?? "not yet"],
            ["Connected to her", connected ? sec(connected.t) : "—", connected ? "family on the line" : "—"],
          ].map(([k, v, f]) => (
            <div key={k} className="rounded-2xl bg-ink/[0.04] px-3 py-2.5">
              <p className="text-[11px] text-muted">{k}</p>
              <p className="text-[20px] font-light tracking-[-0.03em] tabular">{v}</p>
              <p className="truncate text-[11px] text-muted">{f}</p>
            </div>
          ))}
        </div>
        <ol className="relative mt-5 space-y-3 border-l-2 border-danger/25 pl-5">
          {steps.slice(0, Number.isFinite(shown) ? shown : steps.length).map((s, i) => {
            const I = ICON[s.type] ?? Clock3;
            return (
              <li key={i} className="k-rise relative">
                <span className="absolute top-0.5 -left-[29px] grid size-6 place-items-center rounded-full bg-[var(--k-hcard-bg)] ring-2 ring-danger/40"><I className="size-3.5 text-danger" /></span>
                <p className="text-[12px] font-semibold tabular text-danger">T+{sec(s.t)}</p>
                <p className="text-[13.5px]">{s.label ?? s.type}</p>
              </li>
            );
          })}
          {Number.isFinite(shown) && shown < steps.length && <li className="text-[12px] text-muted"><Clock3 className="mr-1 inline size-3.5 animate-spin" />waiting for the next step…</li>}
        </ol>
      </section>
    </div>
  );
}

/** Nearest hospitals (emergency departments first) and pharmacies around her home, from OpenStreetMap. */
export function NearbyHelpCard({ elderId, n }: { elderId: string; n: string }) {
  type Place = { name: string; kind: string; km: number; phone?: string; emergency?: boolean; map: string };
  const { data } = useApi<{ hospitals?: Place[]; pharmacies?: Place[]; error?: string }>(`/elders/${elderId}/nearby`);
  if (!data) return null;
  const row = (p: Place) => (
    <li key={p.name + p.km} className="flex items-center justify-between gap-3 py-1.5 text-[13px]">
      <span className="min-w-0"><b className="font-semibold">{p.name}</b><span className="text-muted"> · {p.km} km{p.emergency ? " · emergency dept" : ""}{p.phone ? ` · ${p.phone}` : ""}</span></span>
      <a href={p.map} target="_blank" rel="noreferrer" className="shrink-0 rounded-full bg-ink/[0.06] px-2.5 py-1 text-[11.5px] font-semibold hover:bg-ink/[0.1]">Route</a>
    </li>
  );
  return (
    <section className="k-hcard p-5">
      <p className="text-[13px] font-semibold">Help near {n}&apos;s home</p>
      <p className="text-[11.5px] text-muted">From OpenStreetMap. Included in emergency alerts and the family&apos;s briefing call.</p>
      {data.error ? <p className="mt-2 text-[12.5px] text-muted">{data.error}</p> : (
        <div className="mt-2 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div><p className="font-mono text-[10px] tracking-[0.14em] text-muted uppercase">Hospitals</p><ul>{(data.hospitals ?? []).map(row)}</ul></div>
          <div><p className="font-mono text-[10px] tracking-[0.14em] text-muted uppercase">Pharmacies</p><ul>{(data.pharmacies ?? []).map(row)}</ul></div>
        </div>
      )}
    </section>
  );
}
