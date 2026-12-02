import type { Elder, Reminder } from "@kaiseho/shared";
import { ToolRejected } from "../../control/tiers";
import { redactPII } from "../../control/redact";
import { emit } from "../../engine/events";
import { newId, nowIso } from "../../engine/ids";
import { env } from "../../env";
import { cancelJob, scheduleJob, type Job } from "../../engine/jobs";
import { getRepo } from "../../repo";

/**
 * Reminder and callback calls (plan.md P2-11). The elder asks by voice ("remind me at 6 to call the plumber"),
 * or the family sets one from the dashboard / Claude. Either way it is a short call at that time,
 * and anyone in the family can see and cancel it.
 */
export const MAX_UPCOMING = 5;

function tzOffsetMinutes(tz: string, at: Date): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** "2026-12-01T18:00" in the elder's timezone → a UTC instant. */
export function localToUtc(localIso: string, tz: string): Date {
  const guess = new Date(`${localIso.slice(0, 19)}Z`);
  if (Number.isNaN(guess.getTime())) throw new ToolRejected("could not understand the time", "ask for the time again, e.g. 6 PM today");
  return new Date(guess.getTime() - tzOffsetMinutes(tz, guess) * 60000);
}

/** "today at 6:00 pm" / "tomorrow at 9:30 am" / "Saturday at 6:00 pm". */
export function spokenWhen(d: Date, tz: string, now = new Date()): string {
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(x);
  const label = day(d) === day(now) ? "today" : day(d) === day(new Date(now.getTime() + 86400_000)) ? "tomorrow" : new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "long" }).format(d);
  return `${label} at ${new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d)}`;
}

export async function upcomingReminders(elder: Elder): Promise<(Reminder & { whenSpoken: string })[]> {
  const now = Date.now() - 60_000;
  return (await getRepo().listReminders(elder.elderId))
    .filter((r) => r.status === "scheduled" && new Date(r.whenUtc).getTime() >= now)
    .sort((a, b) => a.whenUtc.localeCompare(b.whenUtc))
    .map((r) => ({ ...r, whenSpoken: spokenWhen(new Date(r.whenUtc), elder.tz) }));
}

export async function createReminder(elder: Elder, input: { kind: "reminder" | "callback"; text: string; when: Date; createdBy: string }): Promise<Reminder & { whenSpoken: string }> {
  if (input.when.getTime() < Date.now() - 60_000) throw new ToolRejected("that time has passed", "ask for a time later today or tomorrow");
  if (input.when.getTime() > Date.now() + 30 * 86400_000) throw new ToolRejected("too far ahead", "reminders can be up to 30 days ahead");
  if ((await upcomingReminders(elder)).length >= MAX_UPCOMING) throw new ToolRejected(`already ${MAX_UPCOMING} reminders waiting`, "ask the family to cancel one first");
  const reminder: Reminder = {
    elderId: elder.elderId, reminderId: newId(input.kind === "callback" ? "cb" : "rem"), kind: input.kind,
    text: input.kind === "callback" ? "callback" : redactPII(input.text).slice(0, 200), whenUtc: input.when.toISOString(),
    status: "scheduled", createdAt: nowIso(), createdBy: input.createdBy,
  };
  await getRepo().putReminder(reminder);
  await scheduleJob(reminder.reminderId, input.when, reminderJob(reminder));
  emit("call.scheduled", elder.familyId, { reason: input.kind, at: reminder.whenUtc, text: reminder.text, reminderId: reminder.reminderId, by: input.createdBy }, elder.elderId);
  return { ...reminder, whenSpoken: spokenWhen(input.when, elder.tz) };
}

function reminderJob(r: Reminder): Job {
  return { type: "call", elderId: r.elderId, reason: r.kind, reminderId: r.reminderId, ...(r.kind === "reminder" ? { extras: { reminder_text: r.text } } : {}) };
}

/** How late a reminder may still be placed after a restart (a 6 pm "take your tablet" at 6:20 is still useful). */
export const LATE_GRACE_MS = 30 * 60_000;

/**
 * On startup: local timers don't survive a restart, but every reminder/callback is saved, so re-arm them.
 * Future ones are scheduled again; ones that came due while the server was down are placed now (within
 * LATE_GRACE_MS) or marked missed and the family is told, never silently dropped.
 */
export async function restoreReminders(now = new Date()): Promise<{ rearmed: number; late: number; missed: number }> {
  const out = { rearmed: 0, late: 0, missed: 0 };
  if (env.SCHEDULER === "eventbridge") return out; // cloud schedules persist on their own
  const repo = getRepo();
  for (const elder of await repo.listAllElders()) {
    for (const r of await repo.listReminders(elder.elderId)) {
      if (r.status !== "scheduled") continue;
      const at = Date.parse(r.whenUtc);
      if (at > now.getTime()) { await scheduleJob(r.reminderId, new Date(at), reminderJob(r)); out.rearmed++; continue; }
      if (now.getTime() - at <= LATE_GRACE_MS) { await scheduleJob(r.reminderId, new Date(now.getTime() + 5_000), reminderJob(r)); out.late++; continue; }
      await repo.putReminder({ ...r, status: "missed" });
      const { createAlert } = await import("./alerts");
      await createAlert({
        elder, severity: "watch", type: "checkin",
        title: `Missed ${r.kind === "callback" ? "callback" : "reminder"} call for ${elder.preferredName}`,
        body: `KaiseHo couldn't place the ${spokenWhen(new Date(at), elder.tz)} ${r.kind === "callback" ? "callback" : `reminder ("${r.text}")`} because the server was offline. Please call ${elder.preferredName} or set it again.`,
        data: { reminderId: r.reminderId },
      });
      out.missed++;
    }
  }
  return out;
}

export async function cancelReminder(elder: Elder, reminderId: string, by: string): Promise<Reminder> {
  const repo = getRepo();
  const r = (await repo.listReminders(elder.elderId)).find((x) => x.reminderId === reminderId);
  if (!r) throw Object.assign(new ToolRejected("unknown reminder"), { status: 404 });
  if (r.status !== "scheduled") return r;
  r.status = "cancelled";
  await repo.putReminder(r);
  await cancelJob(reminderId).catch(() => {});
  emit("schedule.updated", elder.familyId, { reminderId, cancelled: true, by }, elder.elderId);
  return r;
}
