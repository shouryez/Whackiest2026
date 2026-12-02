import type { Call, Elder, Person, PersonMention, Turn } from "@kaiseho/shared";
import { z } from "zod";
import { addDays, localDate, nowIso } from "../../engine/ids";
import { llmJson } from "../../engine/llm";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";

/**
 * "Her people": everyone she talks about in her calls (friends, neighbours, temple group, helpers, family),
 * where she sees them and how she feels about them. Two uses:
 *  1. Ravi gets something real to ask about ("How did Kamala aunty's surgery go?").
 *  2. A loneliness signal: how many different people she mentions per 30 days. A sharp drop is an early warning.
 * Respects her consent (shareMemories) and never stores phone numbers; only names she says herself.
 */

export const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40);
const firstToken = (name: string) => slug(name).split("-")[0];
/** Our own agents and the product are not people in her life. */
const NOT_PEOPLE = new Set(["saathi", "sehat", "chaukidar", "munshi", "kaiseho", "ek", "amma", "appa"]);

const Extracted = z.object({
  people: z.array(z.object({
    name: z.string().min(1).max(40),
    relation: z.string().max(40).optional(),
    where: z.string().max(40).optional(),
    how: z.enum(["met", "phone", "talked_about"]).default("talked_about"),
    feeling: z.enum(["warm", "neutral", "worried", "upset"]).default("neutral"),
    note: z.string().max(140).optional(),
  })).max(12),
});
type Found = z.infer<typeof Extracted>["people"][number];

/** Find the existing person this name refers to ("Kamala" → "Kamala aunty"), or undefined for someone new. */
export function matchPerson(people: Person[], name: string): Person | undefined {
  const id = slug(name);
  return people.find((p) => p.personId === id) ?? (() => {
    const t = firstToken(name);
    const same = people.filter((p) => firstToken(p.name) === t);
    return same.length === 1 ? same[0] : undefined;
  })();
}

async function extractWithAI(elder: Elder, turns: Turn[], known: string[]): Promise<Found[] | null> {
  const transcript = turns.map((t) => `${t.role === "elder" ? elder.preferredName : "Saathi"}: ${t.text}`).join("\n").slice(-6000);
  if (!transcript.trim()) return [];
  const out = await llmJson({
    system: `You read a short phone call between ${elder.preferredName} (an elderly person) and Saathi (an AI helper). List the real people in ${elder.preferredName}'s life that ${elder.preferredName} mentions: family, friends, neighbours, temple or club friends, helpers (maid, milkman, driver), doctors.
Rules: use the name as she says it ("Kamala aunty"); reuse these known names when it's the same person: ${known.join(", ") || "none yet"}. Exclude Saathi, Sehat Didi, Chaukidar, Munshi ji, KaiseHo, TV or film characters, public figures, and roles with no particular person. relation: a short word like "neighbour", "temple friend", "sister", "son", "maid". where: where they met or talked ("temple", "park", "home", "phone"). how: "met" if she saw them, "phone" if they spoke on the phone, otherwise "talked_about". feeling: how she sounded about them. note: one short factual line ("cataract surgery on Friday"). If nobody is mentioned, return {"people": []}.`,
    user: transcript,
    schema: Extracted,
    timeoutMs: 25000,
  });
  return out ? out.people.map((p) => ({ ...p, how: p.how ?? "talked_about", feeling: p.feeling ?? "neutral" })) : null;
}

/** Without an AI we can still catch people she has mentioned before (and the family), by name. */
function extractByName(elder: Elder, turns: Turn[], known: { name: string; relation?: string }[]): Found[] {
  const said = turns.filter((t) => t.role === "elder").map((t) => t.text);
  const out: Found[] = [];
  for (const k of known) {
    const t = k.name.split(/\s+/)[0];
    if (t.length < 3) continue;
    const re = new RegExp(`(^|[^\\p{L}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu");
    const line = said.find((s) => re.test(s));
    if (line) out.push({ name: k.name, relation: k.relation, how: "talked_about", feeling: "neutral", note: line.slice(0, 140) });
  }
  return out;
}

/** Merge what she said in one call into her people list. Returns the names touched. */
export async function updatePeopleFromCall(elder: Elder, call: Pick<Call, "callId" | "startedAt">, turns: Turn[]): Promise<string[]> {
  if (!turns.some((t) => t.role === "elder")) return [];
  const repo = getRepo();
  const people = await repo.listPeople(elder.elderId);
  const members = (await repo.listMembers(elder.familyId)).map((m) => ({ name: m.name, relation: m.relation }));
  const known = [...people.map((p) => ({ name: p.name, relation: p.relation })), ...members];
  const found = (await extractWithAI(elder, turns, known.map((k) => k.name)).catch(() => null)) ?? extractByName(elder, turns, known);
  const date = call.startedAt ? localDate(elder.tz, new Date(call.startedAt)) : localDate(elder.tz);
  const touched: string[] = [];
  for (const f of found) {
    const name = f.name.trim();
    if (!name || NOT_PEOPLE.has(firstToken(name)) || name.toLowerCase() === elder.preferredName.toLowerCase()) continue;
    const existing = matchPerson(people, name);
    const mention: PersonMention = { date, callId: call.callId, how: f.how, feeling: f.feeling, note: f.note?.trim() || undefined };
    const p: Person = existing ?? { elderId: elder.elderId, personId: slug(name), name, places: [], mentions: [], firstMentioned: date, lastMentioned: date, updatedAt: nowIso() };
    if (!p.relation && f.relation) p.relation = f.relation.toLowerCase();
    if (f.where && !p.places.includes(f.where.toLowerCase())) p.places = [...p.places, f.where.toLowerCase()].slice(-5);
    p.mentions = [...p.mentions.filter((m) => m.callId !== call.callId), mention].slice(-40);
    p.lastMentioned = p.lastMentioned > date ? p.lastMentioned : date;
    p.firstMentioned = p.firstMentioned < date ? p.firstMentioned : date;
    p.updatedAt = nowIso();
    await repo.putPerson(p);
    if (!existing) people.push(p);
    touched.push(p.name);
  }
  await checkCircle(elder).catch((err) => console.warn("[people] circle check", (err as Error).message));
  return touched;
}

// ---------------------------------------------------------------- the circle (loneliness signal)

export interface Circle { last30: number; prev30: number; change: number | null; status: "growing" | "steady" | "shrinking" | "new"; monthly: { month: string; count: number }[] }

export function circleOf(people: Person[], today: string): Circle {
  const inRange = (from: string, to: string) => people.filter((p) => p.mentions.some((m) => m.date >= from && m.date <= to)).length;
  const last30 = inRange(addDays(today, -29), today);
  const prev30 = inRange(addDays(today, -59), addDays(today, -30));
  const change = prev30 ? Math.round(((last30 - prev30) / prev30) * 100) : null;
  const status = prev30 < 3 ? "new" : change! <= -40 ? "shrinking" : change! >= 25 ? "growing" : "steady";
  const months = [3, 2, 1, 0].map((k) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - k); return d.toISOString().slice(0, 7); });
  const monthly = months.map((month) => ({ month, count: people.filter((p) => p.mentions.some((m) => m.date.startsWith(month))).length }));
  return { last30, prev30, change, status, monthly };
}

/** One gentle Telegram alert when her circle shrinks sharply (at most every 14 days). */
async function checkCircle(elder: Elder): Promise<void> {
  const repo = getRepo();
  const today = localDate(elder.tz);
  const c = circleOf(await repo.listPeople(elder.elderId), today);
  if (c.status !== "shrinking") return;
  const recent = (await repo.listAlerts(elder.familyId)).some((a) => a.elderId === elder.elderId && a.type === "social" && a.createdAt.slice(0, 10) >= addDays(today, -13));
  if (recent) return;
  const n = elder.preferredName;
  await createAlert({
    elder, severity: "watch", type: "social",
    title: `${n}'s circle got smaller`,
    body: `${n} mentioned ${c.last30} different people in the last 30 days, down from ${c.prev30} the month before. Fewer people around can be an early sign of loneliness. A visit, a family call, or asking about friends she hasn't mentioned can help.`,
    telegramLines: ["👉 Open “Her people” on the dashboard to see who she hasn't mentioned lately."],
  });
}

// ---------------------------------------------------------------- views

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** Something real for the family to ask about this person. */
export function suggestion(p: Person, n: string, today: string): string {
  const last = p.mentions.at(-1);
  const quiet = Math.round((Date.parse(today) - Date.parse(p.lastMentioned)) / 86400_000);
  if (last && (last.feeling === "worried" || last.feeling === "upset")) return `${n} sounded ${last.feeling} about ${p.name} on ${day(last.date)}${last.note ? ` (${last.note})` : ""}. Ask how things are now.`;
  if (quiet >= 21) return `${n} hasn't mentioned ${p.name} in ${Math.round(quiet / 7)} weeks. Ask how ${p.name} is.`;
  if (last?.note) return `Ask ${n} about this: ${last.note}.`;
  return `Ask ${n} what's new with ${p.name}.`;
}

export async function peopleView(elder: Elder) {
  const repo = getRepo();
  const today = localDate(elder.tz);
  if (!(elder.privacy?.shareMemories ?? true)) return { shared: false as const, people: [], circle: circleOf([], today) };
  const people = await repo.listPeople(elder.elderId);
  return {
    shared: true as const,
    circle: circleOf(people, today),
    people: people.map((p) => {
      const last = p.mentions.at(-1);
      const feelings = p.mentions.slice(-5).map((m) => m.feeling);
      // The latest worry wins (that's what the family should ask about); otherwise the general tone.
      const mood = last && (last.feeling === "worried" || last.feeling === "upset") ? "worried" : feelings.includes("warm") ? "warm" : "neutral";
      return {
        personId: p.personId, name: p.name, relation: p.relation ?? null, places: p.places,
        mentions: p.mentions.length, mentions30: p.mentions.filter((m) => m.date >= addDays(today, -29)).length,
        firstMentioned: p.firstMentioned, lastMentioned: p.lastMentioned, daysSince: Math.round((Date.parse(today) - Date.parse(p.lastMentioned)) / 86400_000),
        feeling: mood, lastNote: last?.note ?? null, lastHow: last?.how ?? null,
        recent: p.mentions.slice(-4).reverse().map((m) => ({ date: m.date, how: m.how, feeling: m.feeling, note: m.note ?? null })),
        ask: suggestion(p, elder.preferredName, today),
      };
    }),
  };
}

/**
 * Saathi's people_note: one or two real people to ask about (a worry first, then someone she hasn't
 * mentioned in a while), and, when her circle is shrinking, a gentle nudge to reconnect. "none" if
 * she doesn't share memories or nobody stands out.
 */
export async function peopleNote(elder: Elder): Promise<string> {
  const v = await peopleView(elder);
  if (!v.shared || !v.people.length) return "none";
  const bits: string[] = [];
  const worry = v.people.find((p) => p.feeling === "worried" && p.daysSince <= 21);
  if (worry) bits.push(`She was worried about ${worry.name}${worry.lastNote ? ` (${worry.lastNote})` : ""}: ask how ${worry.name} is now.`);
  const quiet = v.people.filter((p) => p.daysSince >= 21 && p.daysSince <= 90 && p.mentions >= 2).sort((a, b) => b.mentions - a.mentions)[0];
  if (quiet) bits.push(`She hasn't mentioned ${quiet.name}${quiet.relation ? ` (${quiet.relation})` : ""} in ${Math.round(quiet.daysSince / 7)} weeks${quiet.places.length ? `; they used to meet at the ${quiet.places[0]}` : ""}: ask warmly whether they've spoken lately.`);
  if (v.circle.status === "shrinking") {
    bits.push(`Her circle is smaller than last month (${v.circle.last30} people vs ${v.circle.prev30}). If she sounds lonely, gently suggest one small step: a call to a friend, a visit to the ${quiet?.places[0] ?? "temple or park"}, or a family call. If she likes an idea, offer set_reminder or message_family. Never lecture.`);
  }
  return bits.length ? bits.join(" ") : "none";
}

/** Lines for the family chatbot's briefing. */
export async function peopleContextLines(elder: Elder): Promise<string[]> {
  const v = await peopleView(elder);
  if (!v.shared || !v.people.length) return [];
  const c = v.circle;
  return [
    `- Different people mentioned: ${c.last30} in the last 30 days vs ${c.prev30} the 30 before (${c.status})`,
    ...v.people.slice(0, 12).map((p) => `- ${p.name}${p.relation ? ` (${p.relation})` : ""}: last mentioned ${day(p.lastMentioned)}${p.places.length ? `, usually ${p.places.join("/")}` : ""}, ${p.feeling}${p.lastNote ? `; latest: ${p.lastNote}` : ""}`),
  ];
}

// ---------------------------------------------------------------- demo history

/** Demo: three months of her social life, busy in October and quieter in November (a gentle loneliness story). */
export async function seedPeople(elder: Elder): Promise<void> {
  const repo = getRepo();
  const today = localDate(elder.tz);
  const d = (ago: number) => addDays(today, -ago);
  const cast: [string, string, string[], [number, PersonMention["how"], PersonMention["feeling"], string?][]][] = [
    ["Kamala aunty", "neighbour", ["temple", "home"], [[70, "met", "warm", "Temple together"], [45, "met", "warm", "Made laddoos for Deepavali"], [20, "met", "worried", "Cataract surgery coming up"], [2, "talked_about", "worried", "Cataract surgery on Friday"]]],
    ["Saroja", "temple friend", ["temple"], [[65, "met", "warm", "Bhajan group"], [50, "met", "warm", "Bhajan group"], [38, "met", "warm", "Went to Chamundi hills together"]]],
    ["Meenakshi", "temple friend", ["temple"], [[60, "met", "warm", "Bhajan group"], [40, "met", "neutral", "Moved to her son's place in Bangalore"]]],
    ["Shanthamma", "walking friend", ["park"], [[66, "met", "warm", "Morning walk"], [44, "met", "warm", "Morning walk"], [35, "met", "neutral", "Knee trouble, skipping walks"]]],
    ["Gowri", "old school friend", ["phone"], [[55, "phone", "warm", "Talked for an hour about school days"], [36, "phone", "warm", "Planning to visit in January"]]],
    ["Sunita", "maid", ["home"], [[50, "met", "neutral"], [25, "met", "neutral"], [5, "met", "warm", "Her daughter passed her exams"]]],
    ["Ravi", "son", ["phone"], [[48, "phone", "warm"], [30, "phone", "warm"], [12, "phone", "warm"], [3, "phone", "warm", "Coming on Sunday"]]],
    ["Priya", "daughter", ["phone"], [[41, "phone", "warm"], [16, "phone", "warm"], [6, "phone", "warm"]]],
    ["Aarav", "grandson", ["phone"], [[39, "phone", "warm", "School play"], [9, "phone", "warm", "Birthday coming up"]]],
  ];
  for (const [name, relation, places, ms] of cast) {
    const mentions = ms.map(([ago, how, feeling, note]) => ({ date: d(ago), how, feeling, note }));
    await repo.putPerson({ elderId: elder.elderId, personId: slug(name), name, relation, places, mentions, firstMentioned: mentions[0].date, lastMentioned: mentions.at(-1)!.date, updatedAt: nowIso() });
  }
}
