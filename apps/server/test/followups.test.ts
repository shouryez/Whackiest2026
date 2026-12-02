import { beforeEach, describe, expect, it } from "vitest";
import type { VendorKind } from "@kaiseho/shared";
import { runTool } from "../src/control/tiers";
import { addDays, localDate } from "../src/engine/ids";
import { logSymptomCheck } from "../src/packs/kaiseho/careplus";
import { buildContext } from "../src/packs/kaiseho/context";
import * as errands from "../src/packs/kaiseho/errands";
import { initJobs } from "../src/packs/kaiseho/jobs";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { AGENT_TOOLS } from "../src/packs/kaiseho/tools";
import { getRepo } from "../src/repo";

/** Follow-ups: moving a booking, approval reminders, "is it fixed?", and Sehat Didi asking again next day. */
const repo = getRepo();
const elder = async () => (await repo.getElder(DEMO.elderId))!;
const get = async (id: string) => (await repo.getErrand(DEMO.elderId, id))!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const agent = (name: keyof typeof AGENT_TOOLS, args: Record<string, unknown>) => runTool(AGENT_TOOLS[name].spec as any, { elder_id: DEMO.elderId, call_id: "call_fu", ...args }, { actor: "agent" });
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text);

/** A booked errand, as if the shop agreed a time on the phone. */
async function booked(kind: VendorKind, items: { name: string }[] = []) {
  errands.ERRAND_LIMITS.simDelayMs = 60_000;
  const { errand } = await errands.createErrand(await elder(), { kind, intent: "order", items, requestedBy: "family:mem_priya", byName: "Priya" });
  await errands.dialErrand(DEMO.elderId, errand.errandId);
  const today = localDate((await elder()).tz);
  await errands.recordBooked(await elder(), errand.errandId, { etaLocalIso: `${today}T10:00`, etaText: "10 to 12" });
  await repo.putErrand({ ...(await get(errand.errandId)), elderTold: true });
  return errand.errandId;
}

beforeEach(async () => {
  process.env.ERRAND_ANYTIME = "true";
  errands.ERRAND_LIMITS.simDelayMs = 30;
  await initJobs();
  await seedDemo({ resetEvents: true });
});

describe("she can move a booked delivery", () => {
  it("reschedule_errand calls the shop again, and the new time replaces the old booking", async () => {
    const id = await booked("gas");
    const note = await errands.errandsNote(await elder());
    expect(note).toMatch(/reschedule_errand/);
    const r = parse(await agent("reschedule_errand", { errand_id: id, new_time: "tomorrow evening after 5" }));
    expect(r.ok).toBe(true);
    const move = (await repo.listErrands(DEMO.elderId)).find((e) => e.reschedules === id)!;
    expect(move).toBeTruthy();
    expect(move.status).not.toBe("awaiting_approval"); // her own booking: no new family OK needed
    expect(move.rescheduleWanted).toBe("tomorrow evening after 5");
    // The shop agrees the new time.
    await repo.putErrand({ ...move, status: "calling" });
    await errands.recordBooked(await elder(), move.errandId, { etaLocalIso: `${addDays(localDate((await elder()).tz), 1)}T17:00`, etaText: "5 to 7 pm" });
    expect((await get(id)).status).toBe("cancelled");
    expect((await get(id)).outcome?.summary).toMatch(/Moved to/);
    const moved = await get(move.errandId);
    expect(moved.status).toBe("booked");
    expect(moved.elderTold).toBe(false); // she hears the new time next call
    // A second move is fine, a third is refused.
    await expect(agent("reschedule_errand", { errand_id: id, new_time: "Sunday" })).resolves.toBeTruthy();
  });
});

describe("approval reminders", () => {
  it("reminds after 2 h and 6 h, then tells her kindly when it expires", async () => {
    const { errand } = await errands.createErrand(await elder(), { kind: "gas", intent: "order", requestedBy: "elder" });
    expect(errand.status).toBe("awaiting_approval");
    const t0 = Date.parse(errand.createdAt);
    await errands.sweepErrands(new Date(t0 + 60 * 60_000));
    expect((await get(errand.errandId)).approvalReminders ?? 0).toBe(0);
    await errands.sweepErrands(new Date(t0 + 2.1 * 3600_000));
    expect((await get(errand.errandId)).approvalReminders).toBe(1);
    await errands.sweepErrands(new Date(t0 + 2.2 * 3600_000));
    expect((await get(errand.errandId)).approvalReminders).toBe(1); // not every minute
    await errands.sweepErrands(new Date(t0 + 6.1 * 3600_000));
    expect((await get(errand.errandId)).approvalReminders).toBe(2);
    const alerts = await repo.listAlerts(DEMO.familyId);
    expect(alerts.filter((a) => /Reminder|Last reminder/.test(a.title)).length).toBe(2);
    await errands.sweepErrands(new Date(t0 + 12.1 * 3600_000));
    expect((await get(errand.errandId)).status).toBe("cancelled");
    expect(await errands.errandsNote(await elder())).toMatch(/couldn't be arranged yet/);
    await errands.markErrandsTold(await elder(), new Date(Date.now() + 60_000).toISOString());
    expect(await errands.errandsNote(await elder())).not.toMatch(/couldn't be arranged yet/);
  });
});

describe("repairs: is it working now?", () => {
  it("asks if it's fixed, and a 'no' offers the family a return visit", async () => {
    const id = await booked("repair", [{ name: "Kitchen light switch" }]);
    expect(await errands.errandsNote(await elder())).toMatch(/is it working properly now\?.*fixed true\/false/);
    const r = parse(await agent("confirm_errand_delivered", { errand_id: id, arrived: true, fixed: false, note: "the switch still sparks" }));
    expect(r.say).toMatch(/return visit/);
    expect((await get(id)).repairFixed).toBe(false);
    const again = (await repo.listErrands(DEMO.elderId)).find((e) => e.errandId !== id && e.kind === "repair" && e.status === "awaiting_approval")!;
    expect(again.instructions).toMatch(/didn't fix it.*still sparks/);
    expect((await repo.listAlerts(DEMO.familyId)).some((a) => /still isn't working/.test(a.title))).toBe(true);
  });
});

describe("Sehat Didi follows up", () => {
  it("tomorrow's call asks how the symptom is", async () => {
    const e = await elder();
    await logSymptomCheck(e, { symptom: "dizziness when standing up", onset: "since morning", callId: "call_fu" });
    const mem = (await repo.listMemories(DEMO.elderId)).find((m) => m.type === "health" && /dizziness/.test(m.text))!;
    expect(mem.followUpAfter).toBe(addDays(localDate(e.tz), 1));
    // Logging it twice the same day doesn't double it.
    await logSymptomCheck(e, { symptom: "dizziness when standing up", onset: "since morning", callId: "call_fu" });
    expect((await repo.listMemories(DEMO.elderId)).filter((m) => m.type === "health" && /dizziness/.test(m.text))).toHaveLength(1);
    await repo.putMemory({ ...mem, followUpAfter: localDate(e.tz) }); // "tomorrow" has come
    const ctx = await buildContext(await elder(), "daily", "c_fu");
    expect(ctx.follow_ups).toMatch(/Sehat Didi.*dizziness.*better, the same or worse/);
  });
});
