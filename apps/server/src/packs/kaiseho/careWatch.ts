import type { Elder, WatchDay } from "@kaiseho/shared";
import { env } from "../../env";
import { addDays, localDate } from "../../engine/ids";
import { every } from "../../engine/scheduler";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";
import { pr } from "./pronouns";

/**
 * Care watch (every 5 minutes, per parent):
 *  - Ayushman Vay Vandana: tell the family once when a parent is 70+ and the card status is unknown.
 *  - Watch safety: real watch data that looks wrong triggers a family alert AND a gentle check-in call.
 *      · inactivity: by early afternoon almost no steps on a day she'd usually have walked a lot;
 *      · heart rate: the last ~20 minutes of readings all very high (>120) or very low (<40).
 *    Only on fresh data (the phone synced in the last 2 hours), between 08:00 and 21:00 her time,
 *    at most once a day per kind, never right after another call. The check-in starts by asking
 *    how she feels and brings in Sehat Didi if anything is off (health_check_note).
 */
export const WATCH_LIMITS = { inactiveFrom: 12 * 60 + 30, inactiveUntil: 15 * 60, inactiveSteps: 150, usualMin: 2000, hrHigh: 120, hrLow: 40, hrWindowMin: 20, hrMinSamples: 8, freshMin: 120, quietFrom: 8 * 60, quietUntil: 21 * 60 };

const minuteOf = (tz: string, at = new Date()) => { const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at).split(":").map(Number); return h * 60 + m; };
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : undefined; };

export type WatchSignal = { kind: "inactive" | "hr_high" | "hr_low"; text: string; question: string };

/** Pure check on her watch days: what (if anything) looks wrong right now. */
export function watchSignals(days: WatchDay[], today: string, nowMin: number, lastSyncMinAgo: number | undefined): WatchSignal[] {
  if (lastSyncMinAgo === undefined || lastSyncMinAgo > WATCH_LIMITS.freshMin) return [];
  const t = days.find((d) => d.date === today);
  const before = days.filter((d) => d.date < today && d.date >= addDays(today, -14));
  const out: WatchSignal[] = [];
  const usual = median(before.map((d) => d.steps ?? 0).filter((s) => s > 0));
  if (nowMin >= WATCH_LIMITS.inactiveFrom && nowMin <= WATCH_LIMITS.inactiveUntil && usual !== undefined && usual >= WATCH_LIMITS.usualMin && before.length >= 3 && (t?.steps ?? 0) < WATCH_LIMITS.inactiveSteps) {
    out.push({ kind: "inactive", text: `almost no movement today (${t?.steps ?? 0} steps by ${Math.floor(nowMin / 60)}:${String(nowMin % 60).padStart(2, "0")}; she usually walks about ${usual.toLocaleString("en-IN")} a day)`, question: "Ask gently how her day is going and whether she's feeling all right; she hasn't moved around much today." });
  }
  const hr = Object.entries(t?.hr ?? {}).map(([m, bpm]) => ({ m: Number(m), bpm })).filter((s) => s.m > nowMin - WATCH_LIMITS.hrWindowMin - 25 && s.m <= nowMin).sort((a, b) => a.m - b.m);
  const last = hr.at(-1);
  if (last && nowMin - last.m <= 25) {
    const win = hr.filter((s) => s.m > last.m - WATCH_LIMITS.hrWindowMin);
    if (win.length >= WATCH_LIMITS.hrMinSamples && win.every((s) => s.bpm > WATCH_LIMITS.hrHigh)) out.push({ kind: "hr_high", text: `a high heart rate for the last ${WATCH_LIMITS.hrWindowMin} minutes (around ${Math.round(win.reduce((a, s) => a + s.bpm, 0) / win.length)} bpm)`, question: "Her watch shows a fast heartbeat. Ask calmly how she feels (palpitations, chest discomfort, breathless, dizzy?) and transfer to Sehat Didi for a quick check." });
    else if (win.length >= WATCH_LIMITS.hrMinSamples && win.every((s) => s.bpm < WATCH_LIMITS.hrLow)) out.push({ kind: "hr_low", text: `a very low heart rate for the last ${WATCH_LIMITS.hrWindowMin} minutes (around ${Math.round(win.reduce((a, s) => a + s.bpm, 0) / win.length)} bpm)`, question: "Her watch shows a very slow heartbeat. Ask calmly how she feels (dizzy, faint, very tired?) and transfer to Sehat Didi for a quick check." });
  }
  return out;
}

/** The note the next call uses (via health_check_note) after a watch signal today. */
export async function watchCheckNote(elder: Elder): Promise<string | undefined> {
  const today = localDate(elder.tz);
  const a = (await getRepo().listAlerts(elder.familyId)).find((x) => x.elderId === elder.elderId && (x.data as { watchSignal?: string }).watchSignal && localDate(elder.tz, new Date(x.createdAt)) === today);
  if (!a) return undefined;
  const checked = (await getRepo().listHealthChecks(elder.elderId)).some((h) => h.createdAt >= a.createdAt);
  return checked ? undefined : String((a.data as { question?: string }).question ?? "Her watch showed something unusual today. Ask kindly how she feels, and bring in Sehat Didi if anything is off.");
}

export async function checkWatchSafety(elder: Elder, now = new Date()): Promise<WatchSignal[]> {
  const repo = getRepo();
  const nowMin = minuteOf(elder.tz, now);
  if (nowMin < WATCH_LIMITS.quietFrom || nowMin > WATCH_LIMITS.quietUntil) return [];
  const today = localDate(elder.tz, now);
  const days = await repo.listWatchDays(elder.elderId, addDays(today, -14));
  const fresh = days.map((d) => Date.parse(d.updatedAt)).filter((x) => !Number.isNaN(x));
  const lastSyncMinAgo = fresh.length ? Math.round((now.getTime() - Math.max(...fresh)) / 60_000) : undefined;
  const signals = watchSignals(days, today, nowMin, lastSyncMinAgo);
  if (!signals.length) return [];
  const alerts = (await repo.listAlerts(elder.familyId)).filter((a) => a.elderId === elder.elderId && localDate(elder.tz, new Date(a.createdAt)) === today);
  const fired: WatchSignal[] = [];
  for (const s of signals) {
    if (alerts.some((a) => (a.data as { watchSignal?: string }).watchSignal === s.kind)) continue;
    const p = pr(elder);
    const heart = s.kind !== "inactive";
    await createAlert({
      elder, severity: heart ? "urgent" : "watch", type: "health_change",
      title: heart ? `${elder.preferredName}'s watch shows ${s.kind === "hr_high" ? "a fast" : "a very slow"} heartbeat` : `${elder.preferredName} has barely moved today`,
      body: `${elder.preferredName}'s watch shows ${s.text}. KaiseHo is calling ${p.her} now to check ${p.she}'s okay. A watch isn't a medical device: if ${p.she} doesn't answer, please call ${p.her}.`,
      data: { watchSignal: s.kind, question: s.question },
      buttons: [[{ text: `☎️ I'll call ${elder.preferredName}`, callback_data: `called:${elder.elderId}` }, { text: "🤝 Connect me", callback_data: `lc:${elder.elderId}` }]],
    });
    fired.push(s);
  }
  if (!fired.length || elder.status !== "active") return fired;
  // One check-in call for all of today's signals, unless she was just on a call.
  const calls = await repo.listCalls(elder.elderId);
  const recent = calls.some((c) => c.status === "in_progress" || c.status === "ringing" || Date.parse(c.endedAt ?? c.startedAt ?? "0") > now.getTime() - 90 * 60_000);
  if (!recent && env.ENABLE_DAILY_CALLS) {
    const { callElder } = await import("./calls");
    await callElder(elder, "checkin").catch((err) => console.warn(`[care-watch] ${elder.preferredName}: ${(err as Error).message}`));
  }
  return fired;
}

export async function tickCareWatch(now = new Date()): Promise<void> {
  const { checkSchemes } = await import("./schemes");
  for (const elder of await getRepo().listAllElders()) {
    if (elder.status === "pending_consent" || elder.status === "stopped") continue;
    await checkSchemes(elder).catch(() => false);
    await checkWatchSafety(elder, now).catch((err) => console.warn("[care-watch]", (err as Error).message));
    await (await import("./rides")).rideReminders(elder, now).catch((err) => console.warn("[rides]", (err as Error).message));
    // Keep the nearest-hospital list warm so an emergency never waits for the map.
    void (await import("./nearby")).nearbyHelp(elder).catch(() => null);
  }
}

export function startCareWatch(): void {
  every("care-watch", 5 * 60_000, async () => { await tickCareWatch(); });
}
