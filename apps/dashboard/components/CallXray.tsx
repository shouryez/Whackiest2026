"use client";
/**
 * Call X-ray: the whole KaiseHo pipeline, lighting up as a call happens (or replaying a recorded one).
 * Her phone → the voice agent team (with hand-offs) → an MCP tool call (risk tier, time taken)
 * → KaiseHo's policy gate (approved / blocked) → everything it sets off: the database, Telegram,
 * the errands agent phoning a shop, the clinic agent, family briefing calls, reminders.
 * Left: the "Context X-ray", everything the agent was told before saying hello.
 */
import { Activity, Bell, Brain, Building2, Database, Expand, Gauge, HeartPulse, ListChecks, Pause, Phone, PhoneCall, Play, Radio, Rewind, Shield, ShieldCheck, ShieldX, Shrink, Store, User, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cx } from "@/components/ui";
import { api, post } from "@/lib/api";
import { useApi, useLive } from "@/lib/live";

// ---------------------------------------------------------------- the model

type NodeId = "phone" | "saathi" | "sehat" | "chaukidar" | "munshi" | "mcp" | "gate" | "db" | "telegram" | "shop" | "clinic" | "family" | "reminder";
export interface Ev { type: string; label?: string; tool?: string; tier?: string; ms?: number; actor?: string; status?: string; to?: string; relation?: string; agents?: string[]; ok?: boolean; t?: number }

const AGENT_OF: Record<string, NodeId> = {
  log_symptom_check: "sehat", check_scam: "chaukidar", report_scam_loss: "chaukidar",
  note_bill: "munshi", log_life_certificate: "munshi", log_scheme_status: "munshi",
};
const EFFECT_OF: Record<string, NodeId[]> = {
  request_errand: ["shop"], reschedule_errand: ["shop"], confirm_errand_delivered: ["shop"], connect_shop: ["shop"],
  request_appointment: ["clinic"], change_appointment: ["clinic"], after_visit: ["clinic", "telegram"],
  send_family_message: ["telegram"], message_family: ["telegram"], relay_wish: ["telegram"], connect_family: ["family"],
  raise_emergency: ["telegram", "family"], check_scam: ["telegram"], report_scam_loss: ["telegram", "family"], log_symptom_check: ["telegram"],
  set_reminder: ["reminder"], request_callback: ["reminder"], update_call_preferences: ["reminder"],
  log_vital: ["telegram"],
};
const SHOP_TOOLS = ["confirm_order", "answer_question", "report_callback", "report_unavailable", "report_wrong_number", "note_shop_fact", "note_vendor_request"];
const CLINIC_TOOLS = ["confirm_appointment", "report_no_slot", "confirm_cancellation"];
const AGENT_NAME: Record<string, NodeId> = { Saathi: "saathi", "Sehat Didi": "sehat", Chaukidar: "chaukidar", "Munshi ji": "munshi" };

interface State {
  live: boolean; agent: NodeId; lit: Record<string, number>; edges: Record<string, number>;
  counts: Record<string, number>; lastTool?: { name: string; tier?: string; ms?: number; ok: boolean }; tiers: Record<string, number>;
  blocked: number; notes: Partial<Record<NodeId, string>>; log: (Ev & { at: number })[]; bubbles: { who: "agent" | "elder"; text: string; at: number }[];
}
const initial = (): State => ({ live: false, agent: "saathi", lit: {}, edges: {}, counts: {}, tiers: {}, blocked: 0, notes: {}, log: [], bubbles: [] });

/** One event → which boxes and wires light up (pure, shared by live and replay). */
export function reduce(s: State, e: Ev, now: number): State {
  const n: State = { ...s, lit: { ...s.lit }, edges: { ...s.edges }, counts: { ...s.counts }, tiers: { ...s.tiers }, notes: { ...s.notes }, log: [{ ...e, at: now }, ...s.log].slice(0, 60) };
  const light = (...ids: NodeId[]) => ids.forEach((id) => { n.lit[id] = now; n.counts[id] = (n.counts[id] ?? 0) + 1; });
  const wire = (a: NodeId, b: NodeId) => { n.edges[`${a}>${b}`] = now; };
  switch (e.type) {
    case "call.ringing": case "call.in_progress":
      n.live = true; n.agent = "saathi"; light("phone", "saathi"); wire("phone", "saathi"); n.notes.phone = e.type === "call.ringing" ? "ringing…" : "on the call"; break;
    case "call.ended":
      n.live = false; light("phone"); n.notes.phone = e.label?.replace(/^🔚\s*/, "") ?? "call ended"; break;
    case "agent.switched": {
      const last = e.agents?.at(-1); const id = last ? AGENT_NAME[last] : undefined;
      if (id) { wire(n.agent, id); n.agent = id; light(id); } break;
    }
    case "tool.rejected":
      n.blocked += 1; light("gate"); wire("mcp", "gate"); n.lastTool = { name: e.tool ?? "?", tier: e.tier, ok: false }; n.notes.gate = `blocked: ${e.tool}`; break;
    case "tool.called": {
      if (e.tool === "speech") {
        const who = e.label?.startsWith("🗣️") ? "agent" : "elder";
        n.bubbles = [...s.bubbles, { who, text: (e.label ?? "").replace(/^\S+\s/, "").replace(/^[^:]+:\s*/, ""), at: now }].slice(-6) as State["bubbles"];
        light(who === "agent" ? n.agent : "phone"); wire("phone", n.agent); break;
      }
      if (e.tool === "scene") { n.notes.phone = e.label; break; }
      const tool = e.tool ?? "";
      if (SHOP_TOOLS.includes(tool) || e.actor === "errand-agent") { light("shop", "mcp", "gate", "db"); wire("shop", "mcp"); wire("mcp", "gate"); wire("gate", "db"); n.notes.shop = e.label; }
      else if (CLINIC_TOOLS.includes(tool) || e.actor === "clinic-agent") { light("clinic", "mcp", "gate", "db"); wire("clinic", "mcp"); wire("mcp", "gate"); wire("gate", "db"); n.notes.clinic = e.label; }
      else {
        const agent = AGENT_OF[tool];
        if (agent && agent !== n.agent && e.actor === "agent") { wire(n.agent, agent); n.agent = agent; }
        const from: NodeId = e.actor?.startsWith("family") || e.actor?.startsWith("claude") ? "telegram" : n.agent;
        light(from, "mcp", "gate", "db"); wire(from, "mcp"); wire("mcp", "gate"); wire("gate", "db");
        for (const fx of EFFECT_OF[tool] ?? []) { light(fx); wire("gate", fx); }
      }
      if (e.tier) n.tiers[e.tier] = (n.tiers[e.tier] ?? 0) + 1;
      n.lastTool = { name: tool, tier: e.tier, ms: e.ms, ok: true }; n.notes.mcp = e.label; n.notes.gate = `${e.tier ?? "T?"} approved`;
      break;
    }
    case "alert.created": light("gate", "telegram"); wire("gate", "telegram"); n.notes.telegram = e.label?.replace(/^🚨\s*Alert:\s*/, ""); break;
    case "alert.notified": light("telegram"); wire("gate", "telegram"); n.notes.telegram = `→ ${e.to} (${e.status})`; break;
    case "alert.acked": light("telegram", "family"); wire("telegram", "family"); n.notes.family = e.label; break;
    case "briefing.calling": light("family"); wire("gate", "family"); n.notes.family = `calling ${e.to}`; break;
    case "bridge.updated": light("family", "phone"); wire("family", "phone"); n.notes.family = e.label; break;
    case "errand.updated": light("shop", "db"); wire("gate", "shop"); n.notes.shop = e.label; break;
    case "appointment.updated": light("clinic", "db"); wire("gate", "clinic"); n.notes.clinic = e.label; break;
    case "message.queued": case "schedule.updated": light("reminder", "db"); wire("gate", "reminder"); n.notes.reminder = e.label; break;
    case "summary.ready": case "digest.ready": light("telegram", "db"); wire("gate", "telegram"); n.notes.telegram = "summary sent"; break;
    default: if (e.label) light("db");
  }
  return n;
}

/** A live bus event → the same compact shape as a recorded trace step. */
function fromLive(e: { type: string; payload: Record<string, unknown> }): Ev {
  const p = e.payload;
  const s = (v: unknown) => (typeof v === "string" ? v : undefined);
  const alert = p.alert as { title?: string } | undefined;
  return {
    type: e.type, tool: s(p.tool), tier: s(p.tier), ms: typeof p.ms === "number" ? p.ms : undefined, actor: s(p.actor), status: s(p.status), to: s(p.to), relation: s(p.relation),
    agents: Array.isArray(p.agents) ? (p.agents as string[]) : undefined,
    label: s(p.label) ?? (alert?.title ? `🚨 Alert: ${alert.title}` : e.type === "alert.notified" ? `📲 Telegram → ${s(p.to)} (${s(p.status)})` : e.type === "briefing.calling" ? `☎️ Calling ${s(p.to)}` : e.type === "alert.acked" ? `✅ ${s(p.by)} is on it` : undefined),
  };
}

// ---------------------------------------------------------------- the picture

const NODES: Record<NodeId, { x: number; y: number; title: string; sub: string; icon: typeof Phone; tone: string }> = {
  phone: { x: 7, y: 50, title: "Her phone", sub: "any phone, no app", icon: Phone, tone: "#8a9a10" },
  saathi: { x: 27, y: 22, title: "Saathi", sub: "daily caller", icon: User, tone: "#4aa088" },
  sehat: { x: 27, y: 42, title: "Sehat Didi", sub: "health check", icon: HeartPulse, tone: "#e0566b" },
  chaukidar: { x: 27, y: 62, title: "Chaukidar", sub: "scam guard", icon: Shield, tone: "#7b61d9" },
  munshi: { x: 27, y: 82, title: "Munshi ji", sub: "bills & errands", icon: ListChecks, tone: "#c08a1e" },
  mcp: { x: 48, y: 50, title: "MCP tool", sub: "/mcp/agent", icon: Brain, tone: "#2f7fb8" },
  gate: { x: 64, y: 50, title: "Policy gate", sub: "T0–T3 · approve", icon: ShieldCheck, tone: "#1f9d55" },
  db: { x: 84, y: 10, title: "Her record", sub: "SQLite · redacted", icon: Database, tone: "#64748b" },
  telegram: { x: 84, y: 26, title: "Telegram", sub: "Ravi & Priya", icon: Bell, tone: "#2aa1d8" },
  family: { x: 84, y: 42, title: "Family calls", sub: "briefing · connect", icon: Users, tone: "#e0566b" },
  shop: { x: 84, y: 58, title: "Errands agent", sub: "phones her shop", icon: Store, tone: "#c08a1e" },
  clinic: { x: 84, y: 74, title: "Clinic agent", sub: "books / moves", icon: Building2, tone: "#2f7fb8" },
  reminder: { x: 84, y: 90, title: "Reminders", sub: "calls & messages", icon: PhoneCall, tone: "#4aa088" },
};
const EDGES: [NodeId, NodeId][] = [
  ["phone", "saathi"], ["phone", "sehat"], ["phone", "chaukidar"], ["phone", "munshi"],
  ["saathi", "sehat"], ["saathi", "chaukidar"], ["saathi", "munshi"],
  ["saathi", "mcp"], ["sehat", "mcp"], ["chaukidar", "mcp"], ["munshi", "mcp"], ["telegram", "mcp"],
  ["mcp", "gate"], ["gate", "db"], ["gate", "telegram"], ["gate", "family"], ["gate", "shop"], ["gate", "clinic"], ["gate", "reminder"],
  ["shop", "mcp"], ["clinic", "mcp"], ["telegram", "family"], ["family", "phone"],
];
const GLOW_MS = 1600;
const TIER_TONE: Record<string, string> = { T0: "bg-ink/10 text-muted", T1: "bg-good-soft text-good", T2: "bg-saffron-soft text-saffron", T3: "bg-danger-soft text-danger" };

function path(a: NodeId, b: NodeId) {
  const A = NODES[a], B = NODES[b];
  const mx = (A.x + B.x) / 2;
  return `M ${A.x} ${A.y} C ${mx} ${A.y}, ${mx} ${B.y}, ${B.x} ${B.y}`;
}

// ---------------------------------------------------------------- the page

interface Ctx { greeting: string; sections: { title: string; icon: string; items: { key: string; label: string; value: string }[] }[]; variables: number; filled: number }
interface TraceLite { traceId: string; kind: string; title: string; startedAt: string; steps: number }

export function CallXray({ elderId, n }: { elderId: string; n: string }) {
  const { events, bump } = useLive();
  const { data: ctx } = useApi<Ctx>(`/elders/${elderId}/context-xray`);
  const { data: traces } = useApi<{ traces: TraceLite[] }>(`/elders/${elderId}/traces`);
  const [state, setState] = useState<State>(initial);
  const [mode, setMode] = useState<"live" | "replay">("live");
  const [full, setFull] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [speed, setSpeed] = useState(2);
  const [playing, setPlaying] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const seen = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  // Glow decay clock.
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 120); return () => clearInterval(t); }, []);

  // Live: feed new bus events for this parent.
  useEffect(() => {
    if (mode !== "live") return;
    const fresh = events.filter((e) => e.id > seen.current && (!e.elderId || e.elderId === elderId));
    if (!events.length) return;
    seen.current = Math.max(seen.current, ...events.map((e) => e.id));
    if (!fresh.length) return;
    setState((s) => fresh.reduce((acc, e) => reduce(acc, fromLive(e as { type: string; payload: Record<string, unknown> }), Date.now()), s));
  }, [events, elderId, mode]);

  const stop = useCallback(() => { timers.current.forEach(clearTimeout); timers.current = []; setPlaying(null); }, []);
  useEffect(() => stop, [stop]);

  const replay = async (traceId: string) => {
    stop(); setMode("replay"); setState(initial()); setPlaying(traceId);
    const t = await api<{ steps: Ev[] }>(`/elders/${elderId}/traces/${traceId}`).catch(() => null);
    if (!t?.steps) { setPlaying(null); return; }
    // Long gaps (waiting for a shop to answer) are squeezed so the story keeps moving.
    let at = 0, prev = 0;
    for (const step of t.steps) {
      at += Math.min(2500, Math.max(250, (step.t ?? 0) - prev)) / speed; prev = step.t ?? 0;
      timers.current.push(setTimeout(() => setState((s) => reduce(s, step, Date.now())), at));
    }
    timers.current.push(setTimeout(() => setPlaying(null), at + 800));
  };

  const run = async (key: string, path: string, body?: unknown) => {
    setBusy(key); stop(); setMode("live");
    try { await post(path, body); bump(); } catch { /* shown by the server's own events */ } finally { setTimeout(() => setBusy(null), 1500); }
  };

  const glow = (id: NodeId) => Math.max(0, 1 - (now - (state.lit[id] ?? 0)) / GLOW_MS);
  const wireGlow = (a: NodeId, b: NodeId) => Math.max(0, 1 - (now - (state.edges[`${a}>${b}`] ?? state.edges[`${b}>${a}`] ?? 0)) / GLOW_MS);
  const totalTools = Object.values(state.tiers).reduce((a, b) => a + b, 0);
  const calls = useMemo(() => (traces?.traces ?? []).filter((t) => t.steps > 2), [traces]);

  return (
    <div className={cx("space-y-4", full && "fixed inset-0 z-50 overflow-auto bg-[var(--k-bg,#0f1620)] p-4 md:p-6")}>
      {/* ---------- top bar ---------- */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-[10.5px] tracking-[0.16em] text-muted uppercase">Call X-ray · {n}</p>
          <h1 className="text-[26px] font-medium tracking-[-0.03em]">Every step of the call, as it happens.</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cx("flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold", mode === "live" ? (state.live ? "bg-danger-soft text-danger" : "bg-good-soft text-good") : "bg-saffron-soft text-saffron")}>
            {mode === "live" ? <><Radio className="size-3.5" />{state.live ? "LIVE CALL" : "Listening"}</> : <><Rewind className="size-3.5" />Replay{playing ? "…" : ""}</>}
          </span>
          <button onClick={() => run("demo", "/demo/play-call", { scam: true, elderId })} disabled={!!busy} className="flex items-center gap-1.5 rounded-full bg-saffron px-3.5 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-60"><Play className="size-3.5" />Demo call</button>
          <button onClick={() => run("cascade", "/demo/cascade", { elderId })} disabled={!!busy} className="flex items-center gap-1.5 rounded-full bg-ink/[0.07] px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-60"><Activity className="size-3.5" />One sentence, four calls</button>
          <button onClick={() => run("day", "/demo/day", { elderId })} disabled={!!busy} className="flex items-center gap-1.5 rounded-full bg-ink/[0.07] px-3.5 py-1.5 text-[12.5px] font-semibold disabled:opacity-60"><Gauge className="size-3.5" />A day in 3 minutes</button>
          <button onClick={() => { stop(); setMode("live"); setState(initial()); }} className="rounded-full px-3 py-1.5 text-[12.5px] text-muted hover:bg-ink/[0.05]">Clear</button>
          <button onClick={() => setFull((f) => !f)} className="grid size-8 place-items-center rounded-full bg-ink/[0.06]" title={full ? "Exit full screen" : "Full screen for the stage"}>{full ? <Shrink className="size-4" /> : <Expand className="size-4" />}</button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* ---------- context x-ray ---------- */}
        <section className="k-hcard max-h-[640px] overflow-auto p-4 xl:col-span-3">
          <p className="text-[13px] font-semibold">What the agent knows before “hello”</p>
          <p className="mt-0.5 text-[11.5px] text-muted">{ctx ? `${ctx.filled} of ${ctx.variables} briefing fields filled for today's call` : "Loading…"}</p>
          {ctx?.greeting && <p className="mt-3 rounded-xl bg-saffron-soft px-3 py-2 text-[12.5px] italic">“{ctx.greeting}”</p>}
          <div className="mt-3 space-y-3">
            {ctx?.sections.map((s) => (
              <div key={s.title}>
                <p className="mb-1.5 font-mono text-[10px] tracking-[0.14em] text-muted uppercase">{s.title}</p>
                <ul className="space-y-1.5">
                  {s.items.map((i) => (
                    <li key={i.key} className="rounded-lg bg-ink/[0.035] px-2.5 py-1.5 text-[11.5px] leading-snug"><b className="font-semibold">{i.label}:</b> <span className="text-muted">{i.value.length > 180 ? `${i.value.slice(0, 180)}…` : i.value}</span></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* ---------- the pipeline ---------- */}
        <section className="k-hcard relative overflow-hidden p-3 xl:col-span-6">
          <div className="relative aspect-[16/11] w-full">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
              {EDGES.map(([a, b]) => {
                const g = wireGlow(a, b);
                return (
                  <g key={`${a}-${b}`}>
                    <path d={path(a, b)} fill="none" stroke="currentColor" strokeOpacity={0.1} strokeWidth={0.35} vectorEffect="non-scaling-stroke" />
                    {g > 0 && <path d={path(a, b)} fill="none" stroke={NODES[b].tone} strokeOpacity={0.25 + g * 0.75} strokeWidth={2.5} vectorEffect="non-scaling-stroke" strokeDasharray="6 6" className="k-flow" />}
                  </g>
                );
              })}
            </svg>
            {(Object.keys(NODES) as NodeId[]).map((id) => {
              const nd = NODES[id]; const g = glow(id); const I = nd.icon;
              const active = id === state.agent && state.live;
              return (
                <div key={id} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${nd.x}%`, top: `${nd.y}%` }}>
                  <div className={cx("flex w-[128px] items-center gap-2 rounded-2xl border bg-[var(--k-hcard-bg)] px-2.5 py-1.5 transition", (active || g > 0) ? "shadow-lg" : "border-ink/10")}
                    style={{ borderColor: g > 0 || active ? nd.tone : undefined, boxShadow: g > 0 ? `0 0 ${10 + g * 22}px ${nd.tone}66` : undefined, transform: `scale(${1 + g * 0.06})` }}>
                    <span className="grid size-7 shrink-0 place-items-center rounded-xl text-white" style={{ background: nd.tone }}><I className="size-3.5" /></span>
                    <span className="min-w-0">
                      <span className="block truncate text-[11.5px] font-semibold leading-tight">{nd.title}{state.counts[id] ? <span className="ml-1 text-[10px] text-muted tabular">×{state.counts[id]}</span> : null}</span>
                      <span className="block truncate text-[9.5px] leading-tight text-muted">{state.notes[id] ?? nd.sub}</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          {/* speech bubbles */}
          <div className="mt-2 flex min-h-[64px] flex-col gap-1.5">
            {state.bubbles.slice(-2).map((b) => (
              <p key={b.at} className={cx("max-w-[85%] rounded-2xl px-3 py-1.5 text-[12px]", b.who === "agent" ? "self-start bg-[#4aa088]/15" : "self-end bg-[#d6e04a]/25")}>{b.who === "agent" ? "🗣️" : "👵"} {b.text}</p>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-ink/10 pt-2 text-[11.5px]">
            <span className="text-muted">Tool calls {totalTools}</span>
            {(["T0", "T1", "T2", "T3"] as const).map((t) => <span key={t} className={cx("rounded-full px-2 py-0.5 font-semibold", TIER_TONE[t])}>{t} · {state.tiers[t] ?? 0}</span>)}
            <span className={cx("flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold", state.blocked ? "bg-danger-soft text-danger" : "bg-ink/[0.06] text-muted")}><ShieldX className="size-3" />blocked {state.blocked}</span>
            {state.lastTool && <span className="ml-auto truncate text-muted">last: <b className="text-ink">{state.lastTool.name}</b>{state.lastTool.ms !== undefined ? ` · ${state.lastTool.ms} ms` : ""}</span>}
          </div>
        </section>

        {/* ---------- event log + replays ---------- */}
        <section className="k-hcard flex max-h-[640px] flex-col p-4 xl:col-span-3">
          <p className="text-[13px] font-semibold">Event log</p>
          <ul className="mt-2 flex-1 space-y-1.5 overflow-auto">
            {state.log.length === 0 && <li className="text-[12px] text-muted">Nothing yet. Start a demo call, or wait for {n}&apos;s next call.</li>}
            {state.log.filter((e) => e.tool !== "speech").map((e) => (
              <li key={`${e.at}-${e.type}-${e.label}`} className="flex items-start gap-2 text-[11.5px] leading-snug">
                {e.tier ? <span className={cx("mt-0.5 rounded px-1 text-[9.5px] font-bold", TIER_TONE[e.tier] ?? "")}>{e.tier}</span> : <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ink/30" />}
                <span className={cx(e.type === "tool.rejected" && "text-danger")}>{e.label ?? e.type}{e.ms !== undefined ? <span className="text-muted"> · {e.ms} ms</span> : null}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 border-t border-ink/10 pt-3">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-semibold">Replay a recorded call</p>
              <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="rounded-lg bg-ink/[0.05] px-1.5 py-0.5 text-[11px]">{[1, 2, 4].map((s) => <option key={s} value={s}>{s}×</option>)}</select>
            </div>
            <ul className="mt-2 max-h-[150px] space-y-1 overflow-auto">
              {calls.length === 0 && <li className="text-[11.5px] text-muted">Recorded calls and emergencies appear here.</li>}
              {calls.map((t) => (
                <li key={t.traceId}>
                  <button onClick={() => (playing === t.traceId ? stop() : replay(t.traceId))} className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[11.5px] hover:bg-ink/[0.05]">
                    {playing === t.traceId ? <Pause className="size-3.5 text-saffron" /> : <Play className="size-3.5" />}
                    <span className="flex-1 truncate">{t.kind === "emergency" ? "🚨 " : ""}{t.title}</span>
                    <span className="text-muted tabular">{new Date(t.startedAt).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}
