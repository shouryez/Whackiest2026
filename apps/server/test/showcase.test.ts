import { beforeEach, describe, expect, it } from "vitest";
import { localDate } from "../src/engine/ids";
import { demoRunning, playCascade } from "../src/packs/kaiseho/demoDay";
import { initJobs } from "../src/packs/kaiseho/jobs";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { resetTraceRecorder, startTraceRecorder, tracesFlushed } from "../src/packs/kaiseho/traces";
import { getRepo } from "../src/repo";
import { xrayApi } from "../src/routes/xray";

/** Showcase features: the Call X-ray (context, traces, replay) and the stage demos. */
const repo = getRepo();
const elder = async () => (await repo.getElder(DEMO.elderId))!;
const until = async (fn: () => Promise<boolean> | boolean, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 60)); }
  return false;
};

beforeEach(async () => {
  process.env.ERRAND_ANYTIME = "true";
  await initJobs();
  await seedDemo({ resetEvents: true });
  resetTraceRecorder();
  startTraceRecorder();
});

describe("Call X-ray", () => {
  it("shows what the agent knows before hello, as readable cards (no ids or phone numbers)", async () => {
    const r = await xrayApi.request(`/elders/${DEMO.elderId}/context-xray`);
    const j = await r.json() as { greeting: string; sections: { title: string; items: { key: string; value: string }[] }[] };
    expect(j.greeting).toMatch(/Amma/);
    const keys = j.sections.flatMap((s) => s.items.map((i) => i.key));
    expect(keys).toContain("meds_today");
    expect(keys).toContain("people_note");
    expect(keys).not.toContain("elder_phone");
    expect(keys).not.toContain("elder_id");
    expect(JSON.stringify(j)).not.toMatch(/\+91\d{8,}/);
  });

  it("'One sentence, four calls' sets off a shop call, a clinic call and a family message, recorded for replay", async () => {
    await playCascade(await elder(), { pauseMs: 40 });
    expect(await until(() => demoRunning() === null)).toBe(true);
    // Shop: approved by the (demo) family tap, then the simulated shop books it.
    expect(await until(async () => (await repo.listErrands(DEMO.elderId)).some((e) => e.kind === "gas" && ["calling", "booked"].includes(e.status)))).toBe(true);
    // Clinic: tomorrow's booking is being moved (simulated clinic).
    const appts = await repo.listAppointments(DEMO.elderId);
    expect(appts.some((a) => a.change?.action === "reschedule" || (a.status === "confirmed" && a.notes?.includes("Moved")))).toBe(true);
    // Family: her message went out.
    expect((await repo.listMessages(DEMO.elderId)).some((m) => m.direction === "from_elder" && /Sunday/.test(m.text))).toBe(true);
    // Recorded: the call trace has the hand-offs and the tool calls in order.
    await tracesFlushed();
    const traces = await repo.listTraces(DEMO.elderId);
    const t = traces.find((x) => x.kind === "call")!;
    const tools = t.steps.filter((s) => s.type === "tool.called" && s.tool !== "speech").map((s) => s.tool);
    expect(tools).toEqual(expect.arrayContaining(["request_errand", "change_appointment", "message_family"]));
    expect(t.steps.some((s) => s.tier === "T2")).toBe(true);
    const r = await xrayApi.request(`/elders/${DEMO.elderId}/traces/${t.traceId}`);
    expect((await r.json() as { steps: unknown[] }).steps.length).toBe(t.steps.length);
  }, 30000);

  it("an urgent alert opens an emergency timeline", async () => {
    const { createAlert } = await import("../src/packs/kaiseho/alerts");
    const a = await createAlert({ elder: await elder(), severity: "urgent", type: "health_change", title: "Amma had a fall", body: "test" });
    const { ackAlert } = await import("../src/packs/kaiseho/alerts");
    await ackAlert(a.alertId, "Ravi");
    await tracesFlushed();
    const t = (await repo.listTraces(DEMO.elderId)).find((x) => x.kind === "emergency")!;
    expect(t.traceId).toBe(a.alertId);
    expect(t.steps.map((s) => s.type)).toEqual(expect.arrayContaining(["alert.created", "alert.acked"]));
    expect(localDate("Asia/Kolkata")).toBeTruthy();
  });
});
