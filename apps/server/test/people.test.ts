import type { Turn } from "@kaiseho/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { localDate } from "../src/engine/ids";
import { buildChatContext } from "../src/packs/kaiseho/chatbot";
import { circleOf, matchPerson, peopleView, updatePeopleFromCall } from "../src/packs/kaiseho/people";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { chatApi } from "../src/routes/chat";
import { getRepo, setRepo } from "../src/repo";
import { MemoryRepo } from "../src/repo/memoryRepo";

/** "Her people": who she talks about, and the loneliness signal. */
const elder = async () => (await getRepo().getElder(DEMO.elderId))!;
const said = (...lines: string[]): Turn[] => lines.map((text, idx) => ({ callId: "call_p", elderId: DEMO.elderId, idx, role: "elder", text, purgeAt: "2099-01-01T00:00:00Z" }));

beforeEach(async () => {
  setRepo(new MemoryRepo());
  await seedDemo({ resetEvents: true });
});

describe("her circle", () => {
  it("the demo shows a busy October and a quieter November: 'shrinking'", async () => {
    const e = await elder();
    const c = circleOf(await getRepo().listPeople(e.elderId), localDate(e.tz));
    expect(c).toMatchObject({ last30: 5, prev30: 9, change: -44, status: "shrinking" });
    expect(c.monthly).toHaveLength(4);
  });

  it("gives Ravi something real to ask about", async () => {
    const v = await peopleView(await elder());
    const kamala = v.people.find((p) => p.name === "Kamala aunty")!;
    expect(kamala.feeling).toBe("worried");
    expect(kamala.ask).toMatch(/Cataract surgery/i);
    const saroja = v.people.find((p) => p.name === "Saroja")!;
    expect(saroja.ask).toMatch(/hasn't mentioned Saroja in \d+ weeks/);
  });

  it("'Kamala' in a call is the same person as 'Kamala aunty'", async () => {
    expect(matchPerson(await getRepo().listPeople(DEMO.elderId), "Kamala")?.name).toBe("Kamala aunty");
  });
});

describe("after a call", () => {
  it("people she mentions are added to her circle (even without an AI), agents are not", async () => {
    const e = await elder();
    const touched = await updatePeopleFromCall(e, { callId: "call_p", startedAt: new Date().toISOString() }, said("Saroja came to the temple today, we sang bhajans.", "Saathi, you are sweet."));
    expect(touched).toEqual(["Saroja"]);
    const saroja = (await getRepo().listPeople(e.elderId)).find((p) => p.name === "Saroja")!;
    expect(saroja.lastMentioned).toBe(localDate(e.tz));
    expect((await getRepo().listPeople(e.elderId)).some((p) => /saathi/i.test(p.name))).toBe(false);
  });

  it("a shrinking circle sends one gentle alert, not one per call", async () => {
    const e = await elder();
    await updatePeopleFromCall(e, { callId: "c1", startedAt: new Date().toISOString() }, said("Ravi called me."));
    await updatePeopleFromCall(e, { callId: "c2", startedAt: new Date().toISOString() }, said("Priya called too."));
    const social = (await getRepo().listAlerts(DEMO.familyId)).filter((a) => a.type === "social");
    expect(social).toHaveLength(1);
    expect(social[0].title).toMatch(/circle got smaller/);
  });
});

describe("privacy and the rest of the app", () => {
  it("hidden when she chose not to share memories", async () => {
    const e = await elder();
    e.privacy = { ...e.privacy, shareMemories: false };
    expect(await peopleView(e)).toMatchObject({ shared: false, people: [] });
  });

  it("the chatbot knows her circle, and the API serves it", async () => {
    expect(await buildChatContext(await elder())).toMatch(/People in her life[\s\S]*Kamala aunty/);
    const r = await chatApi.request(`/elders/${DEMO.elderId}/people`);
    expect(r.status).toBe(200);
    expect((await r.json()).people.length).toBe(9);
  });
});
