"use client";
import type { HealthCheck, HouseholdService, LabTest, ServiceLog } from "@kaiseho/shared";
import { CalendarDays, Check, FlaskConical, HeartPulse, Plus, Save, Wallet } from "lucide-react";
import { useState } from "react";
import { api, post } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useApi, useLive } from "@/lib/live";
import { Glyph } from "./glyph";
import { Badge, Button, Card, CardHeader, Empty, Skeleton, cx } from "./ui";

/** Household (Ghar): the hisaab of the people who keep her home running, lab tests at home, fasting days. */
interface Line { service: HouseholdService; expected: number; absent: number; extra: number; units: number; amount: number; detail: string; paid?: { amount: number; paidBy: string; paidAt: string } }
interface HomeData {
  hisaab: { month: string; lines: Line[]; total: number };
  services: HouseholdService[];
  logs: ServiceLog[];
  labs: (LabTest & { dueOn: string; due: boolean; overdueDays: number; booked: boolean })[];
  fasts: { date: string; occasion?: string }[];
  fastingPlan: { text: string; setBy: string; setAt: string } | null;
  diabetesMeds: string[];
  healthChecks: HealthCheck[];
}
const SHARE = ["var(--k-c1)", "var(--k-c2)", "var(--k-c3)", "var(--k-c4)", "var(--k-c5)"];
const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const monthLabel = (m: string) => new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const prevMonth = (m: string) => { const d = new Date(`${m}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };

/** A month calendar strip: every day with its date and weekday, coloured by whether they came, plus a one-line summary. */
function Attendance({ s, logs, month }: { s: HouseholdService; logs: ServiceLog[]; month: string }) {
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const today = new Date().toISOString().slice(0, 10);
  const mon = new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
  const cells = Array.from({ length: days }, (_, i) => {
    const d = `${month}-${String(i + 1).padStart(2, "0")}`;
    const l = logs.find((x) => x.serviceId === s.serviceId && x.date === d);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    const off = s.days.length > 0 && !s.days.includes(dow);
    const state = d > today ? "future" : l?.status === "absent" ? "absent" : l?.status === "extra" ? "extra" : off ? "off" : "came";
    return { d, day: i + 1, dow, state, today: d === today };
  });
  const list = (st: string) => cells.filter((c) => c.state === st).map((c) => c.day);
  const absent = list("absent"), extra = list("extra"), came = list("came").length + extra.length;
  const fmt = (xs: number[]) => `${xs.join(", ")} ${mon}`;
  const STYLE: Record<string, string> = {
    came: "bg-forest-soft text-forest",
    absent: "bg-danger text-white shadow-[0_4px_10px_-4px_var(--k-danger)]",
    extra: "bg-saffron text-on-saffron",
    off: "bg-ink/[0.05] text-faint",
    future: "border border-dashed border-[var(--k-line-strong)] text-faint",
  };
  const WORD: Record<string, string> = { came: "came", absent: "didn't come", extra: "came · extra", off: "day off", future: "not yet" };
  return (
    <div className="mt-3">
      <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] gap-[3px] sm:grid-cols-[repeat(31,minmax(0,1fr))]" aria-label={`${s.name}, day by day`}>
        {cells.map((c) => (
          <span key={c.d} title={`${new Date(`${c.d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}: ${WORD[c.state]}`}
            className={cx("flex flex-col items-center justify-center rounded-[7px] py-1 leading-none transition hover:scale-110", STYLE[c.state], c.today && "ring-2 ring-ink/40 ring-offset-1 ring-offset-[var(--k-hcard-bg)]")}>
            <span className="text-[8.5px] font-medium opacity-70">{"SMTWTFS"[c.dow]}</span>
            <span className="mt-0.5 text-[11px] font-semibold tabular">{c.day}</span>
          </span>
        ))}
      </div>
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
        <span><b className="font-semibold text-forest">{came}</b> day{came === 1 ? "" : "s"} came</span>
        {absent.length > 0 ? <span><b className="font-semibold text-danger">{absent.length} missed</b> · {fmt(absent)}</span> : <span>no days missed</span>}
        {extra.length > 0 && <span><b className="font-semibold text-saffron">{extra.length} extra</b> · {fmt(extra)}</span>}
      </p>
    </div>
  );
}

function AddService({ elderId, onDone }: { elderId: string; onDone: () => void }) {
  const [kind, setKind] = useState("maid");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const perUnit = kind === "milk" || kind === "newspaper";
  return (
    <form className="mt-4 grid grid-cols-1 gap-2 rounded-2xl bg-ink/[0.03] p-3 ring-1 ring-sand sm:grid-cols-[auto_1fr_auto_auto]" onSubmit={async (e) => {
      e.preventDefault(); setErr(null);
      try { await post(`/elders/${elderId}/home/services`, { kind, name: name || kind, ...(perUnit ? { rate: Number(amount), dailyQty: 1 } : { monthly: Number(amount), paidLeaves: 2 }) }); setName(""); setAmount(""); onDone(); }
      catch (x) { setErr((x as Error).message); }
    }}>
      <select value={kind} onChange={(e) => setKind(e.target.value)} className="h-9 rounded-full border border-sand-deep bg-paper px-3 text-[13px]">
        {["maid", "cook", "milk", "newspaper", "driver", "watchman", "other"].map((k) => <option key={k} value={k}>{k}</option>)}
      </select>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder={perUnit ? "e.g. Nandini milk" : "e.g. Sunita"} className="h-9 rounded-full border border-sand-deep bg-paper px-3 text-[13px] outline-none focus:border-saffron" />
      <input value={amount} onChange={(e) => setAmount(e.target.value)} type="number" placeholder={perUnit ? "₹ per unit" : "₹ per month"} className="h-9 w-32 rounded-full border border-sand-deep bg-paper px-3 text-[13px] outline-none focus:border-saffron" />
      <Button size="sm" icon={Plus} disabled={!amount}>Add</Button>
      {err && <p className="text-[12px] text-danger sm:col-span-4">{err}</p>}
    </form>
  );
}

export function HouseholdBoard({ elderId, n }: { elderId: string; n: string }) {
  // First week of a month: open on last month (the full count, ready to pay).
  const [month, setMonth] = useState<string | undefined>(() => (new Date().getDate() <= 7 ? prevMonth(new Date().toISOString().slice(0, 7)) : undefined));
  const { data, reload } = useApi<HomeData>(`/elders/${elderId}/home${month ? `?month=${month}` : ""}`);
  const { bump } = useLive();
  const [plan, setPlan] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  if (!data) return <div className="grid grid-cols-1 gap-5 lg:grid-cols-12"><Skeleton className="h-80 lg:col-span-7" /><Skeleton className="h-80 lg:col-span-5" /></div>;
  const m = data.hisaab.month;
  const current = new Date().toISOString().slice(0, 7);
  const due = data.labs.filter((t) => t.due && !t.booked);
  const act = async (fn: () => Promise<unknown>, note?: string) => { await fn(); if (note) setMsg(note); reload(); bump(); };
  const paidSum = data.hisaab.lines.reduce((t, l) => t + (l.paid ? l.paid.amount ?? l.amount : 0), 0);
  const toPay = data.hisaab.lines.reduce((t, l) => t + (l.paid ? 0 : l.amount), 0);
  const absences = data.hisaab.lines.reduce((t, l) => t + l.absent, 0);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section id="hisaab" className="k-hcard scroll-mt-24 p-5 sm:p-7 lg:col-span-7">
          {/* header */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="grid size-11 place-items-center rounded-[14px] bg-saffron-soft text-saffron"><Wallet className="size-5" /></span>
              <div>
                <p className="text-[12px] text-muted">Counted from {n}&apos;s calls · only absences are noted</p>
                <h2 className="text-[1.15rem] font-semibold tracking-[-0.02em]">Ghar ka hisaab · {monthLabel(m)}</h2>
              </div>
            </div>
            <div className="inline-flex rounded-full bg-ink/[0.05] p-1">{[current, prevMonth(current)].map((x) => <button key={x} onClick={() => setMonth(x === current ? undefined : x)} className={cx("rounded-full px-3 py-1 text-[12px] font-semibold transition", (month ?? current) === x ? "bg-[var(--k-hcard-bg)] text-ink shadow-sm" : "text-muted hover:text-ink")}>{x === current ? "This month" : "Last month"}</button>)}</div>
          </div>

          {/* the total, who it goes to, and what's left to pay */}
          <div className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div>
              <p className="flex items-baseline gap-2 text-[2.8rem] leading-none font-light tracking-[-0.05em] tabular">{rupees(data.hisaab.total)}<span className="text-[13px] tracking-normal text-muted">{m === current ? "so far" : "for the month"}</span></p>
              {data.hisaab.total > 0 && (
                <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-ink/[0.06]">
                  {data.hisaab.lines.filter((l) => l.amount > 0).map((l, i) => <span key={l.service.serviceId} title={`${l.service.name}: ${rupees(l.amount)}`} style={{ width: `${(l.amount / data.hisaab.total) * 100}%`, background: SHARE[i % SHARE.length] }} className="h-full border-r-2 border-[var(--k-hcard-bg)] last:border-r-0" />)}
                </div>
              )}
              <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1">
                {data.hisaab.lines.filter((l) => l.amount > 0).map((l, i) => <span key={l.service.serviceId} className="inline-flex items-center gap-1.5 text-[12px] text-muted"><span className="size-2 rounded-full" style={{ background: SHARE[i % SHARE.length] }} />{l.service.name}</span>)}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 sm:w-[300px]">
              <div className="rounded-[16px] bg-forest-soft px-3 py-2.5"><p className="text-[11px] text-muted">Paid</p><p className="text-[15px] font-semibold text-forest tabular">{rupees(paidSum)}</p></div>
              <div className={cx("rounded-[16px] px-3 py-2.5", toPay > 0 ? "bg-saffron-soft" : "bg-ink/[0.04]")}><p className="text-[11px] text-muted">To pay</p><p className={cx("text-[15px] font-semibold tabular", toPay > 0 && "text-saffron")}>{rupees(toPay)}</p></div>
              <div className="rounded-[16px] bg-ink/[0.04] px-3 py-2.5"><p className="text-[11px] text-muted">Days missed</p><p className="text-[15px] font-semibold tabular">{absences}</p></div>
            </div>
          </div>

          {/* one row per person */}
          <ul className="mt-6 divide-y divide-[var(--k-line)] border-t border-[var(--k-line)]">
            {data.hisaab.lines.length === 0 && <li className="py-4"><Empty icon={Wallet} title="No household help yet">Add her maid, cook, milk or newspaper below. {n} mentions it in her call; KaiseHo keeps the count.</Empty></li>}
            {data.hisaab.lines.map((l) => (
              <li key={l.service.serviceId} className="py-4">
                <div className="flex items-center gap-3">
                  <Glyph name={l.service.kind} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14.5px] font-semibold">{l.service.name}</span>
                    <span className="block truncate text-[12px] text-muted">{l.detail}</span>
                  </span>
                  <span className="text-[1.2rem] font-semibold tracking-[-0.02em] tabular">{rupees(l.amount)}</span>
                  {l.paid
                    ? <span className="inline-flex items-center gap-1 rounded-full bg-forest-soft px-2.5 py-1 text-[11.5px] font-semibold text-forest"><Check className="size-3.5" />Paid · {l.paid.paidBy}</span>
                    : <Button size="sm" icon={Check} onClick={() => act(() => post(`/elders/${elderId}/home/paid`, { serviceId: l.service.serviceId, month: m }))}>Mark paid</Button>}
                </div>
                <Attendance s={l.service} logs={data.logs} month={m} />
                {m === current && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    <button onClick={() => act(() => post(`/elders/${elderId}/home/log`, { serviceId: l.service.serviceId, status: "absent" }), `${l.service.name}: absent today noted`)} className="rounded-full border border-[var(--k-line)] px-2.5 py-1 text-[11.5px] font-medium text-muted transition hover:border-danger/40 hover:bg-danger-soft hover:text-danger">Didn&apos;t come today</button>
                    {l.service.pay.type === "per_unit" && <button onClick={() => act(() => post(`/elders/${elderId}/home/log`, { serviceId: l.service.serviceId, status: "extra", qty: 1 }), "Extra noted")} className="rounded-full border border-[var(--k-line)] px-2.5 py-1 text-[11.5px] font-medium text-muted transition hover:border-saffron/40 hover:bg-saffron-soft hover:text-saffron">+1 extra</button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {msg && <p className="mt-1 text-[12px] text-forest">{msg}</p>}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--k-line)] pt-4">
            <p className="flex flex-wrap items-center gap-3 text-[11px] text-muted"><span className="inline-flex items-center gap-1"><span className="size-3 rounded-[4px] bg-forest-soft ring-1 ring-forest/30" />came</span><span className="inline-flex items-center gap-1"><span className="size-3 rounded-[4px] bg-danger" />didn&apos;t come</span><span className="inline-flex items-center gap-1"><span className="size-3 rounded-[4px] bg-saffron" />extra</span><span className="inline-flex items-center gap-1"><span className="size-3 rounded-[4px] bg-ink/[0.06]" />day off</span><span className="inline-flex items-center gap-1"><span className="size-3 rounded-[4px] border border-dashed border-[var(--k-line-strong)]" />not yet</span></p>
            <button onClick={() => setAdding((v) => !v)} className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-saffron hover:underline"><Plus className="size-3.5" />{adding ? "Close" : "Add someone"}</button>
          </div>
          {adding && <AddService elderId={elderId} onDone={() => { reload(); setAdding(false); }} />}
        </section>

        <div className="space-y-5 lg:col-span-5">
          <Card className="scroll-mt-24" id="labs">
            <CardHeader icon={FlaskConical} tone="navy" kicker="Booked by phone with her lab · she's told when to stop eating" title="Lab tests at home" />
            <div className="space-y-2">
              {data.labs.map((t) => (
                <div key={t.testId} className="flex items-center gap-3 rounded-2xl bg-paper/70 px-3.5 py-2.5 ring-1 ring-sand">
                  <span className={cx("size-2.5 rounded-full", t.booked ? "bg-navy" : t.due ? "bg-danger" : "bg-forest")} />
                  <span className="min-w-0 flex-1"><b className="text-[13.5px]">{t.name}</b><span className="block text-[11.5px] text-muted">{t.booked ? `home collection ${t.nextBooked?.replace("T", " ")}` : t.due ? `due${t.overdueDays ? ` · ${t.overdueDays} days overdue` : ""}` : `next ${t.dueOn}`}{t.fasting ? " · fasting" : ""}{t.lastDone ? ` · last ${t.lastDone}` : ""}</span></span>
                  {t.due && !t.booked && <button onClick={() => act(() => post(`/elders/${elderId}/labs/${t.testId}/done`), `${t.name} marked done`)} className="text-[11.5px] text-muted underline decoration-dotted">done</button>}
                </div>
              ))}
            </div>
            {due.length > 0 && <Button className="mt-3 w-full" icon={FlaskConical} onClick={() => act(() => post(`/elders/${elderId}/labs/book`, { testIds: due.map((t) => t.testId) }), "KaiseHo will call the lab (see Errands)")}>Book home collection: {due.map((t) => t.name).join(", ")}</Button>}
          </Card>

          <Card className="scroll-mt-24" id="fasting">
            <CardHeader icon={CalendarDays} tone="saffron" kicker={data.diabetesMeds.length ? `She takes ${data.diabetesMeds.join(", ")}` : "No diabetes medicines"} title="Fasting days" />
            <p className="text-[12.5px] text-muted">When {n} says “kal Ekadashi ka vrat hai”, the family is told and her call repeats her doctor&apos;s plan, word for word. KaiseHo never changes a dose itself.</p>
            <textarea value={plan ?? data.fastingPlan?.text ?? ""} onChange={(e) => setPlan(e.target.value)} rows={2} placeholder="Her doctor's plan for fast days, e.g. 'Skip Glimepiride; take Metformin only after the evening meal.'" className="mt-2 w-full resize-none rounded-2xl border border-sand-deep bg-paper/70 px-3 py-2 text-[13px] outline-none focus:border-saffron" />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button size="sm" icon={Save} disabled={!plan || plan.length < 10} onClick={() => act(() => api(`/elders/${elderId}/fasting-plan`, { method: "PUT", body: JSON.stringify({ text: plan }) }), "Fasting plan saved")}>Save plan</Button>
              <Button size="sm" variant="secondary" onClick={() => act(() => post(`/elders/${elderId}/fast`, { occasion: "Ekadashi" }), "Fast noted for tomorrow")}>She&apos;s fasting tomorrow</Button>
              {data.fastingPlan && <span className="text-[11px] text-muted">set by {data.fastingPlan.setBy} {timeAgo(data.fastingPlan.setAt)}</span>}
            </div>
            {data.fasts.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{data.fasts.map((f) => <Badge key={f.date} tone="saffron">{f.date}{f.occasion ? ` · ${f.occasion}` : ""}</Badge>)}</div>}
          </Card>

          <Card>
            <CardHeader icon={HeartPulse} tone="rose" kicker="Sehat Didi · symptoms and the stroke check" title="Health checks" />
            {data.healthChecks.length ? data.healthChecks.map((h) => (
              <div key={h.checkId} className="mb-2 rounded-2xl bg-paper/70 px-3.5 py-2.5 ring-1 ring-sand">
                <div className="flex items-center gap-2"><Badge tone={h.outcome === "emergency" ? "danger" : h.outcome === "doctor_soon" ? "saffron" : "forest"}>{h.outcome.replace("_", " ")}</Badge><span className="text-[11.5px] text-muted">{timeAgo(h.createdAt)}</span></div>
                <p className="mt-1 text-[13px]">{h.symptom}</p>
                {h.fast && (h.fast.face || h.fast.arms || h.fast.speech) && <p className="text-[11.5px] text-muted">Smile: {h.fast.face ?? "–"} · Arms: {h.fast.arms ?? "–"} · Speech: {h.fast.speech ?? "–"}</p>}
                {h.redFlags.length > 0 && <p className="text-[11.5px] text-danger">{h.redFlags.join(" · ")}</p>}
              </div>
            )) : <p className="text-[13px] text-muted">No checks yet. When {n} mentions a symptom, Saathi hands the call to Sehat Didi for a 1-minute check.</p>}
          </Card>
        </div>
      </div>
    </div>
  );
}
