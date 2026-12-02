import type { Elder } from "@kaiseho/shared";
import { addDays, localDate } from "../../engine/ids";
import { llmChat } from "../../engine/llm";
import { getRepo } from "../../repo";
import { watchSummaries } from "./watch";

/**
 * "Ask about Amma": a chat for the family that answers from everything KaiseHo knows about one parent:
 * her calls, check-ins (mood, sleep, pain), medicines, readings, watch data, alerts, needs, errands,
 * appointments, reminders and memories. It never diagnoses, it says so when the data doesn't cover
 * a question, and it respects her consent: what she chose not to share is never put in front of the AI.
 * Real data only: the dashboard's demo filler for missing watch days is never used here.
 */

export type ChatTurn = { role: "user" | "assistant"; content: string };

const day = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const MOOD = ["", "very low", "low", "okay", "good", "very good"];
const lines = (title: string, xs: string[], empty = "none") => `## ${title}\n${xs.length ? xs.join("\n") : `- ${empty}`}`;

/** A compact plain-text briefing about one parent, for the chat model. */
export async function buildChatContext(elder: Elder): Promise<string> {
  const repo = getRepo();
  const today = localDate(elder.tz);
  const since14 = addDays(today, -13), since30 = addDays(today, -29);
  const share = elder.privacy ?? { shareMedicines: true, shareWellbeing: true, shareMemories: true };
  const n = elder.preferredName;
  const parts: string[] = [];

  parts.push(lines("Profile", [
    `- ${n} (${elder.name})${elder.age ? `, ${elder.age}` : ""}${elder.gender ? `, ${elder.gender}` : ""}, lives in ${elder.city}`,
    `- Speaks: ${elder.languages.join(", ")} · daily call at ${elder.callTimeLocal} · calls ${elder.status.replace("_", " ")}`,
    ...(elder.conditions.length ? [`- Conditions the family listed: ${elder.conditions.join(", ")}`] : []),
    `- Today is ${day(today)}`,
  ]));

  const members = await repo.listMembers(elder.familyId);
  parts.push(lines("Family", members.map((m) => `- ${m.name} (${m.relation ?? m.role})`)));

  const calls = (await repo.listCalls(elder.elderId)).filter((c) => c.startedAt && c.startedAt.slice(0, 10) >= since30).slice(0, 12);
  parts.push(lines("Recent calls (newest first)", calls.map((c) => `- ${day(c.startedAt!)} ${c.reason} call, ${c.status.replace("_", " ")}${c.durationSec ? `, ${Math.round(c.durationSec / 60)} min` : ""}${share.shareWellbeing && c.summary?.family_en ? `: ${c.summary.family_en}` : ""}`)));

  if (share.shareWellbeing) {
    const cis = await repo.listCheckIns(elder.elderId, since14);
    parts.push(lines("Daily check-ins (last 14 days)", cis.map((c) => {
      const bits = [
        c.mood ? `mood ${MOOD[c.mood] ?? c.mood} (${c.mood}/5)` : "", c.sleep ? `slept ${c.sleep}` : "", c.appetite ? `appetite ${c.appetite}` : "",
        c.pain ? `pain ${c.pain.level}/10 (${c.pain.where})` : "", c.energy ? `energy ${c.energy}/5` : "", c.social ? c.social.replace("_", " ") : "",
        c.activity ? c.activity.replace("_", " ") : "", c.highlight ? `said: "${c.highlight}"` : "", c.notes ? `note: ${c.notes}` : "",
      ].filter(Boolean);
      return `- ${day(c.date)}: ${bits.join(", ")}`;
    })));
    const checks = (await repo.listHealthChecks(elder.elderId)).filter((h) => h.createdAt.slice(0, 10) >= since30).slice(0, 6);
    if (checks.length) parts.push(lines("Health checks by Sehat Didi", checks.map((h) => `- ${day(h.createdAt)}: "${h.symptom}", outcome ${h.outcome.replace("_", " ")}${h.redFlags.length ? `, flags: ${h.redFlags.join(", ")}` : ""}`)));
    const watch = await watchSummaries(elder, 14);
    parts.push(lines("Smartwatch (real readings only)", watch.map((w) => `- ${day(w.date)}: ${[
      w.steps !== undefined ? `${w.steps} steps` : "", w.sleepMinutes ? `slept ${Math.floor(w.sleepMinutes / 60)}h ${w.sleepMinutes % 60}m` : "",
      w.restingHr ? `resting HR ${w.restingHr}` : "", w.avgHr ? `avg HR ${w.avgHr} (${w.minHr}–${w.maxHr})` : "",
    ].filter(Boolean).join(", ")}`), "no watch data yet"));
  } else {
    parts.push(`## Wellbeing\n- ${n} chose not to share mood, sleep and wellbeing details with the family.`);
  }

  if (share.shareMedicines) {
    const meds = (await repo.listMedications(elder.elderId)).filter((m) => m.active);
    parts.push(lines("Medicines", meds.map((m) => `- ${m.name} ${m.dose}, ${m.slots.join(" + ")}${m.withFood && m.withFood !== "any" ? `, ${m.withFood} food` : ""}${m.stockCount !== undefined ? `, ${m.stockCount} left` : ""}`)));
    const logs = await repo.listMedLogs(elder.elderId, since14);
    const taken = logs.filter((l) => l.status === "taken").length;
    const missed = logs.filter((l) => l.status !== "taken");
    parts.push(lines("Medicine log (last 14 days)", [
      `- ${taken} of ${logs.length} logged doses taken${logs.length ? ` (${Math.round((taken / logs.length) * 100)}%)` : ""}`,
      ...missed.slice(-8).map((l) => `- ${day(l.date)} ${l.slot}: ${l.medName} ${l.status}${l.note ? ` (${l.note})` : ""}`),
    ]));
    const vitals = await repo.listVitals(elder.elderId, since30);
    parts.push(lines("Readings (last 30 days)", vitals.slice(-20).map((v) => `- ${day(v.date)}: ${v.kind} ${v.value}${v.value2 ? `/${v.value2}` : ""} ${v.unit}${v.context ? ` (${v.context.replace("_", " ")})` : ""}, ${v.status.replace("_", " ")}${v.source === "watch" ? ", from watch" : ""}`)));
  } else {
    parts.push(`## Medicines\n- ${n} chose not to share medicine details with the family.`);
  }

  const MED_ALERTS = new Set(["refill", "medication", "missed_dose", "meds"]);
  const alerts = (await repo.listAlerts(elder.familyId)).filter((a) => a.elderId === elder.elderId && a.createdAt.slice(0, 10) >= since14 && (share.shareMedicines || !MED_ALERTS.has(a.type))).slice(0, 12);
  parts.push(lines("Alerts sent to the family (last 14 days)", alerts.map((a) => `- ${day(a.createdAt)} [${a.severity}] ${a.title}${a.status !== "open" ? ` (${a.status})` : ""}`)));

  const needs = (await repo.listNeeds(elder.elderId)).filter((x) => x.status !== "done");
  parts.push(lines("Household needs she mentioned", needs.map((x) => `- ${x.item}${x.urgency === "soon" ? " (soon)" : ""}, ${x.status}${x.claimedBy ? ` by ${x.claimedBy}` : ""}`)));
  const errands = (await repo.listErrands(elder.elderId)).slice(0, 6);
  parts.push(lines("Errands (shops KaiseHo phoned)", errands.map((e) => `- ${day(e.createdAt)} ${e.vendorName}: ${e.items.map((i) => i.name).join(", ") || e.intent}, ${e.status.replace(/_/g, " ")}${e.outcome?.summary ? `: ${e.outcome.summary}` : ""}`)));
  const appts = (await repo.listAppointments(elder.elderId)).slice(0, 4);
  parts.push(lines("Doctor appointments", appts.map((a) => `- ${a.doctor} at ${a.clinicName}: ${a.status.replace(/_/g, " ")}${a.slotSpoken ? `, ${a.slotSpoken}` : `, wanted ${a.preferred}`}${a.change ? ` (KaiseHo is calling to ${a.change.action === "cancel" ? "cancel" : `move it to ${a.change.preferred}`})` : ""}${a.ride ? `; ride booked, pick-up ${a.ride.pickup}` : ""}${a.visit?.doctorSaid ? `; after the visit she said the doctor said: ${a.visit.doctorSaid}` : ""}`)));
  {
    const v = (await import("./schemes")).vayVandanaStatus(elder);
    parts.push(lines("Government health cover (Ayushman Vay Vandana, free for everyone 70+)", [v.age === null ? "- Age not saved" : v.eligible ? `- Eligible (age ${v.age}); card status: ${v.status.replace(/_/g, " ")}` : `- Not yet eligible (age ${v.age}; eligible in ${v.yearsToGo} years)`]));
  }
  const reminders = (await repo.listReminders(elder.elderId)).filter((r) => r.status === "scheduled");
  parts.push(lines("Upcoming reminder calls", reminders.map((r) => `- ${new Date(r.whenUtc).toLocaleString("en-IN", { timeZone: elder.tz, weekday: "short", hour: "numeric", minute: "2-digit" })}: ${r.kind === "callback" ? "callback" : r.text}`)));

  if (share.shareMemories) {
    const memories = (await repo.listMemories(elder.elderId)).filter((m) => !m.private).sort((a, b) => b.importance - a.importance).slice(0, 12);
    parts.push(lines("Things she has told KaiseHo (shared with family)", memories.map((m) => `- ${m.text}`)));
    const stories = (await repo.listStories(elder.elderId)).slice(0, 6);
    if (stories.length) parts.push(lines("Her story book", stories.map((s) => `- "${s.title}": ${s.text.slice(0, 160)}`)));
  }
  const people = await (await import("./people")).peopleContextLines(elder);
  if (people.length) parts.push(lines("People in her life (from her calls)", people));
  const msgs = (await repo.listMessages(elder.elderId)).slice(-6);
  parts.push(lines("Recent messages", msgs.map((m) => `- ${day(m.createdAt)} ${m.direction === "to_elder" ? `${m.fromName} → ${n}` : `${n} → ${m.toNames?.join(", ") ?? "family"}`}: ${m.text.slice(0, 140)}${m.delivered ? "" : " (not delivered yet)"}`)));

  let text = parts.join("\n\n");
  if (!share.shareMedicines) {
    // She chose not to share medicines: mask every medicine name wherever it appears (summaries, alerts, notes).
    for (const m of await repo.listMedications(elder.elderId)) {
      const word = m.name.split(/\s+/)[0];
      if (word.length > 2) text = text.replace(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[a medicine]");
    }
  }
  return text;
}

export function chatSystemPrompt(elder: Elder, askerName: string, context: string): string {
  const n = elder.preferredName;
  return `You are KaiseHo's family assistant. ${askerName} is asking about ${n}, their elderly parent, who gets a short daily AI check-in call from KaiseHo.

Answer ONLY from the data below (her calls, check-ins, medicines, readings, smartwatch, alerts, needs, errands, appointments, reminders and what she has shared).
- Be warm, clear and brief: 2 to 6 sentences, or a few short bullets for lists. Mention dates ("on Tue, 1 Dec").
- If the data doesn't answer the question, say so plainly and suggest asking her on the next call or calling her. Never guess or invent.
- Never diagnose, interpret symptoms medically or suggest medicine or dose changes. For anything health-related that looks unusual, say it's worth mentioning to her doctor.
- If something looks worrying (a fall, chest pain, several low-mood days, missed medicines, an unacknowledged alert), say so gently and suggest calling her.
- Refer to ${n} by name, and use ${elder.gender === "male" ? "he/him" : elder.gender === "female" ? "she/her" : "their name"}.
- Reply in the language ${askerName} writes in. Plain text, no tables.

DATA ABOUT ${n.toUpperCase()}
${context}`;
}

/** Without an AI, still answer the most common question with real numbers. */
async function rulesAnswer(elder: Elder): Promise<string> {
  const repo = getRepo();
  const today = localDate(elder.tz);
  const last = (await repo.listCalls(elder.elderId)).find((c) => c.summary?.family_en);
  const cis = await repo.listCheckIns(elder.elderId, addDays(today, -6));
  const moods = cis.filter((c) => c.mood).map((c) => c.mood!);
  const logs = await repo.listMedLogs(elder.elderId, addDays(today, -6));
  const taken = logs.filter((l) => l.status === "taken").length;
  return [
    "I can't reach the AI right now, so here's a quick summary from the data:",
    last ? `- Last call (${day(last.startedAt ?? today)}): ${last.summary!.family_en}` : "- No call summaries yet.",
    moods.length ? `- Mood this week: average ${(moods.reduce((a, b) => a + b, 0) / moods.length).toFixed(1)}/5 over ${moods.length} check-ins.` : "",
    logs.length ? `- Medicines this week: ${taken} of ${logs.length} doses taken.` : "",
  ].filter(Boolean).join("\n");
}

export async function askAboutElder(elder: Elder, askerName: string, messages: ChatTurn[]): Promise<{ reply: string; source: "ai" | "rules" }> {
  const context = await buildChatContext(elder);
  const reply = await llmChat({ system: chatSystemPrompt(elder, askerName, context), messages: messages.slice(-12) });
  return reply ? { reply, source: "ai" } : { reply: await rulesAnswer(elder), source: "rules" };
}
