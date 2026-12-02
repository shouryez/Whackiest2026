import { createHash } from "node:crypto";
import type { Call, Elder, Turn } from "@kaiseho/shared";
import { redactPII } from "../../control/redact";
import { addDays, localDate, newId, nowIso } from "../../engine/ids";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";

/**
 * Memory drift, gently: "she told the same story in 3 calls this week" or "asked the same question
 * twice in one call" is something families notice late. KaiseHo keeps NO transcript text for this:
 * each longer sentence of hers becomes hashed 4-word shingles (plus a 6-word topic), stored on the
 * call. Repeats are compared by overlap. It is never a diagnosis, just something worth mentioning
 * to her doctor if it keeps happening. At most one family note a week.
 */
const MIN_WORDS = 8;
const OVERLAP = 0.5;
const MIN_SHARED = 4;

const words = (t: string) => t.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
const h = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);

export function fingerprint(text: string): { topic: string; hashes: string[] } | null {
  const w = words(text);
  if (w.length < MIN_WORDS) return null;
  const hashes = new Set<string>();
  for (let i = 0; i + 4 <= w.length; i++) hashes.add(h(w.slice(i, i + 4).join(" ")));
  return { topic: redactPII(text.split(/\s+/).slice(0, 6).join(" ")).slice(0, 60), hashes: [...hashes] };
}

export function similar(a: { hashes: string[] }, b: { hashes: string[] }): boolean {
  const B = new Set(b.hashes);
  const shared = a.hashes.filter((x) => B.has(x)).length;
  return shared >= MIN_SHARED && shared / Math.min(a.hashes.length, b.hashes.length) >= OVERLAP;
}

/** Repeats inside this call, and stories repeated from earlier calls (last 14 days). */
export function findRepeats(current: { topic: string; hashes: string[] }[], earlier: { callId: string; fingerprints?: { topic: string; hashes: string[] }[] }[]) {
  const inCall: string[] = [];
  current.forEach((f, i) => { if (current.slice(0, i).some((g) => similar(f, g)) && !inCall.includes(f.topic)) inCall.push(f.topic); });
  const across: { topic: string; calls: number }[] = [];
  for (const f of current) {
    const calls = earlier.filter((c) => (c.fingerprints ?? []).some((g) => similar(f, g))).length;
    if (calls >= 1 && !across.some((x) => x.topic === f.topic)) across.push({ topic: f.topic, calls: calls + 1 });
  }
  return { inCall, across };
}

export async function checkRepeats(elder: Elder, call: Call, turns: Turn[]): Promise<{ inCall: string[]; across: { topic: string; calls: number }[]; alerted: boolean }> {
  const repo = getRepo();
  const fps = turns.filter((t) => t.role === "elder").map((t) => fingerprint(t.text)).filter((f): f is NonNullable<typeof f> => f !== null).slice(0, 20);
  if (!fps.length) return { inCall: [], across: [], alerted: false };
  call.fingerprints = fps;
  await repo.putCall(call);
  const today = localDate(elder.tz);
  const earlier = (await repo.listCalls(elder.elderId)).filter((c) => c.callId !== call.callId && c.fingerprints?.length && (c.startedAt ?? "") >= addDays(today, -14));
  const r = findRepeats(fps, earlier);
  // Worth a note: the same story in 3+ calls within a week, or the same question twice in one call (twice this week).
  const story = r.across.find((x) => x.calls >= 3);
  const questions = r.inCall.length;
  if (!story && !questions) return { ...r, alerted: false };
  const recentNote = (await repo.listAlerts(elder.familyId)).some((a) => a.elderId === elder.elderId && (a.data as { repeats?: boolean }).repeats && a.createdAt.slice(0, 10) >= addDays(today, -6));
  if (recentNote) return { ...r, alerted: false };
  const n = elder.preferredName;
  const what = story ? `told the same story (“${story.topic}…”) in ${story.calls} calls recently` : `said the same thing twice in one call (“${r.inCall[0]}…”)`;
  await createAlert({
    elder, severity: "watch", type: "mind",
    title: `${n} ${story ? "repeated a story across calls" : "repeated herself in a call"}`,
    body: `${n} ${what}. Everyone repeats themselves sometimes, and tiredness or a cold can do it. If you notice it more often, it's worth mentioning to ${elder.clinics?.[0]?.doctor ?? "her doctor"}. KaiseHo keeps watching gently.`,
    data: { repeats: true, story: story?.topic, inCall: r.inCall.slice(0, 3) },
  });
  await repo.putMemory({ elderId: elder.elderId, memoryId: newId("mem"), type: "health", importance: 3, private: false, text: `Repetition noticed in calls (${what}).`, source: "tool", lastMentionedAt: nowIso(), createdAt: nowIso() });
  return { ...r, alerted: true };
}
