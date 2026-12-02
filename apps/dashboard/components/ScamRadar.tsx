"use client";
/** Community scam radar: what's going around her city (from other KaiseHo parents) or across India. */
import { Radar } from "lucide-react";
import { useApi } from "@/lib/live";

type Row = { pattern: string; label: string; reports: number };
export function ScamRadarCard({ elderId, n }: { elderId: string; n: string }) {
  const { data } = useApi<{ city: string | null; local: Row[]; national: Row[] }>(`/elders/${elderId}/scam-radar`);
  if (!data) return null;
  const empty = !data.local.length && !data.national.length;
  return (
    <section className="k-hcard p-5">
      <div className="flex items-center gap-3">
        <span className="grid size-9 place-items-center rounded-xl bg-danger-soft text-danger"><Radar className="size-4.5" /></span>
        <div>
          <p className="text-[12px] text-muted">Community scam radar{data.city ? ` · ${data.city}` : ""}</p>
          <p className="text-[15px] font-semibold">What&apos;s going around</p>
        </div>
      </div>
      {empty ? <p className="mt-3 text-[13px] text-muted">Quiet this week. When any KaiseHo family nearby gets a scam call, {n} hears a calm heads-up in the next call.</p> : (
        <ul className="mt-3 space-y-2">
          {data.local.map((r) => <li key={`l-${r.pattern}`} className="rounded-xl bg-danger-soft/60 px-3 py-2 text-[13px]"><b>{r.label}</b><span className="text-muted"> · {r.reports} report{r.reports === 1 ? "" : "s"} in {data.city} in the last 3 days</span></li>)}
          {data.national.map((r) => <li key={`n-${r.pattern}`} className="rounded-xl bg-ink/[0.04] px-3 py-2 text-[13px]"><b>{r.label}</b><span className="text-muted"> · {r.reports} reports across India this week</span></li>)}
        </ul>
      )}
      <p className="mt-3 text-[11px] text-faint">Only the kind of scam and the city are shared between families: never names, numbers or what anyone said.</p>
    </section>
  );
}
