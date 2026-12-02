import type { Elder, Member } from "@kaiseho/shared";
import { localDate } from "../../engine/ids";
import { getRepo } from "../../repo";
import { localToUtc } from "./reminders";

/**
 * Who in the family is free to talk right now, set from Telegram ("🟢 Free now / 🔴 Busy 1 hour / 🌙 Busy today").
 * A status always expires on its own, so a forgotten "busy" never blocks her for days.
 * Used before connecting a NORMAL call. Emergencies ignore it completely and ring straight away.
 */
export type AvailabilityChoice = "free" | "busy1h" | "busy2h" | "busytoday";
export type Availability = { status: "free" | "busy" | "unknown"; until?: string };

const FREE_HOURS = 3;

export function untilFor(choice: AvailabilityChoice, tz: string, now = new Date()): Date {
  if (choice === "free") return new Date(now.getTime() + FREE_HOURS * 3600_000);
  if (choice === "busy1h") return new Date(now.getTime() + 3600_000);
  if (choice === "busy2h") return new Date(now.getTime() + 2 * 3600_000);
  return localToUtc(`${localDate(tz, now)}T23:59:00`, tz); // busy for the rest of today
}

export function statusOf(m: Pick<Member, "availability">, now = new Date()): Availability {
  const a = m.availability;
  if (!a || Date.parse(a.until) <= now.getTime()) return { status: "unknown" };
  return { status: a.status, until: a.until };
}

export async function setAvailability(member: Member, choice: AvailabilityChoice, tz: string, now = new Date()): Promise<Member> {
  const until = untilFor(choice, tz, now);
  const next: Member = { ...member, availability: { status: choice === "free" ? "free" : "busy", until: until.toISOString(), setAt: now.toISOString() } };
  await getRepo().putMember(next);
  return next;
}

export const clock = (iso: string, tz: string) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));

/**
 * Who to connect for a normal (non-emergency) call. Anyone not marked busy can be rung ("unknown" = ring as before).
 * Returns the requested person if they're reachable, otherwise a free alternative to OFFER (she must say yes again).
 */
export function pickReachable(members: Member[], requested: Member, now = new Date()): { target?: Member; alternative?: Member; busyUntil?: string } {
  const st = statusOf(requested, now);
  if (st.status !== "busy") return { target: requested };
  const others = members.filter((m) => m.memberId !== requested.memberId && m.phone && (m.role === "primary" || m.role === "secondary"));
  const alt = others.find((m) => statusOf(m, now).status === "free") ?? others.find((m) => statusOf(m, now).status === "unknown");
  return { alternative: alt, busyUntil: st.until };
}

/** One line for the call context: "Ravi: busy until 6:00 pm; Priya: free now". */
export async function availabilityNote(elder: Elder, now = new Date()): Promise<string> {
  const members = (await getRepo().listMembers(elder.familyId)).filter((m) => m.role === "primary" || m.role === "secondary");
  const bits = members.map((m) => {
    const s = statusOf(m, now);
    return s.status === "free" ? `${m.name}: free now` : s.status === "busy" ? `${m.name}: busy until ${clock(s.until!, elder.tz)}` : "";
  }).filter(Boolean);
  return bits.length ? bits.join("; ") : "not set (anyone can be connected)";
}
