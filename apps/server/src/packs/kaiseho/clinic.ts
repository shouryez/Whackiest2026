import type { Appointment, Elder } from "@kaiseho/shared";
import { env } from "../../env";
import { elevenLabsReady, isPlaceholderPhone, placeOutboundCall } from "../../engine/calls";
import { emit } from "../../engine/events";
import { addDays, localDate, newId, nowIso } from "../../engine/ids";
import { scheduleAt } from "../../engine/scheduler";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";

/**
 * Clinic-calling agent, Ek Call "Act" mode (plan.md P2-14 / Section 9.3).
 * KaiseHo calls the clinic on the elder's behalf, discloses it is an AI, shares only her name
 * and "follow-up visit", books a slot via its own MCP door (/mcp/clinic), then tells the family
 * and tells her in the next check-in call. Without a clinic agent configured: a labelled simulation.
 */
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const HINDI_DAYS: Record<string, number> = { ravivar: 0, somvar: 1, mangalvar: 2, budhvar: 3, guruvar: 4, shukravar: 5, shanivar: 6 };

/** "morning" / "afternoon" / "evening" at the clinic's (her) local time, for a natural greeting. */
export function partOfDay(tz = "Asia/Kolkata", now = new Date()): string {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now));
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}

export function spokenSlot(iso: string, tz = "Asia/Kolkata"): string {
  const d = new Date(`${iso.slice(0, 16)}:00+05:30`);
  return new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
}

/** "Thursday morning" → next Thursday 10:30 (local ISO, no zone). Used by the simulation and as a hint. */
export function suggestSlot(preferred: string, tz = "Asia/Kolkata", today = localDate(tz)): string {
  const p = preferred.toLowerCase();
  let dow = DAYS.findIndex((d) => p.includes(d) || p.includes(d.slice(0, 3)));
  if (dow < 0) for (const [k, v] of Object.entries(HINDI_DAYS)) if (p.includes(k)) dow = v;
  const todayDow = new Date(`${today}T00:00:00Z`).getUTCDay();
  let ahead = p.includes("tomorrow") || p.includes("kal") ? 1 : dow < 0 ? 2 : (dow - todayDow + 7) % 7 || 7;
  if (ahead === 0) ahead = 7;
  const time = /evening|shaam|sham/.test(p) ? "17:30" : /afternoon|dopahar/.test(p) ? "15:00" : /morning|subah/.test(p) ? "10:30" : "11:00";
  return `${addDays(today, ahead)}T${time}`;
}

export async function requestAppointment(elder: Elder, input: { preferred: string; reason?: string; clinicId?: string; requestedBy: string; simulated?: boolean }): Promise<Appointment> {
  const clinic = elder.clinics?.find((c) => c.clinicId === input.clinicId) ?? elder.clinics?.[0];
  if (!clinic) throw new Error(`No clinic saved for ${elder.preferredName}. Add one on the dashboard first.`);
  const appt: Appointment = {
    elderId: elder.elderId, familyId: elder.familyId, appointmentId: newId("appt"), clinicId: clinic.clinicId, clinicName: clinic.name,
    doctor: clinic.doctor, preferred: input.preferred.slice(0, 80), reason: "follow-up visit", status: "requested",
    notes: input.reason?.slice(0, 120), requestedBy: input.requestedBy, createdAt: nowIso(), updatedAt: nowIso(),
  };
  await getRepo().putAppointment(appt);
  emit("appointment.updated", elder.familyId, { appointment: appt, label: `🏥 Appointment requested with ${clinic.doctor} (${appt.preferred})` }, elder.elderId);
  // Call the clinic right away (a demo; production would respect clinic hours).
  void callClinic(elder, appt, { simulated: input.simulated }).catch((err) => console.error("[clinic]", err));
  return appt;
}

export async function callClinic(elder: Elder, appt: Appointment, opts: { simulated?: boolean } = {}): Promise<Appointment> {
  const repo = getRepo();
  const clinic = elder.clinics?.find((c) => c.clinicId === appt.clinicId);
  const live = Boolean(clinic && elevenLabsReady(env.ELEVENLABS_CLINIC_AGENT_ID) && !isPlaceholderPhone(clinic.phone) && !opts.simulated);
  appt.status = "calling"; appt.mode = live ? "live" : "simulated"; appt.updatedAt = nowIso();
  await repo.putAppointment(appt);
  emit("appointment.updated", elder.familyId, { appointment: appt, label: `📞 KaiseHo is calling ${appt.clinicName} to ${appt.change?.action === "cancel" ? "cancel" : appt.change ? "move" : "book"} ${appt.change?.previousSpoken ?? appt.preferred}${live ? "" : " (simulated)"}` }, elder.elderId);

  if (live) {
    try {
      await placeOutboundCall({
        agentId: env.ELEVENLABS_CLINIC_AGENT_ID!, toNumber: clinic!.phone,
        dynamicVariables: {
          appointment_id: appt.appointmentId, elder_id: elder.elderId, patient_name: elder.name, doctor: appt.doctor,
          clinic_name: appt.clinicName, preferred_time: appt.preferred, reason: "a follow-up visit", today_local: spokenSlot(`${localDate(elder.tz)}T09:00`).split(",")[0],
          suggested_slot: suggestSlot(appt.change?.preferred ?? appt.preferred, elder.tz),
          part_of_day: partOfDay(elder.tz),
          call_purpose: appt.change?.action ?? "book",
          existing_slot: appt.change?.previousSpoken ?? "none",
          booking_ref: appt.details?.bookingRef ?? "none",
        },
      });
    } catch (err) {
      await reportNoSlot(elder, appt.appointmentId, `the clinic call didn't go through (${(err as Error).message.slice(0, 60)})`, "failed");
    }
  } else {
    // Simulated receptionist: agrees a few seconds later (book, move or cancel).
    scheduleAt(`clinic-sim-${appt.appointmentId}`, new Date(Date.now() + 6000), async () => {
      if (appt.change?.action === "cancel") await confirmCancellation(elder, appt.appointmentId, "Cancelled by the clinic front desk (simulated call)");
      else await confirmAppointment(elder, appt.appointmentId, suggestSlot(appt.change?.preferred ?? appt.preferred, elder.tz), `${appt.change ? "Moved" : "Booked"} by the clinic front desk (simulated call)`);
    });
  }
  return appt;
}

export async function confirmAppointment(elder: Elder, appointmentId: string, slotLocalIso: string, notes?: string, details?: Appointment["details"]): Promise<Appointment> {
  const repo = getRepo();
  const appt = await repo.getAppointment(elder.elderId, appointmentId);
  if (!appt) throw new Error("unknown appointment");
  if (appt.status === "confirmed") return appt; // idempotent
  const moved = appt.change?.action === "reschedule" ? appt.change : undefined;
  appt.change = undefined;
  appt.status = "confirmed"; appt.slotLocalIso = slotLocalIso.slice(0, 16); appt.slotSpoken = spokenSlot(appt.slotLocalIso, elder.tz);
  if (moved) { appt.ride = undefined; await closeAppointmentMemories(elder, appt); }
  appt.notes = [appt.notes, notes].filter(Boolean).join(" · ").slice(0, 300) || undefined; appt.updatedAt = nowIso();
  const d = Object.fromEntries(Object.entries(details ?? {}).filter(([, v]) => typeof v === "string" && v.trim()).map(([k, v]) => [k, (v as string).trim()])) as NonNullable<Appointment["details"]>;
  if (Object.keys(d).length) appt.details = d;
  await repo.putAppointment(appt);

  // The elder hears it in her next check-in call; the day-of call reminds her.
  await repo.putMessage({ elderId: elder.elderId, messageId: newId("msg"), direction: "to_elder", fromName: "KaiseHo",
    text: `Your appointment with ${appt.doctor} at ${appt.clinicName} is ${moved ? `moved to ${appt.slotSpoken} (instead of ${moved.previousSpoken})` : `booked for ${appt.slotSpoken}`}.${d.arriveBy ? ` Please reach by ${d.arriveBy}.` : ""}${d.bring ? ` Please take: ${d.bring}.` : ""}`, delivered: false, createdAt: nowIso() });
  await repo.putMemory({ elderId: elder.elderId, memoryId: newId("mem"), type: "event", text: `Appointment with ${appt.doctor} on ${appt.slotSpoken}`,
    importance: 4, private: false, followUpAfter: appt.slotLocalIso.slice(0, 10), followUpDone: false, source: "tool", lastMentionedAt: nowIso(), createdAt: nowIso() });

  // One-tap Uber / Ola with her home and the clinic filled in.
  const rides = await import("./rides");
  const links = await rides.rideLinks(elder, appt).catch(() => undefined);
  const rideRow = links ? rides.rideButtons(links) : [];
  const { onAppointmentConfirmed } = await import("./automations");
  const calButtons = await onAppointmentConfirmed(elder, appt).catch(() => undefined);
  await createAlert({ elder, severity: "info", type: "appointment", title: moved ? `Appointment moved: ${appt.slotSpoken}` : `Appointment booked: ${appt.slotSpoken}`,
    body: `KaiseHo called ${appt.clinicName} and booked ${elder.preferredName}'s ${appt.reason} with ${appt.doctor} for ${appt.slotSpoken}. She'll be told in her next call.`,
    data: { appointmentId: appt.appointmentId },
    telegramLines: [
      ...(d.arriveBy ? [`🕘 Reach by: ${d.arriveBy}`] : []), ...(d.bookingRef ? [`🎫 Booking ref: ${d.bookingRef}`] : []), ...(d.fee ? [`💳 Fee: ${d.fee}`] : []),
      ...(d.bring ? [`📎 Bring: ${d.bring}`] : []), ...(d.spokeWith ? [`☎️ Confirmed by ${d.spokeWith} at the front desk`] : []),
      ...(moved ? [`🔁 Moved from ${moved.previousSpoken} at ${elder.preferredName}'s request.`] : []),
      "📅 Tap below to add it to your calendar, or plan to go with her. 🚗 Or let KaiseHo book her usual auto/driver.",
    ],
    buttons: [...(calButtons ?? []), ...rideRow, [{ text: "🛺 Book her usual auto", callback_data: `rd:${elder.elderId}:${appt.appointmentId}` }]] });
  emit("appointment.updated", elder.familyId, { appointment: appt, label: `✅ ${appt.clinicName} confirmed ${appt.slotSpoken}` }, elder.elderId);
  return appt;
}

export async function reportNoSlot(elder: Elder, appointmentId: string, reason: string, status: "no_slot" | "failed" = "no_slot"): Promise<Appointment> {
  const repo = getRepo();
  const appt = await repo.getAppointment(elder.elderId, appointmentId);
  if (!appt) throw new Error("unknown appointment");
  if (appt.change) {
    // Couldn't cancel or move it: the original booking stands.
    const c = appt.change;
    appt.change = undefined; appt.status = "confirmed"; appt.updatedAt = nowIso();
    await repo.putAppointment(appt);
    await createAlert({ elder, severity: "watch", type: "appointment", title: `Couldn't ${c.action === "cancel" ? "cancel" : "move"} the appointment with ${appt.doctor}`,
      body: `${appt.clinicName}: ${reason}. It's still booked for ${appt.slotSpoken}. Please call the clinic yourself if it needs changing.`, data: { appointmentId } });
    emit("appointment.updated", elder.familyId, { appointment: appt, label: `⚠️ ${appt.clinicName}: ${reason} (still booked)` }, elder.elderId);
    return appt;
  }
  appt.status = status; appt.notes = reason.slice(0, 200); appt.updatedAt = nowIso();
  await repo.putAppointment(appt);
  await createAlert({ elder, severity: "watch", type: "appointment", title: `Couldn't book ${appt.doctor} (${appt.preferred})`,
    body: `${appt.clinicName}: ${reason}. Please pick another time, or call the clinic yourself.`, data: { appointmentId } });
  emit("appointment.updated", elder.familyId, { appointment: appt, label: `⚠️ ${appt.clinicName}: ${reason}` }, elder.elderId);
  return appt;
}

// ---------------------------------------------------------------- changes, rides, after the visit

/** Close the "Appointment with … on …" follow-up memory of a booking that moved or was cancelled. */
async function closeAppointmentMemories(elder: Elder, appt: Appointment): Promise<void> {
  const repo = getRepo();
  for (const m of await repo.listMemories(elder.elderId)) {
    if (!m.followUpDone && m.type === "event" && m.text.startsWith(`Appointment with ${appt.doctor}`) && m.text !== `Appointment with ${appt.doctor} on ${appt.slotSpoken}`) await repo.putMemory({ ...m, followUpDone: true });
  }
}

/** "I can't go on Thursday": KaiseHo calls the clinic to cancel or move a confirmed booking. */
export async function changeAppointment(elder: Elder, appointmentId: string, input: { action: "cancel" | "reschedule"; preferred?: string; reason?: string; requestedBy: string; simulated?: boolean }): Promise<Appointment> {
  const repo = getRepo();
  const appt = await repo.getAppointment(elder.elderId, appointmentId);
  if (!appt) throw new Error("unknown appointment");
  if (appt.status !== "confirmed" || !appt.slotLocalIso) throw new Error("only a confirmed appointment can be changed");
  if (appt.slotLocalIso.slice(0, 10) < localDate(elder.tz)) throw new Error("that appointment is already in the past");
  if (input.action === "reschedule" && !(input.preferred && input.preferred.trim().length >= 3)) throw new Error("when should it be instead?");
  appt.change = { action: input.action, preferred: input.preferred?.slice(0, 80), reason: input.reason?.slice(0, 120), previousSlot: appt.slotLocalIso, previousSpoken: appt.slotSpoken, requestedBy: input.requestedBy, at: nowIso() };
  if (input.action === "reschedule") appt.preferred = input.preferred!.slice(0, 80);
  appt.updatedAt = nowIso();
  await repo.putAppointment(appt);
  await createAlert({ elder, severity: "info", type: "appointment",
    title: `${input.requestedBy === "elder" ? `${elder.preferredName} asked to` : "Asked to"} ${input.action === "cancel" ? "cancel" : "move"} the appointment with ${appt.doctor}`,
    body: `${appt.slotSpoken}${input.action === "reschedule" ? ` → ${input.preferred}` : ""}${input.reason ? ` (${input.reason})` : ""}. KaiseHo is calling ${appt.clinicName} now.`, data: { appointmentId } });
  return callClinic(elder, appt, { simulated: input.simulated });
}

/** The clinic confirmed the cancellation (clinic agent tool or simulation). */
export async function confirmCancellation(elder: Elder, appointmentId: string, notes?: string): Promise<Appointment> {
  const repo = getRepo();
  const appt = await repo.getAppointment(elder.elderId, appointmentId);
  if (!appt) throw new Error("unknown appointment");
  if (appt.status === "cancelled") return appt;
  const was = appt.change?.previousSpoken ?? appt.slotSpoken;
  appt.status = "cancelled"; appt.change = undefined; appt.updatedAt = nowIso();
  appt.notes = [appt.notes, notes].filter(Boolean).join(" · ").slice(0, 300) || undefined;
  await repo.putAppointment(appt);
  for (const m of await repo.listMemories(elder.elderId)) if (!m.followUpDone && m.type === "event" && m.text.startsWith(`Appointment with ${appt.doctor}`)) await repo.putMemory({ ...m, followUpDone: true });
  if (appt.ride) {
    const { cancelErrand } = await import("./errands");
    await cancelErrand(elder, appt.ride.errandId, "KaiseHo", "The doctor's appointment was cancelled.").catch(() => undefined);
  }
  await repo.putMessage({ elderId: elder.elderId, messageId: newId("msg"), direction: "to_elder", fromName: "KaiseHo", text: `Your appointment with ${appt.doctor} on ${was} is cancelled, as you asked.`, delivered: false, createdAt: nowIso() });
  await createAlert({ elder, severity: "info", type: "appointment", title: `Appointment cancelled: ${appt.doctor}, ${was}`,
    body: `KaiseHo called ${appt.clinicName} and cancelled ${elder.preferredName}'s appointment.${appt.ride ? " The ride was cancelled too." : ""}`, data: { appointmentId } });
  emit("appointment.updated", elder.familyId, { appointment: appt, label: `🗓️ ${appt.clinicName} cancelled ${was}` }, elder.elderId);
  return appt;
}

/** A ride to the visit through her saved driver/auto: an errand the family (or her yes + their OK) approves. */
export async function bookRide(elder: Elder, appointmentId: string, byName: string, requestedBy = `family:${byName}`): Promise<{ errandId: string; status: string; pickup: string; vendorName: string }> {
  const repo = getRepo();
  const appt = await repo.getAppointment(elder.elderId, appointmentId);
  if (!appt || appt.status !== "confirmed" || !appt.slotLocalIso) throw new Error("there's no confirmed appointment to book a ride for");
  if (appt.ride) {
    const e = await repo.getErrand(elder.elderId, appt.ride.errandId);
    if (e && !["cancelled", "failed", "unavailable"].includes(e.status)) return { errandId: e.errandId, status: e.status, pickup: appt.ride.pickup, vendorName: appt.ride.vendorName };
  }
  const { vendorsFor, createErrand } = await import("./errands");
  const driver = (await vendorsFor(elder)).find((v) => v.kind === "driver" && !v.optedOut);
  if (!driver) throw new Error(`No auto or driver saved for ${elder.preferredName} yet. Add one under Errands → Shops (kind: driver), then try again.`);
  const [h, m] = appt.slotLocalIso.slice(11, 16).split(":").map(Number);
  const t = Math.max(0, h * 60 + m - 45);
  const pickup = `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  const day = appt.slotSpoken?.split(",").slice(0, 2).join(",") ?? appt.slotLocalIso.slice(0, 10);
  const { errand } = await createErrand(elder, {
    vendorId: driver.vendorId, intent: "order", requestedBy, byName,
    items: [{ name: `Ride to ${appt.clinicName} and back` }],
    preferredWindow: `pick-up ${pickup} on ${day}`,
    instructions: `A doctor's visit: pick her up from home at ${pickup} on ${day} for a ${appt.slotLocalIso.slice(11, 16)} appointment at ${appt.clinicName}, wait or come back after about an hour, and bring her home. Agree the fare.`,
  });
  appt.ride = { errandId: errand.errandId, pickup, vendorName: driver.name };
  appt.updatedAt = nowIso();
  await repo.putAppointment(appt);
  return { errandId: errand.errandId, status: errand.status, pickup, vendorName: driver.name };
}

/** The day after: how it went, what the doctor said, whether medicine changed (the family confirms from the prescription). */
export async function recordVisit(elder: Elder, appointmentId: string, v: { went: boolean; doctorSaid?: string; newMedicine?: boolean; medicineWords?: string; nextVisit?: string }): Promise<Appointment> {
  const repo = getRepo();
  const appt = await repo.getAppointment(elder.elderId, appointmentId);
  if (!appt) throw new Error("unknown appointment");
  const { redactPII } = await import("../../control/redact");
  appt.visit = { went: v.went, doctorSaid: v.doctorSaid ? redactPII(v.doctorSaid).slice(0, 300) : undefined, newMedicine: v.newMedicine, medicineWords: v.medicineWords ? redactPII(v.medicineWords).slice(0, 160) : undefined, nextVisit: v.nextVisit?.slice(0, 60), at: nowIso() };
  appt.updatedAt = nowIso();
  await repo.putAppointment(appt);
  for (const m of await repo.listMemories(elder.elderId)) if (!m.followUpDone && m.text === `Appointment with ${appt.doctor} on ${appt.slotSpoken}`) await repo.putMemory({ ...m, followUpDone: true });
  if (v.went && appt.visit.doctorSaid) {
    await repo.putMemory({ elderId: elder.elderId, memoryId: newId("mem"), type: "health", importance: 4, private: false, text: `${appt.doctor} (${appt.slotSpoken?.split(",")[0] ?? "visit"}): ${appt.visit.doctorSaid}`, source: "tool", lastMentionedAt: nowIso(), createdAt: nowIso() });
  }
  const n = elder.preferredName;
  const dash = `${env.DASHBOARD_URL.replace(/\/$/, "")}/app/health`;
  await createAlert({
    elder, severity: v.newMedicine ? "watch" : "info", type: "appointment",
    title: !v.went ? `${n} didn't go to the appointment with ${appt.doctor}` : v.newMedicine ? `${appt.doctor} changed ${n}'s medicine` : `How ${n}'s visit to ${appt.doctor} went`,
    body: !v.went ? `${n} said she didn't make it to the ${appt.slotSpoken} appointment.` : `${appt.visit.doctorSaid ? `“${appt.visit.doctorSaid}”` : "She went."}${appt.visit.medicineWords ? ` Medicine: ${appt.visit.medicineWords}.` : ""}${appt.visit.nextVisit ? ` Next visit: ${appt.visit.nextVisit}.` : ""}`,
    data: { appointmentId },
    telegramLines: v.newMedicine ? ["📸 Please upload a photo of the new prescription on the Health page: KaiseHo reads it, you confirm each line, and her daily call asks about the new medicine by name.", "KaiseHo never changes her medicines from what she says alone."] : [],
    buttons: v.newMedicine ? [[{ text: "📸 Upload the prescription", url: dash }]] : !v.went ? [[{ text: `📞 Book ${appt.doctor} again`, callback_data: `bk:${elder.elderId}` }]] : undefined,
  });
  return appt;
}

/** Saathi's appointment_note: upcoming bookings (move/cancel, ride), and how yesterday's visit went. */
export async function appointmentNote(elder: Elder): Promise<string> {
  const repo = getRepo();
  const today = localDate(elder.tz);
  const appts = await repo.listAppointments(elder.elderId);
  const bits: string[] = [];
  const upcoming = appts.filter((a) => a.status === "confirmed" && a.slotLocalIso && a.slotLocalIso.slice(0, 10) >= today && a.slotLocalIso.slice(0, 10) <= addDays(today, 14));
  const hasDriver = (await (await import("./errands")).vendorsFor(elder)).some((v) => v.kind === "driver" && !v.optedOut);
  for (const a of upcoming.slice(0, 2)) {
    const soon = a.slotLocalIso!.slice(0, 10) <= addDays(today, 3);
    bits.push(`Booked: ${a.doctor} on ${a.slotSpoken} (appointment_id=${a.appointmentId}). If she says she can't go or wants another day, use change_appointment.${soon && !a.ride && hasDriver ? " It's soon and no ride is booked: ask if she'd like her usual auto; if yes, request_errand kind=driver with what = 'ride to the clinic and back', call_at = 45 minutes before the appointment." : ""}${a.ride ? ` A ride is booked (pick-up ${a.ride.pickup}).` : ""}`);
  }
  const past = appts.filter((a) => a.status === "confirmed" && a.slotLocalIso && a.slotLocalIso.slice(0, 10) < today && a.slotLocalIso.slice(0, 10) >= addDays(today, -3) && !a.visit);
  for (const a of past.slice(0, 1)) bits.push(`She had an appointment with ${a.doctor} on ${a.slotSpoken} (appointment_id=${a.appointmentId}). Ask warmly how it went, what the doctor said, whether any medicine was started, stopped or changed, and when to go back; then call after_visit.`);
  return bits.length ? bits.join(" ") : "none";
}
