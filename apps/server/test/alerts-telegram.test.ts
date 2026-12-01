import type { Call, Turn } from "@kaiseho/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { eventsSince, lastEventId } from "../src/engine/events";
import { createAlert } from "../src/packs/kaiseho/alerts";
import { catchMissedDanger, logSymptomCheck } from "../src/packs/kaiseho/careplus";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { getRepo, setRepo } from "../src/repo";
import { MemoryRepo } from "../src/repo/memoryRepo";

/**
 * "Amma said she fell down the stairs and nothing came on Telegram." Every alert must reach Telegram,
 * a fall is urgent, and a fall she only mentions in passing is still caught after the call.
 */
const elder = async () => (await getRepo().getElder(DEMO.elderId))!;
/** Who each alert was sent to on Telegram (the fan-out emits one event per recipient). */
const sentTo = (since: number, alertId: string) =>
  eventsSince(since).filter((e) => e.type === "alert.notified" && (e.payload as { alertId?: string }).alertId === alertId).map((e) => (e.payload as { to: string }).to);
const settle = () => new Promise((r) => setTimeout(r, 30));

beforeEach(async () => {
  setRepo(new MemoryRepo());
  await seedDemo({ resetEvents: true });
});

describe("every alert reaches Telegram", () => {
  it("low-severity alerts (a refill warning, a watch-level change) still go to the primary child", async () => {
    for (const [severity, type] of [["watch", "refill"], ["info", "health_change"], ["watch", "mind"]] as const) {
      const since = lastEventId();
      const a = await createAlert({ elder: await elder(), severity, type, title: "t", body: "b" });
      await settle();
      expect(sentTo(since, a.alertId)).toContain("Ravi");
    }
  });

  it("urgent alerts go to every child, not only the primary", async () => {
    const since = lastEventId();
    const a = await createAlert({ elder: await elder(), severity: "urgent", type: "health_change", title: "t", body: "b" });
    await settle();
    expect(sentTo(since, a.alertId)).toEqual(expect.arrayContaining(["Ravi", "Priya"]));
  });
});

describe("a fall is urgent", () => {
  it("Sehat Didi's check: 'I fell down the stairs' raises an urgent 'had a fall' alert", async () => {
    const since = lastEventId();
    const { check } = await logSymptomCheck(await elder(), { symptom: "I fell down the stairs this morning, my knee hurts" });
    expect(check.redFlags).toContain("a fall");
    const alert = (await getRepo().listAlerts(DEMO.familyId)).find((a) => a.title.includes("had a fall"))!;
    expect(alert.severity).toBe("urgent");
    await settle();
    expect(sentTo(since, alert.alertId)).toContain("Ravi");
  });

  it("'I fell asleep' or 'rainfall' are not falls", async () => {
    const { check } = await logSymptomCheck(await elder(), { symptom: "I fell asleep early, the rainfall was heavy" });
    expect(check.redFlags).not.toContain("a fall");
  });
});

describe("post-call safety net", () => {
  const call = (id: string): Call => ({ elderId: DEMO.elderId, callId: id, reason: "daily", status: "completed", attempt: 1, startedAt: new Date(Date.now() - 60_000).toISOString() } as Call);
  const turns = (id: string, ...said: string[]): Turn[] => said.map((text, idx) => ({ callId: id, elderId: DEMO.elderId, idx, role: "elder", text, purgeAt: "2099-01-01T00:00:00Z" }));

  it("she mentioned the fall in passing and no check ran: the family still gets an urgent Telegram alert", async () => {
    const since = lastEventId();
    const caught = await catchMissedDanger(await elder(), call("c1"), turns("c1", "All fine beta. I slipped on the temple stairs yesterday, nothing much."));
    expect(caught).toEqual(["a fall"]);
    const alert = (await getRepo().listAlerts(DEMO.familyId)).find((a) => a.data?.source === "post_call_safety_net")!;
    expect(alert.severity).toBe("urgent");
    expect(alert.title).toMatch(/mentioned a fall/);
    await settle();
    expect(sentTo(since, alert.alertId)).toContain("Ravi");
  });

  it("doesn't alert twice when the call already raised a health alert", async () => {
    await logSymptomCheck(await elder(), { symptom: "I fell in the bathroom", callId: "c2" });
    const before = (await getRepo().listAlerts(DEMO.familyId)).length;
    expect(await catchMissedDanger(await elder(), call("c2"), turns("c2", "I fell in the bathroom"))).toEqual([]);
    expect((await getRepo().listAlerts(DEMO.familyId)).length).toBe(before);
  });

  it("an ordinary call raises nothing", async () => {
    expect(await catchMissedDanger(await elder(), call("c3"), turns("c3", "I made bisi bele bath and fell asleep after lunch."))).toEqual([]);
  });
});
