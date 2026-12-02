import type { Elder } from "@kaiseho/shared";
import { runTool } from "../../control/tiers";
import { emit } from "../../engine/events";
import { addDays, localDate, newId } from "../../engine/ids";
import { getRepo } from "../../repo";
import { callElder } from "./calls";
import { kaisehoPostCall } from "./postcall";
import { AGENT_TOOLS } from "./tools";

/**
 * Stage demos that drive the REAL tools, policy gate and pipeline on SIMULATED calls (no voice,
 * never a real phone): everything shows up on the Call X-ray, the dashboard and Telegram.
 *   - "One sentence, four calls": one request from her sets off a shop call, a clinic call and a family message.
 *   - "A day in 3 minutes": morning check-in, a scam attempt, a watch signal, the cascade, the evening note.
 */
type Step = { agent?: string; say?: string; tool?: keyof typeof AGENT_TOOLS; args?: (ctx: Ctx) => Record<string, unknown>; after?: (ctx: Ctx) => Promise<void> };
type Ctx = { elder: Elder; callId: string; appointmentId?: string; errandId?: string; today: string };

let running: string | null = null;
export const demoRunning = () => running;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const localHour = (tz: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date()));

/** A banner on the X-ray / Live Ops ("☀️ 9:00 AM · Daily check-in"). */
function scene(elder: Elder, label: string) {
  emit("tool.called", elder.familyId, { tool: "scene", tier: "T0", label, actor: "demo" }, elder.elderId);
}

async function playScript(elder: Elder, reason: string, steps: Step[], pause: number, base: Partial<Ctx> = {}): Promise<Ctx> {
  const { call } = await callElder(elder, reason, {}, 1, { simulated: true });
  const conversationId = newId("conv_sim");
  call.conversationId = conversationId; call.mode = "simulated";
  await getRepo().putCall(call);
  const ctx: Ctx = { elder, callId: call.callId, today: localDate(elder.tz), ...base };
  const transcript: { role: string; message: string }[] = [];
  await sleep(pause);
  for (const s of steps) {
    if (s.agent) { transcript.push({ role: "agent", message: s.agent }); emit("tool.called", elder.familyId, { tool: "speech", tier: "T0", label: `🗣️ KaiseHo: “${s.agent}”`, speech: "agent" }, elder.elderId); await sleep(pause * 0.7); }
    if (s.say) { transcript.push({ role: "user", message: s.say }); emit("tool.called", elder.familyId, { tool: "speech", tier: "T0", label: `👵 ${elder.preferredName}: “${s.say}”`, speech: "elder" }, elder.elderId); await sleep(pause * 0.6); }
    if (s.tool) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const r = await runTool(AGENT_TOOLS[s.tool].spec as any, { elder_id: elder.elderId, call_id: call.callId, ...(s.args?.(ctx) ?? {}) }, { actor: "agent" });
      const out = JSON.parse(r.content[0].text) as { errand_id?: string };
      if (out.errand_id) ctx.errandId = out.errand_id;
      await sleep(pause * 0.5);
    }
    if (s.after) await s.after(ctx);
  }
  await kaisehoPostCall.onTranscript({
    type: "post_call_transcription",
    data: {
      conversation_id: conversationId, transcript, metadata: { call_duration_secs: 60 + steps.length * 12 },
      analysis: { transcript_summary: "Simulated stage demo", evaluation_criteria_results: { disclosed_ai: { result: "success" }, no_medical_advice: { result: "success" }, no_sensitive_numbers: { result: "success" } } },
      conversation_initiation_client_data: { dynamic_variables: { elder_id: elder.elderId, call_id: call.callId, call_reason: reason } },
    },
  });
  return ctx;
}

/** A confirmed appointment tomorrow, so "I can't go tomorrow" has something to move. */
async function ensureAppointment(elder: Elder): Promise<string | undefined> {
  const repo = getRepo();
  const tomorrow = addDays(localDate(elder.tz), 1);
  const have = (await repo.listAppointments(elder.elderId)).find((a) => a.status === "confirmed" && (a.slotLocalIso ?? "").startsWith(tomorrow));
  if (have) return have.appointmentId;
  if (!elder.clinics?.length) return undefined;
  const { requestAppointment, confirmAppointment } = await import("./clinic");
  const appt = await requestAppointment(elder, { preferred: "tomorrow morning", requestedBy: "family:demo", simulated: true });
  await repo.putAppointment({ ...(await repo.getAppointment(elder.elderId, appt.appointmentId))!, status: "calling" });
  await confirmAppointment(elder, appt.appointmentId, `${tomorrow}T10:30`, "Booked earlier (demo)", { arriveBy: "10:15 am" });
  return appt.appointmentId;
}

/** Ravi taps ✅ on Telegram a few seconds later (the demo plays his part): the shop gets called. */
async function familyApproves(elder: Elder, errandId?: string) {
  // The errand her request just created (the newest one waiting for a family OK).
  errandId ??= (await getRepo().listErrands(elder.elderId)).filter((e) => e.status === "awaiting_approval" && Date.parse(e.createdAt) > Date.now() - 5 * 60_000).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0]?.errandId;
  if (!errandId) return;
  const { approveErrand } = await import("./errands");
  const e = await getRepo().getErrand(elder.elderId, errandId);
  if (e?.status === "awaiting_approval") await approveErrand(elder, errandId, "Ravi (demo tap)");
  // On stage the shop may be "closed" by its saved hours: the demo dials it now (simulated, never a real phone).
  const now = await getRepo().getErrand(elder.elderId, errandId);
  if (now?.status === "queued") {
    const { dialErrand } = await import("./errands");
    await dialErrand(elder.elderId, errandId, { simulated: true });
  }
}

const cascadeSteps = (n: string): Step[] => [
  { agent: `Namaskara ${n}! Just checking in. How is your day going?`, say: "Beta, three things: the gas has run out, I can't go to the doctor tomorrow, and tell Ravi to come on Sunday." },
  { agent: "I'll sort all three right now.", tool: "request_errand", args: () => ({ kind: "gas", what: "gas cylinder refill", preferred_window: "tomorrow", elder_consented: true }) },
  { tool: "change_appointment", args: (c) => (c.appointmentId ? { appointment_id: c.appointmentId, action: "reschedule", preferred: "next Monday morning", reason: "can't go tomorrow", elder_consented: true } : { appointment_id: "none", action: "cancel", elder_consented: true }) },
  { tool: "message_family", args: () => ({ who: "primary", message: "Please come on Sunday", when: "now", how: "telegram", elder_consented: true }) },
  { agent: "Done: the gas agency will be called once Ravi says yes, I'm calling the clinic to move your appointment to Monday, and Ravi has your message.", say: "Wah, so quick! Thank you." },
];

export async function playCascade(elder: Elder, opts: { pauseMs?: number } = {}): Promise<{ started: boolean }> {
  if (running) throw new Error(`a demo is already running (${running})`);
  running = "cascade";
  const pause = opts.pauseMs ?? 1800;
  void (async () => {
    try {
      scene(elder, "🔀 One sentence, four calls");
      const appointmentId = await ensureAppointment(elder);
      const ctx = await playScript(elder, "checkin", cascadeSteps(elder.preferredName), pause, { appointmentId });
      await sleep(pause * 1.5);
      await familyApproves(elder, ctx.errandId);
    } catch (err) { console.error("[demo cascade]", err); } finally { running = null; }
  })();
  return { started: true };
}

export async function playDay(elder: Elder, opts: { pauseMs?: number } = {}): Promise<{ started: boolean; scenes: number }> {
  if (running) throw new Error(`a demo is already running (${running})`);
  running = "day";
  const pause = opts.pauseMs ?? 1500;
  const n = elder.preferredName;
  void (async () => {
    try {
      // ☀️ Morning check-in: the watch, a missed tablet → reminder offer, friends.
      scene(elder, "☀️ 9:00 AM · Daily check-in");
      const today = localDate(elder.tz);
      await playScript(elder, "daily", [
        { agent: `Namaskara ${n}! Your watch says you slept only about four hours. Did something keep you up?`, say: "My knee was paining at night, so I kept waking up.", tool: "log_wellbeing", args: () => ({ mood: 3, sleep: "poor", pain: { where: "knee", level: 5 } }) },
        { agent: "I'm sorry. Did you take your Metformin after breakfast?", say: "Ayyo, I forgot!", tool: "log_medication", args: () => ({ med_name: "Metformin 500 mg", slot: "morning", status: "missed" }) },
        { agent: "Shall I give you a quick reminder call in 45 minutes?", say: "Yes please.", tool: "set_reminder", args: () => ({ text: "your Metformin 500 mg", when_local_iso: `${today}T${String(Math.min(21, localHour(elder.tz) + 1)).padStart(2, "0")}:00` }) },
        { agent: "Done. How is Kamala aunty after her surgery?", say: "She's better. I'll take her bisi bele bath on Saturday.", tool: "save_memory", args: () => ({ type: "plan", text: "Taking bisi bele bath to Kamala aunty on Saturday" }) },
      ], pause);
      await sleep(pause * 2);

      // 🛡️ A scam call she reports.
      scene(elder, "🛡️ 11:30 AM · A suspicious call");
      await playScript(elder, "inbound", [
        { agent: `Hello ${n}, KaiseHo here. Is everything all right?`, say: "Someone from the electricity board said my power will be cut tonight unless I pay 2,000 rupees on a link." },
        { agent: "Please don't pay anything. Let me check this.", tool: "check_scam", args: () => ({ description: "Caller said he is from the electricity board, power will be cut tonight unless she pays 2000 rupees on a link sent by SMS.", channel: "call" }) },
        { agent: "This is a scam. The real electricity office never asks for payment on a call or a link. Don't click it; your family has been told.", say: "Good that I asked you!" },
      ], pause);
      await sleep(pause * 2);

      // ⌚ Her watch: barely moved by lunch → a gentle check.
      scene(elder, "⌚ 1:00 PM · Her watch: barely moved today");
      const { createAlert } = await import("./alerts");
      await createAlert({ elder, severity: "watch", type: "health_change", title: `(Demo) ${n} has barely moved today`, body: `${n}'s watch shows only 120 steps by 1 PM (she usually walks about 4,000). KaiseHo is calling to check she's okay.`, data: { watchSignal: "inactive_demo", question: "She hasn't moved much today. Ask kindly how she feels." } });
      await playScript(elder, "checkin", [
        { agent: `${n}, just checking on you. You've been resting a lot today. How are you feeling?`, say: "A little dizzy and tired, that's all." },
        { agent: "Let me bring in Sehat Didi for one minute.", tool: "log_symptom_check", args: () => ({ symptom: "a little dizzy and tired", onset: "since morning", face: "normal", arms: "normal", speech: "normal" }) },
        { agent: "Please sit, drink some water, and I'll check again tomorrow. Your family knows.", say: "Okay, thank you." },
      ], pause);
      await sleep(pause * 2);

      // 🔀 One sentence, four calls.
      scene(elder, "🔀 4:00 PM · One sentence, four calls");
      const appointmentId = await ensureAppointment(elder);
      const ctx = await playScript(elder, "checkin", cascadeSteps(n), pause, { appointmentId });
      await sleep(pause * 1.5);
      await familyApproves(elder, ctx.errandId);
      await sleep(pause * 4);

      // 🌙 Evening: the family's summary of the day.
      scene(elder, "🌙 8:00 PM · The family's evening note");
      const { buildDigest } = await import("./digest");
      await buildDigest(elder, { send: true }).catch((err) => console.warn("[demo day] digest", (err as Error).message));
      scene(elder, "✅ That was a whole day of KaiseHo, in 3 minutes");
    } catch (err) { console.error("[demo day]", err); } finally { running = null; }
  })();
  return { started: true, scenes: 5 };
}

/**
 * A safe emergency drill for the stage: a labelled "(Drill)" urgent alert to the family on Telegram,
 * a SIMULATED briefing call, Ravi acknowledging, and a SIMULATED family connection. Nobody's phone
 * rings. Produces a full emergency timeline to replay.
 */
export async function playEmergencyDrill(elder: Elder, opts: { pauseMs?: number } = {}): Promise<{ alertId: string }> {
  if (running) throw new Error(`a demo is already running (${running})`);
  running = "drill";
  const pause = opts.pauseMs ?? 2500;
  const { createAlert, ackAlert } = await import("./alerts");
  const { briefingCall } = await import("./emergency");
  const repo = getRepo();
  const members = await repo.listMembers(elder.familyId);
  const primary = members.find((m) => m.role === "primary");
  const n = elder.preferredName;
  const alert = await createAlert({
    elder, severity: "urgent", type: "health_change",
    title: `(Drill) ${n} had a fall`,
    body: `This is a practice drill, nothing happened. In a real fall, Sehat Didi asks if ${n} hit her head and can get up, the family is told at once, and the primary child gets a phone call that can put them straight through to ${n}.`,
    data: { drill: true },
  });
  void (async () => {
    try {
      await sleep(pause);
      if (primary) await briefingCall(elder, alert, { name: primary.name, relation: primary.relation, phone: primary.phone }, { simulated: "1" });
      await sleep(pause * 1.6);
      await ackAlert(alert.alertId, primary?.name ?? "the family");
      await sleep(pause);
      emit("bridge.updated", elder.familyId, { label: `🤝 ${primary?.name ?? "Family"} connected to ${n} (simulated)` }, elder.elderId);
    } catch (err) { console.error("[drill]", err); } finally { running = null; }
  })();
  return { alertId: alert.alertId };
}
