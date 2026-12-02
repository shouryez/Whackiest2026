import { beforeEach, describe, expect, it } from "vitest";
import type { WatchDay } from "@kaiseho/shared";
import { runTool } from "../src/control/tiers";
import { addDays, localDate, nowIso } from "../src/engine/ids";
import { logSymptomCheck } from "../src/packs/kaiseho/careplus";
import { checkWatchSafety, watchSignals } from "../src/packs/kaiseho/careWatch";
import * as clinic from "../src/packs/kaiseho/clinic";
import { buildContext } from "../src/packs/kaiseho/context";
import { addVendor } from "../src/packs/kaiseho/errands";
import { doctorBrief } from "../src/packs/kaiseho/health";
import { initJobs } from "../src/packs/kaiseho/jobs";
import { peopleNote } from "../src/packs/kaiseho/people";
import { checkSchemes, schemeNote } from "../src/packs/kaiseho/schemes";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { AGENT_TOOLS } from "../src/packs/kaiseho/tools";
import { reminderOffer } from "../src/packs/kaiseho/tools/agentTools";
import { watchNote } from "../src/packs/kaiseho/watch";
import { getRepo } from "../src/repo";

/** The agent upgrades: every feature through its real entry point (tool / API function) to alerts and the next call. */
const repo = getRepo();
const elder = async () => (await repo.getElder(DEMO.elderId))!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const agent = (name: keyof typeof AGENT_TOOLS, args: Record<string, unknown>) => runTool(AGENT_TOOLS[name].spec as any, { elder_id: DEMO.elderId, call_id: "call_up", ...args }, { actor: "agent" });
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text);
const alerts = async () => (await repo.listAlerts(DEMO.familyId)).filter((a) => a.elderId === DEMO.elderId);
const day = (date: string, d: Partial<WatchDay>): WatchDay => ({ elderId: DEMO.elderId, date, updatedAt: nowIso(), ...d });

beforeEach(async () => {
  await initJobs();
  await seedDemo({ resetEvents: true });
});

describe("Saathi: watch + people + missed medicine", () => {
  it("mentions only what differs from her usual on the watch", async () => {
    const e = await elder();
    const today = localDate(e.tz);
    for (let i = 2; i <= 9; i++) await repo.putWatchDay(day(addDays(today, -i), { steps: 5000, restingHr: 68, sleep: { [`s${i}`]: { start: `${addDays(today, -i)}T00:00:00Z`, end: `${addDays(today, -i)}T07:00:00Z`, minutes: 420, stages: {} } } }));
    await repo.putWatchDay(day(addDays(today, -1), { steps: 900, restingHr: 70 }));
    await repo.putWatchDay(day(today, { steps: 100, restingHr: 81, sleep: { t: { start: `${today}T00:00:00Z`, end: `${today}T04:00:00Z`, minutes: 240, stages: {} } } }));
    const note = await watchNote(e);
    expect(note).toMatch(/slept only 4 h/);
    expect(note).toMatch(/walked much less yesterday \(900 steps; usually about 5,000\)/);
    expect(note).toMatch(/resting heart rate is 81, higher than her usual 68/);
    expect((await buildContext(e, "daily", "c1")).watch_note).toBe(note);
  });

  it("brings up a worry, someone quiet, and a gentle reconnect when her circle shrinks", async () => {
    const note = await peopleNote(await elder());
    expect(note).toMatch(/worried about Kamala aunty/);
    expect(note).toMatch(/hasn't mentioned .* in \d+ weeks/);
    expect(note).toMatch(/circle is smaller than last month/);
  });

  it("offers a reminder for a dose not taken, at a sensible time", () => {
    expect(reminderOffer("night", 9, true, 9 * 60)).toBe("21:00"); // night dose, asked in the morning
    expect(reminderOffer("morning", 13, false, 13 * 60)).toBe("13:45"); // missed morning dose, 1 pm call
    expect(reminderOffer("night", 22, false, 22 * 60)).toBeUndefined(); // too late in the day
  });
});

describe("Sehat Didi", () => {
  it("a fall + a head knock on a blood thinner is an emergency; fall details reach the family and the doctor brief", async () => {
    const e = await elder();
    await repo.putMedication({ elderId: e.elderId, medId: "med_ecosprin", name: "Ecosprin", dose: "75 mg", slots: ["night"], startDate: addDays(localDate(e.tz), -100), active: true, addedBy: "test" });
    const r = await logSymptomCheck(e, { symptom: "I fell in the bathroom", fall_hit_head: "yes", fall_can_get_up: "yes", fall_minutes_on_floor: 5, callId: "call_up" });
    expect(r.check.outcome).toBe("emergency");
    expect(r.check.fall).toMatchObject({ hitHead: "yes", bloodThinners: ["Ecosprin"] });
    expect(r.check.redFlags).toContain("head injury while on a blood thinner");
    const brief = await doctorBrief(e);
    expect(brief.questionsForDoctor.join(" ")).toMatch(/fall on .* hit her head \(she takes Ecosprin\)/);
  });

  it("can't get up after a fall: emergency, and she's told not to try", async () => {
    const r = await logSymptomCheck(await elder(), { symptom: "fell down near the bed", fall_can_get_up: "no", callId: "call_up" });
    expect(r.check.outcome).toBe("emergency");
    expect(r.say).toMatch(/NOT to try to get up/);
  });

  it("a fall without a head knock: urgent alert; with a knock (no thinner): what to watch for", async () => {
    const r = await logSymptomCheck(await elder(), { symptom: "I slipped and fell", fall_hit_head: "yes", fall_can_get_up: "yes", callId: "call_up" });
    expect(r.check.outcome).toBe("doctor_soon");
    expect(r.say).toMatch(/vomits, feels very sleepy or confused/);
    const a = (await alerts()).find((x) => x.title.includes("had a fall"))!;
    expect(a.severity).toBe("urgent");
    expect(a.body).toMatch(/hit her head/);
  });

  it("asks for a sugar reading when she's shaky and has a sugar meter / diabetes medicine", async () => {
    const r = await logSymptomCheck(await elder(), { symptom: "feeling shaky and sweating", callId: "call_up" });
    expect(r.check.readingsAsked).toContain("sugar");
    expect(r.say).toMatch(/check her sugar/);
  });

  it("flags a new symptom soon after a new medicine (never calling it a side effect)", async () => {
    const e = await elder();
    await repo.putMedication({ elderId: e.elderId, medId: "med_amlo", name: "Amlodipine", dose: "5 mg", slots: ["morning"], startDate: addDays(localDate(e.tz), -4), active: true, addedBy: "test" });
    const r = await logSymptomCheck(e, { symptom: "ankles are swollen and some pain", callId: "call_up" });
    expect(r.check.newMedicines?.[0]).toMatch(/Amlodipine 5 mg/);
    expect((await alerts()).some((a) => /new symptom after a new medicine/.test(a.title))).toBe(true);
  });
});

describe("Chaukidar: she already shared something", () => {
  it("money sent: golden-hour checklist with report links, and the primary child gets a call", async () => {
    const r = parse(await agent("report_scam_loss", { shared: ["money", "otp"], amount_text: "20,000 rupees", paid_by: "upi", when_text: "an hour ago" }));
    expect(r).toMatchObject({ ok: true, family_alerted: true, family_called: true });
    expect(r.say).toMatch(/not her fault/);
    const a = (await alerts()).find((x) => x.type === "scam")!;
    expect(a.severity).toBe("urgent");
    expect(a.title).toMatch(/act in the next hour/);
    expect(a.body).toMatch(/1930/);
    expect(a.body).toMatch(/cybercrime\.gov\.in/);
    expect(a.body).toMatch(/Chakshu/);
    expect(a.body).toMatch(/Block her debit\/credit card/);
  });
});

describe("Munshi ji: Ayushman Vay Vandana", () => {
  it("not eligible at 68; at 72 the family is told once and Saathi asks once", async () => {
    let e = await elder();
    expect(await checkSchemes(e)).toBe(false);
    expect(schemeNote(e)).toBe("none");
    e.age = 72; await repo.putElder(e);
    e = await elder();
    expect(await checkSchemes(e)).toBe(true);
    expect(await checkSchemes(e)).toBe(false); // once
    expect(schemeNote(e)).toMatch(/free government health cover/);
    const r = parse(await agent("log_scheme_status", { status: "no_card" }));
    expect(r.say).toMatch(/family will help her get the card/);
    expect(schemeNote(await elder())).toBe("none"); // answered
  });
});

describe("Clinic: change, ride, after the visit", () => {
  async function booked() {
    const e = await elder();
    const appt = await clinic.requestAppointment(e, { preferred: "Thursday morning", requestedBy: "family:mem_ravi", simulated: true });
    const slot = `${addDays(localDate(e.tz), 3)}T10:30`;
    await repo.putAppointment({ ...(await repo.getAppointment(e.elderId, appt.appointmentId))!, status: "calling" });
    await clinic.confirmAppointment(e, appt.appointmentId, slot, "test", { arriveBy: "10:15 am" });
    return appt.appointmentId;
  }

  it("moving: KaiseHo calls the clinic; the new slot replaces the old and she's told", async () => {
    const id = await booked();
    const before = (await repo.getAppointment(DEMO.elderId, id))!.slotSpoken;
    const r = parse(await agent("change_appointment", { appointment_id: id, action: "reschedule", preferred: "next Monday evening", elder_consented: true }));
    expect(r.ok).toBe(true);
    const calling = (await repo.getAppointment(DEMO.elderId, id))!;
    expect(calling.status).toBe("calling");
    expect(calling.change).toMatchObject({ action: "reschedule", previousSpoken: before });
    await clinic.confirmAppointment(await elder(), id, `${addDays(localDate((await elder()).tz), 6)}T17:30`);
    const moved = (await repo.getAppointment(DEMO.elderId, id))!;
    expect(moved.status).toBe("confirmed");
    expect(moved.change).toBeUndefined();
    expect((await repo.listMessages(DEMO.elderId)).some((m) => m.text.includes(`instead of ${before}`))).toBe(true);
    expect((await alerts()).some((a) => a.title.startsWith("Appointment moved"))).toBe(true);
  });

  it("if the clinic can't move it, the original booking stays", async () => {
    const id = await booked();
    const before = (await repo.getAppointment(DEMO.elderId, id))!;
    await clinic.changeAppointment(await elder(), id, { action: "reschedule", preferred: "tomorrow", requestedBy: "elder" });
    await clinic.reportNoSlot(await elder(), id, "fully booked tomorrow");
    const after = (await repo.getAppointment(DEMO.elderId, id))!;
    expect(after).toMatchObject({ status: "confirmed", slotLocalIso: before.slotLocalIso });
    expect((await alerts()).some((a) => /Couldn't move/.test(a.title))).toBe(true);
  });

  it("cancelling: confirmed by the clinic, her ride is cancelled too, she's told", async () => {
    const e = await elder();
    await addVendor(e, { name: "Mahesh Auto", kind: "driver", phone: "+919800000077" }, "family:mem_ravi");
    const id = await booked();
    const ride = await clinic.bookRide(e, id, "Ravi");
    expect(ride.pickup).toBe("09:45");
    expect(ride.vendorName).toBe("Mahesh Auto");
    expect((await repo.getErrand(DEMO.elderId, ride.errandId))!.instructions).toMatch(/pick her up from home at 09:45/);
    await clinic.changeAppointment(await elder(), id, { action: "cancel", requestedBy: "family:mem_ravi" });
    await clinic.confirmCancellation(await elder(), id, "Cancelled with Anita");
    expect((await repo.getAppointment(DEMO.elderId, id))!.status).toBe("cancelled");
    expect((await repo.getErrand(DEMO.elderId, ride.errandId))!.status).toBe("cancelled");
    expect((await repo.listMessages(DEMO.elderId)).some((m) => /is cancelled, as you asked/.test(m.text))).toBe(true);
  });

  it("the day after: Saathi asks how it went; a medicine change asks the family for the prescription", async () => {
    const e = await elder();
    const id = await booked();
    await repo.putAppointment({ ...(await repo.getAppointment(e.elderId, id))!, slotLocalIso: `${addDays(localDate(e.tz), -1)}T10:30` });
    expect(await clinic.appointmentNote(e)).toMatch(/Ask warmly how it went.*after_visit/);
    parse(await agent("after_visit", { appointment_id: id, went: true, doctor_said: "BP is fine, walk daily", new_medicine: true, medicine_words: "a new tablet for sugar" }));
    const a = (await alerts()).find((x) => /changed Amma's medicine/.test(x.title))!;
    expect(a.body).toMatch(/BP is fine, walk daily/);
    expect(await clinic.appointmentNote(await elder())).not.toMatch(/after_visit/);
  });
});

describe("Watch safety", () => {
  const TZ = "Asia/Kolkata";
  it("spots barely moving by early afternoon and a sustained fast heartbeat", () => {
    const today = "2026-12-02";
    const days: WatchDay[] = [3, 4, 5, 6].map((i) => day(addDays(today, -i), { steps: 4000 }));
    const hr: Record<string, number> = {};
    for (let m = 765; m <= 779; m += 1) hr[String(m)] = 132;
    days.push(day(today, { steps: 40, hr }));
    const s = watchSignals(days, today, 780, 10);
    expect(s.map((x) => x.kind)).toEqual(["inactive", "hr_high"]);
    expect(watchSignals(days, today, 780, 400)).toEqual([]); // stale data: no judgement
  });

  it("alerts once, and the next call starts by asking how she feels", async () => {
    const e = await elder();
    const today = localDate(TZ);
    const now = new Date(`${today}T13:00:00+05:30`);
    for (let i = 2; i <= 6; i++) await repo.putWatchDay({ ...day(addDays(today, -i), { steps: 4500 }), updatedAt: new Date(now.getTime() - 10 * 60_000).toISOString() });
    await repo.putWatchDay({ ...day(today, { steps: 30 }), updatedAt: new Date(now.getTime() - 10 * 60_000).toISOString() });
    const fired = await checkWatchSafety(e, now);
    expect(fired.map((f) => f.kind)).toEqual(["inactive"]);
    expect(await checkWatchSafety(e, now)).toEqual([]); // once a day
    const a = (await alerts()).find((x) => (x.data as { watchSignal?: string }).watchSignal === "inactive")!;
    expect(a.title).toMatch(/barely moved today/);
    expect((await buildContext(e, "checkin", "c2")).health_check_note).toMatch(/hasn't moved around much today/);
  });
});
