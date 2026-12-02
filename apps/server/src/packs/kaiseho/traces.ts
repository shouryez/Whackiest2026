import type { LiveEvent, Trace, TraceStep } from "@kaiseho/shared";
import { bus } from "../../engine/events";
import { getRepo } from "../../repo";

/**
 * Trace recorder: listens to the live event bus and keeps a compact, saved record of
 *  - each call (from ringing to two minutes after it ends, so the summary, alerts, errand and
 *    clinic calls it set off are included): the Call X-ray replays it;
 *  - each urgent/emergency alert (20 minutes of who was told, called, picked up, connected):
 *    the emergency timeline replays it.
 * Labels are the already-redacted event labels; no transcript text, no phone numbers.
 */
const CALL_TAIL_MS = 2 * 60_000;
const EMERGENCY_WINDOW_MS = 20 * 60_000;
const MAX_STEPS = 400;

type Open = { traceId: string; until?: number };
const activeCall = new Map<string, Open>(); // elderId → call trace
const activeEmergency = new Map<string, Open>(); // elderId → emergency trace
const cache = new Map<string, Trace>(); // traceId → trace being written
let queue: Promise<unknown> = Promise.resolve();

const s = (v: unknown) => (typeof v === "string" ? v : undefined);

/** One event → one compact step (with a readable label). */
export function stepOf(ev: LiveEvent, t0: number): TraceStep {
  const p = ev.payload as Record<string, unknown>;
  const alert = p.alert as { title?: string; severity?: string } | undefined;
  const label =
    s(p.label)
    ?? (ev.type === "call.ringing" ? `📞 Ringing ${s(p.to) ?? "her"}${p.inbound ? " (she called in)" : ""}`
      : ev.type === "call.in_progress" ? "🟢 Call connected"
      : ev.type === "call.ended" ? `🔚 Call ${s(p.status) ?? "ended"}${typeof p.durationSec === "number" ? ` · ${Math.round(p.durationSec as number)} s` : ""}`
      : ev.type === "alert.created" ? `🚨 Alert: ${alert?.title ?? ""}`
      : ev.type === "alert.notified" ? `📲 Telegram → ${s(p.to)} (${s(p.status)})`
      : ev.type === "alert.acked" ? `✅ ${s(p.by)} is on it`
      : ev.type === "briefing.calling" ? `☎️ Calling ${s(p.to)} (${s(p.relation)})${p.mode === "simulated" ? " · simulated" : ""}`
      : ev.type === "tool.rejected" ? `⛔ Blocked: ${s(p.tool)} (${s(p.reason)})`
      : ev.type.replace(".", " "));
  return {
    t: Date.parse(ev.ts) - t0, type: ev.type, label: label.slice(0, 160),
    tool: s(p.tool), tier: s(p.tier), ms: typeof p.ms === "number" ? p.ms : undefined, actor: s(p.actor),
    status: s(p.status), to: s(p.to), relation: s(p.relation), mode: s(p.mode), channel: s(p.channel),
    agents: Array.isArray(p.agents) ? (p.agents as string[]) : undefined, severity: alert?.severity,
    ok: ev.type === "tool.rejected" ? false : undefined,
  };
}

async function load(elderId: string, familyId: string, traceId: string, kind: Trace["kind"], title: string, ts: string): Promise<Trace> {
  const hit = cache.get(traceId) ?? (await getRepo().getTrace(elderId, traceId));
  const t = hit ?? { elderId, familyId, traceId, kind, title, startedAt: ts, steps: [] };
  cache.set(traceId, t);
  if (cache.size > 50) cache.delete(cache.keys().next().value!);
  return t;
}

async function append(ev: LiveEvent, open: Open, kind: Trace["kind"], title: string) {
  const t = await load(ev.elderId!, ev.familyId, open.traceId, kind, title, ev.ts);
  if (t.steps.length >= MAX_STEPS) return;
  t.steps.push(stepOf(ev, Date.parse(t.startedAt)));
  if (ev.type === "call.ended" && kind === "call") t.endedAt = ev.ts;
  await getRepo().putTrace(t);
}

export async function record(ev: LiveEvent): Promise<void> {
  if (!ev.elderId) return;
  const now = Date.parse(ev.ts);
  const p = ev.payload as Record<string, unknown>;
  const callId = s(p.callId);

  // Calls: a new call opens (or continues) its trace.
  if ((ev.type === "call.ringing" || ev.type === "call.in_progress") && callId) {
    const cur = activeCall.get(ev.elderId);
    if (!cur || cur.traceId !== callId) activeCall.set(ev.elderId, { traceId: callId });
  }
  const call = activeCall.get(ev.elderId);
  if (call && (call.until === undefined || now <= call.until)) {
    const reason = s(p.reason);
    await append(ev, call, "call", reason ? `${reason[0].toUpperCase()}${reason.slice(1)} call` : "Call");
    if (ev.type === "call.ended" && (!callId || callId === call.traceId)) call.until = now + CALL_TAIL_MS;
  } else if (call) activeCall.delete(ev.elderId);

  // Emergencies: an urgent/emergency alert opens a 20-minute timeline.
  const alert = p.alert as { alertId?: string; severity?: string; title?: string } | undefined;
  if (ev.type === "alert.created" && alert?.alertId && (alert.severity === "emergency" || alert.severity === "urgent")) {
    activeEmergency.set(ev.elderId, { traceId: alert.alertId, until: now + EMERGENCY_WINDOW_MS });
  }
  const em = activeEmergency.get(ev.elderId);
  if (em && now <= (em.until ?? 0)) {
    if (["alert.created", "alert.notified", "alert.acked", "briefing.calling", "bridge.updated", "call.ringing", "call.in_progress", "call.ended", "tool.called", "agent.switched"].includes(ev.type)) {
      await append(ev, em, "emergency", alert?.title ?? "Emergency");
    }
  } else if (em) activeEmergency.delete(ev.elderId);
}

let started = false;
export function startTraceRecorder(): void {
  if (started) return;
  started = true;
  bus.on("event", (ev: LiveEvent) => { queue = queue.then(() => record(ev)).catch((err) => console.warn("[trace]", (err as Error).message)); });
}

/** Wait for queued writes (tests, demo scripts). */
export async function tracesFlushed(): Promise<void> { await queue; }

export function resetTraceRecorder(): void { activeCall.clear(); activeEmergency.clear(); cache.clear(); }
