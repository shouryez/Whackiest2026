"use client";
/**
 * "Her people": everyone she talks about in her calls, as a map around her (closer = mentioned recently,
 * bigger = mentioned more, colour = how she feels about them), plus the size of her circle month by month.
 * A shrinking circle is an early loneliness signal; each person comes with something real for the family to ask.
 */
import { MapPin, MessageCircleQuestion, Phone, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AmmaPortrait } from "@/components/AmmaPortrait";
import { Skeleton, cx } from "@/components/ui";
import { useApi } from "@/lib/live";

interface PersonV {
  personId: string; name: string; relation: string | null; places: string[]; mentions: number; mentions30: number;
  firstMentioned: string; lastMentioned: string; daysSince: number; feeling: "warm" | "neutral" | "worried";
  lastNote: string | null; lastHow: string | null; ask: string;
  recent: { date: string; how: string; feeling: string; note: string | null }[];
}
interface PeopleData {
  shared: boolean;
  circle: { last30: number; prev30: number; change: number | null; status: "growing" | "steady" | "shrinking" | "new"; monthly: { month: string; count: number }[] };
  people: PersonV[];
}

const TONE = {
  warm: { bubble: "bg-[#fde3d8] text-[#8a3a1c] ring-[#f2b79f] dark:bg-[#43261c] dark:text-[#ffcdb8] dark:ring-[#7a4330]", dot: "bg-[var(--k-c4)]", label: "Warm" },
  neutral: { bubble: "bg-[#e6eef5] text-[#294560] ring-[#bdd0e0] dark:bg-[#22313f] dark:text-[#cfe0ef] dark:ring-[#3c5266]", dot: "bg-[#7f9db8]", label: "Neutral" },
  worried: { bubble: "bg-danger-soft text-danger ring-danger/40", dot: "bg-danger", label: "Worried about" },
} as const;
const HOW: Record<string, string> = { met: "met in person", phone: "on the phone", talked_about: "talked about" };
const ago = (d: number) => (d <= 0 ? "today" : d === 1 ? "yesterday" : d < 14 ? `${d} days ago` : `${Math.round(d / 7)} weeks ago`);
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" });
const initials = (n: string) => n.split(/\s+/).filter((w) => !/^(aunty|uncle|ji|amma|anna|akka)$/i.test(w)).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || n[0];

/** Rings: this week, this month, earlier. People spread evenly around each ring. */
function placed(people: PersonV[]) {
  const rings = [people.filter((p) => p.daysSince <= 7), people.filter((p) => p.daysSince > 7 && p.daysSince <= 30), people.filter((p) => p.daysSince > 30)];
  const radius = [24, 36, 46]; // % of the square
  return rings.flatMap((ring, r) => ring.map((p, i) => {
    const a = (i / Math.max(1, ring.length)) * Math.PI * 2 + r * 0.6 - Math.PI / 2;
    return { p, r, x: 50 + Math.cos(a) * radius[r], y: 50 + Math.sin(a) * radius[r], size: Math.min(78, 44 + p.mentions * 4) };
  }));
}

export function PeopleMap({ elderId, n }: { elderId: string; n: string }) {
  const { data } = useApi<PeopleData>(`/elders/${elderId}/people`);
  const [sel, setSel] = useState<string | null>(null);
  const spots = useMemo(() => placed(data?.people ?? []), [data]);
  useEffect(() => {
    if (!data?.people.length) return;
    setSel((s) => s && data.people.some((p) => p.personId === s) ? s : (data.people.find((p) => p.feeling === "worried") ?? data.people[0]).personId);
  }, [data]);

  if (!data) return <Skeleton className="h-[520px]" />;
  if (!data.shared) return <section className="k-hcard p-6 text-[14px] text-muted">{n} chose not to share personal memories with the family, so who {n} talks about stays private.</section>;
  if (!data.people.length) return <section className="k-hcard p-6 text-[14px] text-muted">No people yet. As {n} mentions friends, neighbours and family in calls, they appear here.</section>;

  const c = data.circle;
  const person = data.people.find((p) => p.personId === sel) ?? data.people[0];
  const max = Math.max(1, ...c.monthly.map((m) => m.count));
  const quiet = data.people.filter((p) => p.daysSince >= 21);
  const statusLine = {
    shrinking: `${n}'s circle got smaller: ${c.last30} people in the last 30 days, down from ${c.prev30}. Fewer people around can be an early sign of loneliness.`,
    growing: `${n} is seeing more people: ${c.last30} in the last 30 days, up from ${c.prev30}.`,
    steady: `${n}'s circle is steady: ${c.last30} people in the last 30 days.`,
    new: `KaiseHo is still learning ${n}'s circle: ${c.last30} people so far.`,
  }[c.status];

  return (
    <div className="space-y-5 pb-16">
      {/* ---------- headline: circle size + monthly trend ---------- */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className={cx("k-hcard flex flex-col p-6 lg:col-span-7", c.status === "shrinking" && "ring-1 ring-danger/30")}>
          <p className="font-mono text-[10.5px] tracking-[0.16em] text-muted uppercase">{n}&apos;s people</p>
          <div className="mt-3 flex flex-wrap items-end gap-4">
            <p className="flex items-baseline gap-1.5 leading-none font-light tracking-[-0.05em] tabular"><span className="text-[3.6rem]">{c.last30}</span><span className="text-[1.05rem] tracking-normal text-muted">people · last 30 days</span></p>
            {c.change !== null && (
              <span className={cx("mb-2 rounded-full px-3 py-1 text-[12px] font-semibold", c.change <= -40 ? "bg-danger-soft text-danger" : c.change >= 25 ? "bg-good-soft text-good" : "bg-ink/[0.06] text-muted")}>
                {c.change > 0 ? "+" : ""}{c.change}% vs the 30 days before
              </span>
            )}
          </div>
          <p className="mt-3 max-w-[60ch] text-[13.5px] leading-relaxed text-muted">{statusLine}</p>
        </section>
        <section className="k-hcard p-6 lg:col-span-5">
          <p className="text-[13px] font-semibold">Different people {n} mentioned, by month</p>
          <div className="mt-4 flex h-[120px] items-end gap-3">
            {c.monthly.map((m, i) => (
              <div key={m.month} className="flex flex-1 flex-col items-center gap-1.5">
                <span className="text-[12px] font-semibold tabular">{m.count}</span>
                <span className={cx("block w-full rounded-[8px] transition-[height] duration-700", i === c.monthly.length - 1 ? "bg-ink/25" : c.status === "shrinking" && i === c.monthly.length - 2 ? "bg-danger/70" : "bg-[var(--k-c4)]")} style={{ height: `${Math.max(6, (m.count / max) * 92)}px` }} />
                <span className="text-[11px] text-muted">{monthName(m.month)}{i === c.monthly.length - 1 ? " (so far)" : ""}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* ---------- map + person ---------- */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="k-hcard p-5 lg:col-span-7">
          <div className="relative mx-auto aspect-square w-full max-w-[560px]">
            {[24, 36, 46].map((r, i) => (
              <span key={r} className="absolute rounded-full border border-dashed border-ink/10" style={{ left: `${50 - r}%`, top: `${50 - r}%`, width: `${r * 2}%`, height: `${r * 2}%` }}>
                <span className="absolute top-0 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--k-hcard-bg)] px-2 text-[10px] text-faint">{["this week", "this month", "earlier"][i]}</span>
              </span>
            ))}
            <div className="absolute top-1/2 left-1/2 size-[19%] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-full ring-4 ring-[var(--k-hcard-bg)] shadow-lg">
              <AmmaPortrait live={false} ring="grey" round label={false} zoom={1.6} elderId={elderId} className="!aspect-square h-full w-full" />
            </div>
            {spots.map(({ p, r, x, y, size }) => (
              <button
                key={p.personId}
                onClick={() => setSel(p.personId)}
                title={`${p.name}${p.relation ? ` · ${p.relation}` : ""}`}
                className={cx("group absolute -translate-x-1/2 -translate-y-1/2 transition duration-300 hover:z-10 hover:scale-110", r === 2 && "opacity-60 hover:opacity-100")}
                style={{ left: `${x}%`, top: `${y}%` }}
              >
                <span className={cx("grid place-items-center rounded-full font-semibold ring-2 transition", TONE[p.feeling].bubble, sel === p.personId && "ring-4 ring-saffron shadow-[0_8px_24px_-8px_rgba(242,103,31,.7)]")} style={{ width: size, height: size, fontSize: size * 0.3 }}>
                  {initials(p.name)}
                </span>
                <span className="absolute top-full left-1/2 mt-1 -translate-x-1/2 text-[11px] font-medium whitespace-nowrap">{p.name.split(" ")[0]}</span>
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
            {(["warm", "neutral", "worried"] as const).map((k) => <span key={k} className="flex items-center gap-1.5"><span className={cx("size-2.5 rounded-full", TONE[k].dot)} />{TONE[k].label}</span>)}
            <span>· bigger = mentioned more</span>
          </div>
        </section>

        <section className="k-hcard flex flex-col p-6 lg:col-span-5">
          <div className="flex items-center gap-3">
            <span className={cx("grid size-12 shrink-0 place-items-center rounded-full text-[16px] font-semibold ring-2", TONE[person.feeling].bubble)}>{initials(person.name)}</span>
            <div className="min-w-0">
              <p className="text-[19px] font-medium tracking-[-0.02em]">{person.name}</p>
              <p className="text-[12.5px] text-muted"><span className="capitalize">{person.relation ?? "someone they know"}</span> · last mentioned {ago(person.daysSince)}</p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-1.5">
            {person.places.map((pl) => <span key={pl} className="flex items-center gap-1 rounded-full bg-ink/[0.05] px-2.5 py-1 text-[11.5px] capitalize"><MapPin className="size-3" />{pl}</span>)}
            <span className="flex items-center gap-1 rounded-full bg-ink/[0.05] px-2.5 py-1 text-[11.5px]"><Users className="size-3" />{person.mentions} mention{person.mentions === 1 ? "" : "s"}</span>
          </div>
          <div className="mt-4 rounded-[18px] bg-saffron-soft p-4">
            <p className="flex items-center gap-1.5 text-[12px] font-semibold text-saffron"><MessageCircleQuestion className="size-4" />Ask {n} about it</p>
            <p className="mt-1 text-[14px] leading-snug">{person.ask}</p>
          </div>
          <p className="mt-5 mb-2 text-[12px] font-semibold text-muted">What {n} said</p>
          <ul className="space-y-2.5">
            {person.recent.map((m, i) => (
              <li key={i} className="flex gap-3 text-[13px]">
                <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", TONE[(m.feeling === "upset" ? "worried" : m.feeling) as keyof typeof TONE]?.dot ?? "bg-faint")} />
                <span><b className="font-semibold">{day(m.date)}</b> <span className="text-muted">· {HOW[m.how] ?? m.how}</span>{m.note ? <><br />{m.note}</> : null}</span>
              </li>
            ))}
          </ul>
          {quiet.length > 0 && (
            <div className="mt-auto pt-5">
              <p className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-muted"><Phone className="size-3.5" />Not mentioned in 3+ weeks</p>
              <div className="flex flex-wrap gap-1.5">
                {quiet.map((p) => <button key={p.personId} onClick={() => setSel(p.personId)} className="rounded-full border border-sand px-2.5 py-1 text-[12px] hover:bg-ink/[0.04]">{p.name}</button>)}
              </div>
            </div>
          )}
        </section>
      </div>
      <p className="text-[12px] text-faint">Built from what {n} says in calls. Only names {n} mentions are kept, never phone numbers, and it follows {n}&apos;s privacy choices.</p>
    </div>
  );
}
