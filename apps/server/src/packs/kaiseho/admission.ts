import type { Elder } from "@kaiseho/shared";
import { addDays, localDate, newId, nowIso } from "../../engine/ids";
import { editTelegram, escapeHtml as esc, type InlineButton } from "../../engine/notify/telegram";
import { emit } from "../../engine/events";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";

/**
 * Hospital mode. When she's admitted, the family says so once (Telegram /hospital, the dashboard, or
 * Claude): daily calls pause, and every child gets a bedside-shift card for the next two days ("I'll
 * take tonight"); each claim updates every copy. On discharge (/discharge) calls resume with a
 * welcome-home check first, and the family is asked for the discharge prescription so her medicine
 * list is right before the first reminder.
 */
export const SLOT_WORDS: Record<string, string> = { day: "☀️ Day", night: "🌙 Night" };

export function shiftSlots(today: string): string[] {
  return [today, addDays(today, 1)].flatMap((d) => [`${d}:day`, `${d}:night`]);
}

const label = (slot: string, today: string) => {
  const [d, part] = slot.split(":");
  return `${SLOT_WORDS[part]} ${d === today ? "today" : d === addDays(today, 1) ? "tomorrow" : d}`;
};

export function shiftsHtml(elder: Elder, today = localDate(elder.tz)): string {
  const a = elder.admission!;
  const rows = shiftSlots(today).map((s) => `${label(s, today)}: ${a.shifts[s] ? `<b>${esc(a.shifts[s])}</b>` : "<i>open</i>"}`);
  return [`🏥 <b>${esc(elder.preferredName)} is in ${esc(a.hospital)}</b>${a.reason ? ` (${esc(a.reason)})` : ""}`, `Since ${a.since.slice(0, 10)} · daily calls paused`, "", "<b>Bedside shifts</b>", ...rows, "", "<i>Tap a shift to take it. Everyone sees who's covering.</i>"].join("\n");
}

export function shiftButtons(elder: Elder, today = localDate(elder.tz)): InlineButton[][] {
  const a = elder.admission!;
  return shiftSlots(today).filter((s) => !a.shifts[s]).map((s) => [{ text: `I'll take ${label(s, today).replace(/^\S+\s/, "")} (${s.split(":")[1]})`, callback_data: `hs:${elder.elderId}:${s.split(":")[0].replace(/-/g, "")}:${s.split(":")[1]}` }]);
}

export async function startAdmission(elder: Elder, input: { hospital: string; reason?: string; byName: string }): Promise<Elder> {
  const repo = getRepo();
  elder.admission = { active: true, hospital: input.hospital.slice(0, 80), reason: input.reason?.slice(0, 120), since: nowIso(), byName: input.byName, shifts: {} };
  await repo.putElder(elder);
  const alert = await createAlert({
    elder, severity: "urgent", type: "health_change",
    title: `${elder.preferredName} is in hospital: ${elder.admission.hospital}`,
    body: `${input.byName} turned on hospital mode${input.reason ? ` (${input.reason})` : ""}. Daily calls are paused until discharge. Share the bedside shifts below.`,
    data: { admission: true },
    buttons: [],
  });
  elder.admission.alertId = alert.alertId;
  await repo.putElder(elder);
  // Add the shift buttons to every copy once the messages exist (in the background).
  const snapshot = elder;
  void (await import("./decisions")).addButtonsWhenSent(alert.alertId, () => ({ html: shiftsHtml(snapshot), buttons: shiftButtons(snapshot) }));
  emit("schedule.updated", elder.familyId, { label: `🏥 Hospital mode on: ${elder.admission.hospital} (daily calls paused)` }, elder.elderId);
  return elder;
}

export async function claimShift(elder: Elder, ymd: string, part: string, who: string): Promise<boolean> {
  if (!elder.admission?.active || !/^\d{8}$/.test(ymd) || !(part in SLOT_WORDS)) return false;
  const slot = `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}:${part}`;
  if (elder.admission.shifts[slot]) return false;
  elder.admission.shifts[slot] = who;
  const repo = getRepo();
  await repo.putElder(elder);
  const a = elder.admission.alertId ? await repo.getAlert(elder.admission.alertId) : undefined;
  for (const t of a?.telegram ?? []) await editTelegram(t.chatId, t.messageId, shiftsHtml(elder), shiftButtons(elder));
  emit("schedule.updated", elder.familyId, { label: `🏥 ${who} took the ${slot.replace(":", " ")} shift` }, elder.elderId);
  return true;
}

export async function endAdmission(elder: Elder, byName: string): Promise<Elder> {
  const repo = getRepo();
  if (!elder.admission?.active) return elder;
  const was = elder.admission.hospital;
  elder.admission = { ...elder.admission, active: false, dischargedAt: nowIso() };
  await repo.putElder(elder);
  const tomorrow = addDays(localDate(elder.tz), 1);
  await repo.putMemory({ elderId: elder.elderId, memoryId: newId("mem"), type: "health", importance: 5, private: false, text: `She just came home from ${was}. Welcome her home warmly; ask how she feels, whether she's resting, eating and taking the new medicines, and bring in Sehat Didi if anything is off.`, followUpAfter: tomorrow, followUpDone: false, source: "tool", lastMentionedAt: nowIso(), createdAt: nowIso() });
  const { env } = await import("../../env");
  await createAlert({
    elder, severity: "info", type: "health_change",
    title: `${elder.preferredName} is home from ${was}`,
    body: `${byName} marked the discharge. Daily calls start again tomorrow with a gentle welcome-home check.`,
    data: { admission: false },
    telegramLines: ["📸 Please upload the discharge summary or new prescription on the Health page: KaiseHo reads it, you confirm each line, and her reminders use the new medicines."],
    buttons: [[{ text: "📸 Upload the discharge prescription", url: `${env.DASHBOARD_URL.replace(/\/$/, "")}/app/health` }]],
  });
  emit("schedule.updated", elder.familyId, { label: `🏠 ${elder.preferredName} is home: daily calls resume tomorrow` }, elder.elderId);
  return elder;
}
