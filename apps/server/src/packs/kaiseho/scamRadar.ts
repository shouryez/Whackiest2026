import type { Elder, ScamSighting } from "@kaiseho/shared";
import { addDays, localDate, newId, nowIso } from "../../engine/ids";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";

/**
 * Community scam radar. When Chaukidar catches a scam for one parent, KaiseHo records ONLY the pattern
 * and the city (no name, no number, nothing she said). Every OTHER KaiseHo parent in that city, or
 * anywhere once a pattern is spreading across India, hears a one-line heads-up in their next call,
 * and their family gets one Telegram note. One family's close call protects the next.
 */
export const PATTERN_WORDS: Record<string, string> = {
  digital_arrest: "fake police or CBI \"digital arrest\" calls", courier_parcel: "fake courier or parcel-in-customs calls",
  kyc_update: "fake bank KYC-update calls", electricity_cut: "\"your power will be cut tonight\" calls",
  relative_emergency: "\"your relative is in trouble, send money\" calls", lottery_prize: "fake lottery or prize calls",
  safe_account: "\"move your money to a safe account\" calls", remote_access: "calls asking to install a screen-sharing app",
  otp_request: "calls asking for an OTP", investment_scheme: "fake investment-scheme calls",
};
const RECENT_DAYS = 3;
const NATIONAL_MIN = 3; // sightings across India in a week before it counts as "spreading"

const norm = (city?: string) => (city ?? "").trim().toLowerCase();

/** Called when a scam is caught (check_scam score ≥ 0.6). Then gives other families in the city a heads-up. */
export async function recordSighting(elder: Elder, pattern: string): Promise<{ recorded: boolean; warned: number }> {
  if (!pattern || pattern === "none" || !elder.city) return { recorded: false, warned: 0 };
  const repo = getRepo();
  const today = localDate(elder.tz);
  const recent = await repo.listSightings(`${addDays(today, -RECENT_DAYS)}T00:00:00Z`);
  await repo.putSighting({ sightingId: newId("scs"), city: norm(elder.city), pattern, elderId: elder.elderId, familyId: elder.familyId, at: nowIso() });
  // Tell other families in the same city once per pattern per day (their parent also hears it in the next call).
  const alreadyToday = recent.some((s) => s.city === norm(elder.city) && s.pattern === pattern && s.at.slice(0, 10) === today);
  if (alreadyToday) return { recorded: true, warned: 0 };
  let warned = 0;
  for (const other of await repo.listAllElders()) {
    if (other.elderId === elder.elderId || norm(other.city) !== norm(elder.city) || other.status === "stopped") continue;
    await createAlert({
      elder: other, severity: "info", type: "scam",
      title: `Scam alert in ${elder.city}: ${PATTERN_WORDS[pattern] ?? pattern.replace(/_/g, " ")}`,
      body: `Another KaiseHo family in ${elder.city} got one of these today. ${other.preferredName} will hear a gentle heads-up in the next call. No details about the other family are shared.`,
      data: { radar: true, pattern, city: elder.city },
      buttons: [[{ text: "🚩 Report scam numbers (Chakshu)", url: "https://sancharsaathi.gov.in/sfc/" }]],
    }).catch(() => undefined);
    warned++;
  }
  return { recorded: true, warned };
}

/** What's going around near her: same city in the last 3 days (from other parents), or across India this week. */
export async function radarFor(elder: Elder, today = localDate(elder.tz)) {
  const repo = getRepo();
  const week = await repo.listSightings(`${addDays(today, -7)}T00:00:00Z`);
  const others = week.filter((s) => s.elderId !== elder.elderId);
  const local = others.filter((s) => s.city === norm(elder.city) && s.at >= `${addDays(today, -RECENT_DAYS)}T00:00:00Z`);
  const count = (xs: ScamSighting[]) => [...xs.reduce((m, s) => m.set(s.pattern, (m.get(s.pattern) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const national = count(others).filter(([, n]) => n >= NATIONAL_MIN);
  return {
    city: elder.city ?? null,
    local: count(local).map(([pattern, n]) => ({ pattern, label: PATTERN_WORDS[pattern] ?? pattern, reports: n })),
    national: national.map(([pattern, n]) => ({ pattern, label: PATTERN_WORDS[pattern] ?? pattern, reports: n })),
  };
}

/** Saathi's scam_radar line (one pattern, the most local). */
export async function radarNote(elder: Elder): Promise<string> {
  const r = await radarFor(elder);
  const top = r.local[0] ?? r.national[0];
  if (!top) return "none";
  const where = r.local[0] ? `in ${elder.city}` : "across India";
  const primary = (await getRepo().listMembers(elder.familyId)).find((m) => m.role === "primary")?.name ?? "her family";
  return `Heads-up to share once, calmly, near the end: ${top.label} are going around ${where} this week. If anyone calls like that: don't pay, don't share any OTP, hang up and call ${primary}. Don't scare her.`;
}
