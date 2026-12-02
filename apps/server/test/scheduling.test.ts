import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cancelAll, pending } from "../src/engine/scheduler";
import { dueNow } from "../src/packs/kaiseho/calls";
import { createReminder, restoreReminders } from "../src/packs/kaiseho/reminders";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { getRepo, setRepo } from "../src/repo";
import { MemoryRepo } from "../src/repo/memoryRepo";

/** "It doesn't call at the scheduled time": scheduled calls must survive a server restart. */
const elder = async () => (await getRepo().getElder(DEMO.elderId))!;

beforeEach(async () => {
  setRepo(new MemoryRepo());
  await seedDemo({ resetEvents: true });
  cancelAll();
});
afterEach(() => cancelAll());

describe("daily call time", () => {
  it("fires at the chosen minute and catches up for 20 minutes after it, never before", () => {
    expect(dueNow("09:00", "09:00")).toBe(true);
    expect(dueNow("09:12", "09:00")).toBe(true); // the server was restarting at 09:00
    expect(dueNow("09:20", "09:00")).toBe(true);
    expect(dueNow("09:21", "09:00")).toBe(false);
    expect(dueNow("08:59", "09:00")).toBe(false);
  });
});

describe("reminder and callback calls survive a restart", () => {
  it("a reminder set by voice is re-armed after the server restarts", async () => {
    const r = await createReminder(await elder(), { kind: "reminder", text: "take the BP tablet", when: new Date(Date.now() + 3 * 3600_000), createdBy: "elder" });
    expect(pending()).toContain(r.reminderId);
    cancelAll(); // the restart: every in-memory timer is gone
    expect(pending()).not.toContain(r.reminderId);
    const out = await restoreReminders();
    expect(out.rearmed).toBe(1);
    expect(pending()).toContain(r.reminderId);
  });

  it("one that came due while the server was down is placed now (within 30 min), or the family is told", async () => {
    const repo = getRepo();
    const base = { elderId: DEMO.elderId, kind: "reminder" as const, status: "scheduled" as const, createdAt: new Date().toISOString(), createdBy: "family:mem_ravi" };
    await repo.putReminder({ ...base, reminderId: "rem_late", text: "eye drops", whenUtc: new Date(Date.now() - 10 * 60_000).toISOString() });
    await repo.putReminder({ ...base, reminderId: "rem_old", text: "walk", whenUtc: new Date(Date.now() - 3 * 3600_000).toISOString() });
    const out = await restoreReminders();
    expect(out).toEqual({ rearmed: 0, late: 1, missed: 1 });
    expect(pending()).toContain("rem_late");
    const old = (await repo.listReminders(DEMO.elderId)).find((x) => x.reminderId === "rem_old")!;
    expect(old.status).toBe("missed");
    expect((await repo.listAlerts(DEMO.familyId)).some((a) => /Missed reminder call/.test(a.title))).toBe(true);
  });
});
