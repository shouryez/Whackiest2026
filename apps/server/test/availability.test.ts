import type { Member } from "@kaiseho/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { runTool } from "../src/control/tiers";
import { availabilityNote, pickReachable, setAvailability, statusOf, untilFor } from "../src/packs/kaiseho/availability";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { handleUpdate } from "../src/packs/kaiseho/telegramBot";
import { AGENT_TOOLS } from "../src/packs/kaiseho/tools";
import { getRepo, setRepo } from "../src/repo";
import { MemoryRepo } from "../src/repo/memoryRepo";

/** "Is Ravi free?": normal calls respect the family's Telegram status, emergencies never do. */
const repo = () => getRepo();
const member = async (name: string) => (await repo().listMembers(DEMO.familyId)).find((m) => m.name === name)!;
const connect = (args: object) => runTool(AGENT_TOOLS.connect_family.spec as never, { elder_id: DEMO.elderId, call_id: "call_av", reason: "Amma misses Ravi and wants to talk", ...args }, { actor: "agent" });
const parse = (r: unknown) => JSON.parse((r as { content: { text: string }[] }).content[0].text);

beforeEach(async () => {
  setRepo(new MemoryRepo());
  await seedDemo({ resetEvents: true });
});

describe("availability basics", () => {
  it("statuses expire on their own; 'busy today' lasts until midnight her time", () => {
    const now = new Date("2026-12-02T06:30:00Z"); // 12:00 IST
    const m = { availability: { status: "busy", until: new Date(now.getTime() + 3600_000).toISOString(), setAt: now.toISOString() } } as Pick<Member, "availability">;
    expect(statusOf(m, now).status).toBe("busy");
    expect(statusOf(m, new Date(now.getTime() + 2 * 3600_000)).status).toBe("unknown");
    expect(untilFor("busytoday", "Asia/Kolkata", now).toISOString()).toBe("2026-12-02T18:29:00.000Z"); // 23:59 IST
  });

  it("a busy person is skipped and a free one is offered instead", async () => {
    const ravi = await setAvailability(await member("Ravi"), "busy1h", "Asia/Kolkata");
    await setAvailability(await member("Priya"), "free", "Asia/Kolkata");
    const pick = pickReachable(await repo().listMembers(DEMO.familyId), ravi);
    expect(pick.target).toBeUndefined();
    expect(pick.alternative?.name).toBe("Priya");
    expect(await availabilityNote((await repo().getElder(DEMO.elderId))!)).toMatch(/Ravi: busy until .*; Priya: free now/);
  });
});

describe("connecting her call", () => {
  it("Ravi busy, Priya free: Saathi offers Priya (needs a new yes), doesn't ring Ravi", async () => {
    await setAvailability(await member("Ravi"), "busy1h", "Asia/Kolkata");
    await setAvailability(await member("Priya"), "free", "Asia/Kolkata");
    const r = parse(await connect({ who: "primary", elder_consented: true }));
    expect(r.ok).toBe(false);
    expect(r.busy).toBe("Ravi");
    expect(r.alternative).toBe("Priya");
    expect(r.say).toMatch(/shall I connect you to Priya/);
  });

  it("everyone busy: a kind 'busy' answer, no ringing", async () => {
    await setAvailability(await member("Ravi"), "busytoday", "Asia/Kolkata");
    await setAvailability(await member("Priya"), "busy2h", "Asia/Kolkata");
    const r = parse(await connect({ who: "primary", elder_consented: true }));
    expect(r.ok).toBe(false);
    expect(r.alternative).toBeUndefined();
    expect(r.say).toMatch(/Ravi is busy right now/);
  });

  it("EMERGENCY: Ravi is connected directly, even when marked busy", async () => {
    await setAvailability(await member("Ravi"), "busytoday", "Asia/Kolkata");
    const r = parse(await connect({ who: "primary", elder_consented: false, emergency: true, reason: "She fell and can't get up" }));
    expect(r.ok).toBe(true);
    expect(r.to).toBe("Ravi");
  });

  it("nobody has set a status: works exactly as before", async () => {
    const r = parse(await connect({ who: "primary", elder_consented: true }));
    expect(r.ok).toBe(true);
    expect(r.to).toBe("Ravi");
  });
});

describe("from Telegram", () => {
  it("/busy today and the 'I'm free now' button set Ravi's status", async () => {
    const ravi = await member("Ravi");
    await repo().putMember({ ...ravi, telegramChatId: "777" });
    await handleUpdate({ message: { message_id: 1, chat: { id: 777 }, text: "/busy today" } });
    expect(statusOf(await member("Ravi")).status).toBe("busy");
    await handleUpdate({ callback_query: { id: "cb", data: `av:${DEMO.elderId}:free`, message: { message_id: 2, chat: { id: 777 } } } });
    expect(statusOf(await member("Ravi")).status).toBe("free");
  });
});
