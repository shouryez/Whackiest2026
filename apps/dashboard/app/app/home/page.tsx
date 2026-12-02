"use client";
import { ArrowDown, CalendarDays, Check, FileText, FlaskConical, ReceiptIndianRupee } from "lucide-react";
import { useState } from "react";
import { BillsPanel, type AutomationsData } from "@/components/Automations";
import { Fact, FocusShell, FocusTile } from "@/components/FocusPanel";
import { Glyph } from "@/components/glyph";
import { HouseholdBoard } from "@/components/Household";
import { Button, PageTitle, Tile, cx } from "@/components/ui";
import { useElder } from "@/lib/elder";
import { useApi, useLive } from "@/lib/live";

type HomeSummary = {
  hisaab: { month: string; total: number; lines: { service: { serviceId: string; name: string; kind: string }; amount: number; absent: number; extra: number; detail: string; paid?: { amount?: number; paidBy: string } }[] };
  labs: { testId: string; name: string; due: boolean; booked: boolean; dueOn: string; overdueDays: number; fasting?: boolean; nextBooked?: string; lastDone?: string }[];
  fasts: { date: string; occasion?: string }[];
  fastingPlan: { text: string; setBy: string } | null;
  diabetesMeds: string[];
};
type FocusId = "hisaab" | "bills" | "labs" | "fast";

const rupees = (v: number) => `₹${Math.round(v).toLocaleString("en-IN")}`;
const SHARE = ["var(--k-c1)", "var(--k-c2)", "var(--k-c3)", "var(--k-c4)", "var(--k-c5)"];
const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export default function HouseholdPage() {
  const { elderId, n } = useElder();
  const { data } = useApi<HomeSummary>(`/elders/${elderId}/home`);
  const { data: auto, reload: reloadBills } = useApi<AutomationsData>(`/elders/${elderId}/automations`);
  const { bump } = useLive();
  const [focus, setFocus] = useState<FocusId | null>(null);
  const bills = auto?.bills;
  const month = data ? new Intl.DateTimeFormat("en-IN", { month: "long", timeZone: "UTC" }).format(new Date(`${data.hisaab.month}-01T00:00:00Z`)) : "";
  const fast = data?.fasts[0];
  const lines = data?.hisaab.lines ?? [];
  const paidSum = lines.reduce((t, l) => t + (l.paid ? l.paid.amount ?? l.amount : 0), 0);
  const toPay = lines.reduce((t, l) => t + (l.paid ? 0 : l.amount), 0);
  const labsDue = (data?.labs ?? []).filter((l) => l.due && !l.booked);
  const labsBooked = (data?.labs ?? []).filter((l) => l.booked);
  const close = () => setFocus(null);
  const openSection = (id: string) => { close(); setTimeout(() => jump(id), 250); };

  return (
    <div className="space-y-6">
      <PageTitle kicker="Household · Ghar" title={<>Her home, <span className="k-grad-text font-serif font-normal italic">running smoothly</span>.</>}
        sub={`The maid, the milk, the newspaper, counted from ${n}'s own words, with the exact amount on pay day. Lab tests booked at home, and her doctor's plan for fasting days repeated word for word.`} />

      {/* ---------- four tiles that open into focus panels ---------- */}
      <div className="stagger grid grid-cols-2 gap-4 xl:grid-cols-4">
        <FocusTile id="hisaab" onOpen={() => setFocus("hisaab")}>
          <Tile label={`Hisaab · ${month || "this month"}`} value={data ? rupees(data.hisaab.total) : "—"} foot={data ? `${lines.filter((l) => l.paid).length} of ${lines.length} paid` : ""} icon={ReceiptIndianRupee} tone="saffron" />
        </FocusTile>
        <FocusTile id="bills" onOpen={() => setFocus("bills")}>
          <Tile label="Bills due" value={bills ? rupees(bills.stats.dueTotal) : "—"} foot={bills?.due[0] ? `${bills.due[0].dueLabel ?? "next"} · ${bills.due.length} bill${bills.due.length === 1 ? "" : "s"}` : "nothing due"} icon={FileText} tone={bills?.due.some((b) => b.overdue) ? "danger" : "teal"} />
        </FocusTile>
        <FocusTile id="labs" onOpen={() => setFocus("labs")}>
          <Tile label="Lab tests due" value={data ? labsDue.length : "—"} foot={data ? `${labsBooked.length} booked at home` : ""} icon={FlaskConical} tone="rose" />
        </FocusTile>
        <FocusTile id="fast" onOpen={() => setFocus("fast")}>
          <Tile label="Next fasting day" value={fast ? <span className="text-[1.35rem]">{new Date(`${fast.date}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span> : "—"} foot={fast?.occasion ?? "her doctor's plan is ready"} icon={CalendarDays} tone="navy" />
        </FocusTile>
      </div>

      {/* ---------- hisaab, in focus ---------- */}
      <FocusShell open={focus === "hisaab" ? "hisaab" : null} onClose={close} icon={ReceiptIndianRupee} kicker={`Counted from ${n}'s calls`} title={`Hisaab · ${month}`}
        action={<Button size="sm" variant="secondary" icon={ArrowDown} onClick={() => openSection("hisaab")}>Open the full hisaab</Button>}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Fact label="This month" value={rupees(data?.hisaab.total ?? 0)} sub={`${lines.length} ${lines.length === 1 ? "person" : "people"} and services`} />
          <Fact label="Paid" value={<span className="text-forest">{rupees(paidSum)}</span>} sub={`${lines.filter((l) => l.paid).length} of ${lines.length} settled`} />
          <Fact label="Still to pay" value={<span className={cx(toPay > 0 && "text-saffron")}>{rupees(toPay)}</span>} sub={toPay > 0 ? "on pay day" : "all settled"} />
        </div>
        <ul className="mt-5 space-y-2.5">
          {lines.map((l, i) => (
            <li key={l.service.serviceId} className="rounded-[18px] border border-sand bg-paper-2 p-3.5">
              <div className="flex items-center gap-3">
                <Glyph name={l.service.kind} size="sm" />
                <span className="min-w-0 flex-1"><b className="block truncate text-[14px]">{l.service.name}</b><span className="block truncate text-[12px] text-muted">{l.detail}</span></span>
                <span className="text-[1.1rem] font-semibold tabular">{rupees(l.amount)}</span>
                {l.paid ? <span className="inline-flex items-center gap-1 rounded-full bg-forest-soft px-2 py-0.5 text-[11px] font-semibold text-forest"><Check className="size-3" />paid</span> : <span className="rounded-full bg-saffron-soft px-2 py-0.5 text-[11px] font-semibold text-saffron">to pay</span>}
              </div>
              {(data?.hisaab.total ?? 0) > 0 && <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-ink/[0.06]"><div className="h-full rounded-full" style={{ width: `${(l.amount / data!.hisaab.total) * 100}%`, background: SHARE[i % SHARE.length] }} /></div>}
              {(l.absent > 0 || l.extra > 0) && <p className="mt-1.5 text-[11.5px] text-muted">{l.absent > 0 && <>{l.absent} day{l.absent === 1 ? "" : "s"} missed</>}{l.absent > 0 && l.extra > 0 && " · "}{l.extra > 0 && <>{l.extra} extra</>}</p>}
            </li>
          ))}
          {!lines.length && <p className="text-[13px] text-muted">No household help added yet.</p>}
        </ul>
      </FocusShell>

      {/* ---------- bills, in focus ---------- */}
      <FocusShell open={focus === "bills" ? "bills" : null} onClose={close} icon={FileText} kicker="Bills she or you sent in" title="Bills due"
        action={<Button size="sm" variant="secondary" icon={ArrowDown} onClick={() => openSection("bills")}>Open bills</Button>}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Fact label="Due now" value={rupees(bills?.stats.dueTotal ?? 0)} sub={`${bills?.due.length ?? 0} bill${bills?.due.length === 1 ? "" : "s"}`} />
          <Fact label="Overdue" value={<span className={cx(bills?.due.some((b) => b.overdue) && "text-danger")}>{bills?.due.filter((b) => b.overdue).length ?? 0}</span>} sub="past the due date" />
          <Fact label="Paid this month" value={rupees(bills?.stats.paidThisMonth ?? 0)} />
        </div>
        <ul className="mt-5 space-y-2.5">
          {(bills?.due ?? []).map((b) => (
            <li key={b.billId} className={cx("flex items-center gap-3 rounded-[18px] border bg-paper-2 p-3.5", b.overdue ? "border-danger/30" : "border-sand")}>
              <span className={cx("grid size-9 shrink-0 place-items-center rounded-[11px]", b.overdue ? "bg-danger-soft text-danger" : "bg-teal-soft text-teal")}><FileText className="size-4" /></span>
              <span className="min-w-0 flex-1"><b className="block truncate text-[14px]">{b.provider}</b><span className="block truncate text-[12px] text-muted">{b.dueLabel ?? b.dueDate ?? "due"} · {b.payer === "elder" ? `${n} pays` : "family pays"}</span></span>
              <span className="text-[1.1rem] font-semibold tabular">{b.amount !== undefined ? rupees(b.amount) : "—"}</span>
              {b.overdue && <span className="rounded-full bg-danger-soft px-2 py-0.5 text-[11px] font-semibold text-danger">overdue</span>}
            </li>
          ))}
          {!bills?.due.length && <p className="text-[13px] text-muted">Nothing due right now.</p>}
        </ul>
      </FocusShell>

      {/* ---------- lab tests, in focus ---------- */}
      <FocusShell open={focus === "labs" ? "labs" : null} onClose={close} icon={FlaskConical} kicker="Booked by phone with her lab" title="Lab tests at home"
        action={<Button size="sm" variant="secondary" icon={ArrowDown} onClick={() => openSection("labs")}>Open lab tests</Button>}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Fact label="Due, not booked" value={<span className={cx(labsDue.length > 0 && "text-danger")}>{labsDue.length}</span>} sub={labsDue.map((t) => t.name).join(", ") || "nothing due"} />
          <Fact label="Booked at home" value={labsBooked.length} sub={labsBooked.map((t) => t.name).join(", ") || "none booked"} />
        </div>
        <ul className="mt-5 space-y-2">
          {(data?.labs ?? []).map((t) => (
            <li key={t.testId} className="flex items-center gap-3 rounded-[18px] border border-sand bg-paper-2 px-3.5 py-3">
              <span className={cx("size-2.5 shrink-0 rounded-full", t.booked ? "bg-navy" : t.due ? "bg-danger" : "bg-forest")} />
              <span className="min-w-0 flex-1"><b className="text-[14px]">{t.name}</b><span className="block text-[12px] text-muted">{t.booked ? `home collection ${t.nextBooked?.replace("T", " ") ?? ""}` : t.due ? `due${t.overdueDays ? ` · ${t.overdueDays} days overdue` : ""}` : `next ${t.dueOn}`}{t.fasting ? " · fasting" : ""}{t.lastDone ? ` · last ${t.lastDone}` : ""}</span></span>
            </li>
          ))}
        </ul>
      </FocusShell>

      {/* ---------- fasting, in focus ---------- */}
      <FocusShell open={focus === "fast" ? "fast" : null} onClose={close} icon={CalendarDays} kicker={data?.diabetesMeds.length ? `She takes ${data.diabetesMeds.join(", ")}` : "No diabetes medicines"} title="Fasting days"
        action={<Button size="sm" variant="secondary" icon={ArrowDown} onClick={() => openSection("fasting")}>Open fasting plan</Button>}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Fact label="Next fasting day" value={fast ? new Date(`${fast.date}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) : "—"} sub={fast?.occasion ?? "none noted yet"} />
          <Fact label="Fasts coming up" value={data?.fasts.length ?? 0} sub={data?.fasts.map((f) => f.occasion ?? f.date).join(", ") || "—"} />
        </div>
        <div className="mt-5 rounded-[18px] border border-sand bg-paper-2 p-4">
          <p className="text-[12px] text-muted">Her doctor&apos;s plan for fast days{data?.fastingPlan ? ` · set by ${data.fastingPlan.setBy}` : ""}</p>
          <p className="mt-1.5 text-[15px] leading-relaxed font-medium">{data?.fastingPlan?.text ?? "No plan saved yet. Add it in the Fasting days card below."}</p>
        </div>
      </FocusShell>

      <HouseholdBoard elderId={elderId} n={n} />
      <section id="bills" className="scroll-mt-24">
        <h2 className="mb-3 text-[1.25rem] font-medium tracking-[-0.03em]">Bills</h2>
        {bills ? <BillsPanel data={bills} elderId={elderId} n={n} onDone={() => { reloadBills(); bump(); }} /> : null}
      </section>
    </div>
  );
}
