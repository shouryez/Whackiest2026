import type { Elder } from "@kaiseho/shared";
import { z } from "zod";
import { llmJson } from "../../engine/llm";
import { localDate } from "../../engine/ids";
import { env } from "../../env";
import { getRepo } from "../../repo";

/**
 * Telegram in plain language (typed or a voice note): "move Amma's appointment to Monday and book an
 * auto", "remind her at 6 to call the plumber", "how was she today?". The AI (or simple rules when it
 * isn't available) turns it into ONE action from a fixed, safe catalogue; the family member sees
 * "I understood: …" and taps ✅ before anything happens. Questions are answered straight away.
 * Every action runs through the same family tool, policy gate and audit log as Claude and the dashboard.
 */
export const INTENTS = ["tell", "ask", "set_reminder", "book_appointment", "change_appointment", "book_ride", "run_errand", "call_now", "connect_me", "suggestions"] as const;
export type IntentKind = (typeof INTENTS)[number];

export const Intent = z.object({
  intent: z.enum(INTENTS),
  message: z.string().max(300).optional(),
  reminder_text: z.string().max(200).optional(),
  when: z.string().max(40).optional(),
  preferred: z.string().max(80).optional(),
  action: z.enum(["cancel", "reschedule"]).optional(),
  kind: z.enum(["gas", "chemist", "grocery", "repair", "lab", "driver", "other"]).optional(),
  items: z.array(z.string().max(60)).max(6).optional(),
  question: z.string().max(300).optional(),
});
export type Intent = z.infer<typeof Intent>;

/** Rules first-guess (also the fallback when no AI is reachable). */
export function ruleIntent(text: string): Intent {
  const t = text.toLowerCase();
  const time = t.match(/\b(\d{1,2}(?::\d{2})?(?:\s?(?:am|pm))?)\b/)?.[1]?.trim();
  if (/\?\s*$|^(how|what|when|did|is|has|was|why|kaise|kya)\b/.test(t)) return { intent: "ask", question: text };
  if (/\bremind\b|\byaad\b/.test(t)) return { intent: "set_reminder", reminder_text: text.replace(/^.*?remind (her|amma|appa|him)?\s*(at\s*\S+\s*)?(to\s*)?/i, "").slice(0, 200) || text, when: time };
  if (/\b(appointment|doctor)\b/.test(t) && /\b(cancel)\b/.test(t)) return { intent: "change_appointment", action: "cancel" };
  if (/\b(appointment|doctor)\b/.test(t) && /\b(move|shift|change|reschedule|postpone)\b/.test(t)) return { intent: "change_appointment", action: "reschedule", preferred: t.match(/\bto ([a-z0-9: ]{3,40})$/)?.[1] };
  if (/\b(uber|ola|cab|auto|ride|taxi)\b/.test(t)) return { intent: "book_ride" };
  if (/\b(book|fix)\b.*\b(appointment|doctor)\b|\b(appointment|doctor)\b.*\b(book|fix)\b/.test(t)) return { intent: "book_appointment", preferred: t.match(/\b(on|for) ([a-z0-9 ]{3,40})$/)?.[2] ?? "this week" };
  if (/\b(gas|cylinder)\b/.test(t)) return { intent: "run_errand", kind: "gas" };
  if (/\b(medicine|tablet|strip|chemist|pharmacy)\b/.test(t) && /\b(order|get|buy|send|deliver)\b/.test(t)) return { intent: "run_errand", kind: "chemist", items: [] };
  if (/\b(atta|dal|rice|oil|milk|grocery|kirana|sugar)\b/.test(t) && /\b(order|get|buy|send|deliver)\b/.test(t)) return { intent: "run_errand", kind: "grocery" };
  if (/\b(call her|call amma|call appa|call now)\b/.test(t)) return { intent: "call_now" };
  if (/\b(connect me|talk to her|baat karao)\b/.test(t)) return { intent: "connect_me" };
  if (/\b(suggest|what should (i|we) do)\b/.test(t)) return { intent: "suggestions" };
  return { intent: "tell", message: text };
}

export async function understand(elder: Elder, text: string): Promise<Intent & { source: "ai" | "rules" }> {
  const guess = ruleIntent(text);
  const ai = await llmJson({
    system: `You turn a family member's Telegram message about their elderly parent ${elder.preferredName} into ONE action. Today is ${localDate(elder.tz)}.
Intents: tell (a message to pass to ${elder.preferredName} in her next call: put it in "message", in the sender's words), ask (a question about how she is: "question"), set_reminder (a reminder call for her: "reminder_text" + "when" like "18:00" or "tomorrow 9am"), book_appointment (book her doctor: "preferred" e.g. "Thursday morning"), change_appointment ("action" cancel|reschedule, "preferred" for reschedule), book_ride (a cab/auto to her doctor's appointment), run_errand (her shops: "kind" gas|chemist|grocery|repair|lab|driver|other and "items"), call_now (KaiseHo calls her now), connect_me (put the sender on a call with her), suggestions (what should we do?).
If several things are asked, pick the most important and mention nothing else. Default to tell for anything she should simply hear.`,
    user: text,
    schema: Intent,
    timeoutMs: 15000,
  });
  return ai ? { ...ai, source: "ai" } : { ...guess, source: "rules" };
}

/** HH:MM for a reminder from "6", "6 pm", "18:30", "tomorrow 9am" (default: in one hour). */
export function whenToIso(elder: Elder, when: string | undefined, now = new Date()): string {
  const today = localDate(elder.tz, now);
  const hourNow = Number(new Intl.DateTimeFormat("en-GB", { timeZone: elder.tz, hour: "2-digit", hourCycle: "h23" }).format(now));
  const tomorrow = /tomorrow|kal/i.test(when ?? "");
  const m = (when ?? "").match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  let h = m ? Number(m[1]) : Math.min(21, hourNow + 1);
  const min = m?.[2] ? Number(m[2]) : 0;
  if (m?.[3]?.toLowerCase() === "pm" && h < 12) h += 12;
  if (m && !m[3] && h < 8) h += 12; // "remind at 6" means 6 pm
  const day = tomorrow ? new Date(Date.parse(`${today}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10) : today;
  return `${day}T${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** The family tool and its arguments for an understood intent (undefined: answer, not act). */
export async function planFor(elder: Elder, it: Intent, senderName: string): Promise<{ summary: string; tool: string; args: Record<string, unknown> } | { error: string } | undefined> {
  const n = elder.preferredName;
  const repo = getRepo();
  const next = (await repo.listAppointments(elder.elderId)).filter((a) => a.status === "confirmed" && (a.slotLocalIso ?? "") >= localDate(elder.tz)).sort((a, b) => (a.slotLocalIso ?? "").localeCompare(b.slotLocalIso ?? ""))[0];
  switch (it.intent) {
    case "ask": case "suggestions": return undefined;
    case "tell": return { summary: `Tell ${n} in her next call: “${it.message}”`, tool: "leave_message_for_elder", args: { text: it.message ?? "", from_name: senderName } };
    case "set_reminder": { const when = whenToIso(elder, it.when); return { summary: `Reminder call for ${n} at ${when.replace("T", " ")}: “${it.reminder_text}”`, tool: "set_reminder_for_elder", args: { text: it.reminder_text ?? "your reminder", when_local_iso: when } }; }
    case "book_appointment": return { summary: `Book ${elder.clinics?.[0]?.doctor ?? "her doctor"} for ${it.preferred ?? "this week"} (KaiseHo calls the clinic)`, tool: "book_appointment", args: { preferred: it.preferred ?? "this week" } };
    case "change_appointment":
      if (!next) return { error: `${n} has no upcoming confirmed appointment to change.` };
      if (it.action === "reschedule" && !it.preferred) return { error: "When should it be instead? e.g. “move Amma's appointment to Monday morning”." };
      return { summary: `${it.action === "cancel" ? "Cancel" : `Move to ${it.preferred}`}: ${next.doctor}, ${next.slotSpoken} (KaiseHo calls the clinic)`, tool: "change_appointment", args: { appointment_id: next.appointmentId, action: it.action ?? "reschedule", preferred: it.preferred } };
    case "book_ride":
      if (!next) return { error: `${n} has no upcoming appointment to book a ride for.` };
      return { summary: `Book ${n}'s usual auto/driver to ${next.doctor} (${next.slotSpoken}) and back`, tool: "book_ride", args: { appointment_id: next.appointmentId } };
    case "run_errand": return { summary: `Ask ${n}'s ${it.kind ?? "shop"} to deliver${it.items?.length ? `: ${it.items.join(", ")}` : it.kind === "gas" ? " a gas cylinder" : ""}`, tool: "run_errand", args: { kind: it.kind ?? "other", items: (it.items ?? []).map((name) => ({ name })) } };
    case "call_now": return { summary: `KaiseHo calls ${n} now for a quick check-in`, tool: "call_now", args: {} };
    case "connect_me": return { summary: `Ring you first, then ${n}, and join you on one call`, tool: "connect_me_to_elder", args: { reason: "wants to talk" } };
  }
}

/** Voice notes: ElevenLabs speech-to-text (Scribe). Used when the AI model can't take audio. */
export async function transcribeElevenLabs(audio: Buffer, mimeType = "audio/ogg", fetcher: typeof fetch = fetch): Promise<string | null> {
  if (!env.ELEVENLABS_API_KEY) return null;
  try {
    const form = new FormData();
    form.append("model_id", "scribe_v1");
    form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), "voice.ogg");
    const r = await fetcher("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": env.ELEVENLABS_API_KEY }, body: form, signal: AbortSignal.timeout(30000) });
    if (!r.ok) { console.warn("[stt]", r.status); return null; }
    const j = (await r.json()) as { text?: string };
    return j.text?.trim() || null;
  } catch (err) {
    console.warn("[stt]", (err as Error).message);
    return null;
  }
}
