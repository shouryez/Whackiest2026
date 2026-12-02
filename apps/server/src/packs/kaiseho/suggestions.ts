import type { Elder } from "@kaiseho/shared";
import { addDays, localDate } from "../../engine/ids";
import { getRepo } from "../../repo";

/**
 * "KaiseHo suggests": next best actions mined from everything KaiseHo knows about her (readings,
 * medicine logs and stock, check-ins, her people, the watch, appointments, errands, bills, pension,
 * schemes, scam attempts). Each suggestion says WHY (with the numbers) and, where possible, carries a
 * ready action: a family tool and its arguments, run with one tap on Telegram, on the dashboard, or by
 * Claude over MCP. The same human-approval rules apply as everywhere else. Respects her privacy choices.
 */
export type SuggestionAction = { label: string; tool: string; args: Record<string, unknown> } | { label: string; url: string };
export interface Suggestion {
  id: string;
  priority: number; // 0–100, higher first
  category: "health" | "medicines" | "social" | "safety" | "home" | "money" | "appointments" | "watch";
  title: string;
  why: string;
  action?: SuggestionAction;
}

const n0 = (x: number) => Math.round(x * 10) / 10;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export async function suggestionsFor(elder: Elder, today = localDate(elder.tz)): Promise<Suggestion[]> {
  const repo = getRepo();
  const out: Suggestion[] = [];
  const n = elder.preferredName;
  const sharesHealth = elder.privacy?.shareWellbeing ?? true;
  const sharesMeds = elder.privacy?.shareMedicines ?? true;
  const safe = async (fn: () => Promise<void>) => { try { await fn(); } catch (err) { console.warn("[suggest]", (err as Error).message); } };
  const doctor = elder.clinics?.[0]?.doctor ?? "her doctor";
  const appts = await repo.listAppointments(elder.elderId);
  const upcoming = appts.filter((a) => a.status === "confirmed" && (a.slotLocalIso ?? "") >= today);

  // ---- readings: repeated high BP / sugar → see the doctor (unless a visit is already booked)
  await safe(async () => {
    if (!sharesHealth) return;
    const vitals = await repo.listVitals(elder.elderId, addDays(today, -13));
    for (const kind of ["bp", "sugar"] as const) {
      const xs = vitals.filter((v) => v.kind === kind);
      const off = xs.filter((v) => v.status !== "normal");
      if (xs.length >= 3 && off.length >= 3 && off.length / xs.length >= 0.4 && !upcoming.length) {
        out.push({
          id: `vitals-${kind}`, priority: off.some((v) => v.status.startsWith("very")) ? 88 : 72, category: "health",
          title: `Book ${doctor}: ${kind === "bp" ? "BP" : "sugar"} was outside her range ${off.length} of ${xs.length} times`,
          why: `${kind === "bp" ? "Blood pressure" : "Sugar"} readings in the last 2 weeks: ${off.length} of ${xs.length} outside her target (latest ${xs.at(-1)!.value}${xs.at(-1)!.value2 ? `/${xs.at(-1)!.value2}` : ""}). No appointment is booked.`,
          action: { label: `📞 Book ${doctor}`, tool: "book_appointment", args: { preferred: "this week, morning", note: `${kind === "bp" ? "BP" : "Sugar"} review` } },
        });
      }
    }
  });

  // ---- medicines: often missed → a reminder call; running out → order it
  await safe(async () => {
    if (!sharesMeds) return;
    const meds = (await repo.listMedications(elder.elderId)).filter((m) => m.active);
    const logs = (await repo.listMedLogs(elder.elderId, addDays(today, -13))).filter((l) => l.status !== "unsure");
    for (const m of meds) {
      const l = logs.filter((x) => x.medId === m.medId);
      const missed = l.filter((x) => x.status === "missed");
      if (l.length >= 5 && missed.length / l.length >= 0.2) {
        const slot = [...missed.reduce((acc, x) => acc.set(x.slot, (acc.get(x.slot) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "night";
        const at = slot === "morning" ? "09:30" : slot === "afternoon" ? "14:30" : slot === "evening" ? "19:00" : "21:00";
        out.push({
          id: `adherence-${m.medId}`, priority: m.critical ? 80 : 64, category: "medicines",
          title: `${m.name} was missed ${missed.length} of ${l.length} times, mostly the ${slot} dose`,
          why: `Over the last 2 weeks ${n} missed ${missed.length} ${m.name} doses. A short reminder call at ${at} usually fixes it.`,
          action: { label: `⏰ Reminder call at ${at}`, tool: "set_reminder_for_elder", args: { text: `your ${m.name} ${m.dose}`, when_local_iso: `${addDays(today, 1)}T${at}` } },
        });
      }
    }
    const { refills } = await import("./health");
    const busyChemist = (await repo.listErrands(elder.elderId)).some((e) => e.kind === "chemist" && ["awaiting_approval", "queued", "calling", "callback", "booked"].includes(e.status));
    for (const r of (await refills(elder)).filter((x) => x.daysLeft <= 5)) {
      if (busyChemist) break;
      out.push({
        id: `refill-${r.medId}`, priority: r.daysLeft <= 2 ? 90 : 70, category: "medicines",
        title: `${r.name} runs out in ${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"}: order it now`,
        why: `${r.stock} tablets left at ${r.perDay} a day (runs out ${r.runsOut}). No chemist order is in progress.`,
        action: { label: "💊 Ask her chemist to deliver", tool: "run_errand", args: { kind: "chemist", items: [{ name: r.name, qty: `${r.perDay * 30} tablets` }], preferred_window: "today or tomorrow" } },
      });
    }
  });

  // ---- wellbeing changes (pain rising, mood dropping, poor sleep)
  await safe(async () => {
    if (!sharesHealth) return;
    const { detectChanges } = await import("./health");
    for (const c of await detectChanges(elder)) {
      if (c.metric === "pain" && c.to > c.from) out.push({ id: "pain-up", priority: 66, category: "health", title: `Her pain is rising (${n0(c.from)} → ${n0(c.to)} out of 10)`, why: c.text, action: upcoming.length ? undefined : { label: `📞 Book ${doctor}`, tool: "book_appointment", args: { preferred: "this week", note: "pain getting worse" } } });
      if (c.metric === "mood" && c.to < c.from) out.push({ id: "mood-down", priority: 70, category: "social", title: `${n}'s mood dipped this week (${n0(c.from)} → ${n0(c.to)} out of 5)`, why: `${c.text} A call from family today means more than any reminder.`, action: { label: `🤝 Connect me with ${n}`, tool: "connect_me_to_elder", args: { reason: "just to talk" } } });
      if (c.metric === "sleep") out.push({ id: "sleep", priority: 55, category: "health", title: `${n} has been sleeping badly`, why: c.text, action: { label: "💡 What to talk about tonight", tool: "get_conversation_starters", args: {} } });
    }
  });

  // ---- her circle: shrinking, or someone gone quiet
  await safe(async () => {
    const { peopleView } = await import("./people");
    const v = await peopleView(elder);
    if (!v.shared) return;
    if (v.circle.status === "shrinking") {
      out.push({ id: "circle", priority: 68, category: "social", title: `${n}'s circle got smaller: ${v.circle.last30} people this month vs ${v.circle.prev30}`, why: "Fewer people around is an early loneliness signal. A family call this week, or helping her meet a friend, makes a real difference.", action: { label: "👨‍👩‍👧 Start a family call", tool: "start_family_call", args: {} } });
    }
    const quiet = v.people.filter((p) => p.daysSince >= 21 && p.mentions >= 2).sort((a, b) => b.mentions - a.mentions)[0];
    if (quiet) out.push({ id: `quiet-${quiet.personId}`, priority: 45, category: "social", title: `Ask ${n} about ${quiet.name}`, why: `${quiet.name}${quiet.relation ? ` (${quiet.relation})` : ""} used to come up often, but not for ${Math.round(quiet.daysSince / 7)} weeks.`, action: { label: "✉️ Saathi asks in the next call", tool: "leave_message_for_elder", args: { from_name: "Ravi", text: `Ravi wanted to know: how is ${quiet.name}? Have you spoken lately?` } } });
    const worry = v.people.find((p) => p.feeling === "worried" && p.daysSince <= 14);
    if (worry) out.push({ id: `worry-${worry.personId}`, priority: 50, category: "social", title: `${n} is worried about ${worry.name}`, why: worry.ask });
  });

  // ---- safety: repeated scam attempts
  await safe(async () => {
    const scams = (await repo.listAlerts(elder.familyId)).filter((a) => a.elderId === elder.elderId && a.type === "scam" && a.createdAt.slice(0, 10) >= addDays(today, -29));
    if (scams.length >= 2) out.push({ id: "scams", priority: 74, category: "safety", title: `${scams.length} scam attempts on ${n} this month`, why: "Scammers share numbers. Report the callers on Sanchar Saathi (Chakshu) so they get blocked, and remind her: no OTPs, no payments on calls.", action: { label: "🚩 Report the numbers", url: "https://sancharsaathi.gov.in/sfc/" } });
  });

  // ---- the watch went quiet
  await safe(async () => {
    const { lastWatchSync } = await import("./watch");
    const last = await lastWatchSync(elder);
    if (last && last < addDays(today, -2)) out.push({ id: "watch-quiet", priority: 40, category: "watch", title: `${n}'s watch hasn't synced since ${last}`, why: "No sleep, steps or heart rate for the safety checks. The phone app may need opening, or the watch needs charging." });
  });

  // ---- appointments: tomorrow, no ride; a visit with no news afterwards
  await safe(async () => {
    const tomorrow = upcoming.find((a) => a.slotLocalIso!.slice(0, 10) <= addDays(today, 1) && !a.ride);
    if (tomorrow) {
      const { rideLinks } = await import("./rides");
      const links = await rideLinks(elder, tomorrow).catch(() => undefined);
      out.push({ id: `ride-${tomorrow.appointmentId}`, priority: 76, category: "appointments", title: `${tomorrow.doctor} ${tomorrow.slotLocalIso!.slice(0, 10) === today ? "today" : "tomorrow"} at ${tomorrow.slotLocalIso!.slice(11, 16)}: how is ${n} getting there?`, why: `Leave by ${links?.pickup ?? "45 minutes before"}. ${links ? "Uber and Ola open with her home and the clinic already filled in." : ""}`.trim(), action: links ? { label: "🚕 Book Uber", url: links.uber } : { label: "🚗 Book her auto", tool: "book_ride", args: { appointment_id: tomorrow.appointmentId } } });
    }
    const visited = appts.find((a) => a.status === "confirmed" && a.slotLocalIso && a.slotLocalIso.slice(0, 10) < today && a.slotLocalIso.slice(0, 10) >= addDays(today, -4) && !a.visit);
    if (visited) out.push({ id: `visit-${visited.appointmentId}`, priority: 52, category: "appointments", title: `How did ${n}'s visit to ${visited.doctor} go?`, why: "No notes yet. Saathi asks in the next call; if the doctor changed a medicine, upload the prescription so her list stays right." });
  });

  // ---- home & errands: booked but never confirmed
  await safe(async () => {
    const late = (await repo.listErrands(elder.elderId)).find((e) => e.status === "booked" && e.outcome?.etaLocalIso && e.outcome.etaLocalIso.slice(0, 10) < addDays(today, -1));
    if (late) out.push({ id: `late-${late.errandId}`, priority: 58, category: "home", title: `Did the ${late.kind === "gas" ? "gas cylinder" : "order"} from ${late.vendorName} arrive?`, why: `It was due ${late.outcome!.etaSpoken ?? late.outcome!.etaLocalIso}. Saathi asks her too, but a quick check avoids a missed delivery.` });
    const open = (await repo.listNeeds(elder.elderId)).filter((x) => x.status === "open");
    if (open.length >= 3) out.push({ id: "needs", priority: 48, category: "home", title: `${open.length} things on ${n}'s list are still open`, why: open.slice(0, 4).map((x) => x.item).join(", ") + ". One sibling claiming them on Telegram saves a second trip." });
  });

  // ---- money & paperwork
  await safe(async () => {
    const bills = (await repo.listBills(elder.elderId)).filter((b) => b.docType === "bill" && b.status === "due" && b.dueDate && b.dueDate <= addDays(today, 3));
    for (const b of bills.slice(0, 2)) out.push({ id: `bill-${b.billId}`, priority: b.dueDate! <= today ? 78 : 60, category: "money", title: `${b.provider} bill due ${b.dueDate === today ? "today" : `on ${b.dueDate}`}${b.amount ? `: ₹${b.amount}` : ""}`, why: "Paying it avoids a late fee or a disconnection. Mark it paid once done.", action: { label: "✅ Mark paid", tool: "mark_bill_paid", args: { bill_id: b.billId } } });
    const { lifeCertStatus } = await import("./pension");
    const lc = lifeCertStatus(elder, today);
    if (lc.applicable && lc.window.open && lc.status !== "done" && lc.window.daysLeft <= 10) out.push({ id: "life-cert", priority: 82, category: "money", title: `Pension life certificate: ${lc.window.daysLeft} days left`, why: "If it's missed, the pension can be paused. Face authentication on a phone takes 10 minutes." });
    const { vayVandanaStatus } = await import("./schemes");
    const vv = vayVandanaStatus(elder);
    if (vv.needsHelp) out.push({ id: "vay-vandana", priority: 62, category: "money", title: `${n} qualifies for free health cover (₹5 lakh/year)`, why: `She's ${vv.age}: the Ayushman Vay Vandana card covers every Indian over 70. Enrolment is free and takes about 15 minutes.`, action: { label: "🏥 Open the enrolment site", url: vv.portal } });
  });

  // ---- family: nobody has called in a while
  await safe(async () => {
    const calls = await repo.listFamilyCalls(elder.elderId);
    const last = calls.map((c) => c.at).filter(Boolean).sort().at(-1);
    if (last && last.slice(0, 10) < addDays(today, -6)) out.push({ id: "family-call", priority: 56, category: "social", title: `No family call logged for ${n} in a week`, why: `The last one was on ${last.slice(0, 10)}. Even five minutes makes her day.`, action: { label: `🤝 Connect me with ${n}`, tool: "connect_me_to_elder", args: { reason: "a weekly catch-up" } } });
  });

  return out.sort((a, b) => b.priority - a.priority).slice(0, 12);
}

/** One line for Telegram / the call ticker. */
export const suggestionLine = (s: Suggestion) => `${s.title}${s.action ? ` → ${s.action.label}` : ""}`;

/**
 * Run a suggestion's action (Telegram tap, dashboard button, or Claude): through the SAME family tool,
 * policy gate and audit log as any other request; the actor is the person who tapped.
 */
export async function runSuggestion(elder: Elder, id: string, actor: string): Promise<{ ok: boolean; label?: string; result?: unknown; url?: string; error?: string }> {
  const s = (await suggestionsFor(elder)).find((x) => x.id === id);
  if (!s?.action) return { ok: false, error: "that suggestion has no action (or is no longer relevant)" };
  if ("url" in s.action) return { ok: true, label: s.action.label, url: s.action.url };
  const { FAMILY_TOOLS } = await import("./tools/familyTools");
  const tool = (FAMILY_TOOLS as Record<string, { spec: unknown }>)[s.action.tool];
  if (!tool) return { ok: false, error: `unknown tool ${s.action.tool}` };
  const { runTool } = await import("../../control/tiers");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = await runTool(tool.spec as any, { elder_id: elder.elderId, ...s.action.args }, { actor, familyId: elder.familyId });
  const result = JSON.parse(r.content[0].text) as { ok?: boolean; reason?: string };
  return { ok: !r.isError && result.ok !== false, label: s.action.label, result, error: r.isError ? result.reason : undefined };
}
