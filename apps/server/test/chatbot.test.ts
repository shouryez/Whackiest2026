import { beforeEach, describe, expect, it } from "vitest";
import { askAboutElder, buildChatContext, chatSystemPrompt } from "../src/packs/kaiseho/chatbot";
import { chatApi } from "../src/routes/chat";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { getRepo, setRepo } from "../src/repo";
import { MemoryRepo } from "../src/repo/memoryRepo";

/** The family chatbot: answers about her from real data, and only what she agreed to share. */
const elder = async () => (await getRepo().getElder(DEMO.elderId))!;

beforeEach(async () => {
  setRepo(new MemoryRepo());
  await seedDemo({ resetEvents: true });
});

describe("Ask about Amma: the briefing", () => {
  it("covers her calls, check-ins, medicines, readings and family", async () => {
    const ctx = await buildChatContext(await elder());
    for (const section of ["## Profile", "## Family", "## Recent calls", "## Daily check-ins", "## Medicines", "## Medicine log", "## Readings", "## Smartwatch"]) expect(ctx).toContain(section);
    expect(ctx).toMatch(/Metformin/);
    expect(ctx).toMatch(/mood (very low|low|okay|good|very good) \(\d\/5\)/);
    expect(ctx).toMatch(/Ravi/);
  });

  it("respects her consent: unshared areas and private memories never reach the AI", async () => {
    const repo = getRepo();
    await repo.putMemory({ elderId: DEMO.elderId, memoryId: "mem_secret", type: "event", text: "SECRET-SAVINGS-DETAIL", importance: 5, private: true, source: "tool", lastMentionedAt: new Date().toISOString(), createdAt: new Date().toISOString() });
    const e = await elder();
    expect(await buildChatContext(e)).not.toMatch(/SECRET-SAVINGS-DETAIL/);
    e.privacy = { shareMedicines: false, shareWellbeing: false, shareMemories: false };
    const ctx = await buildChatContext(e);
    expect(ctx).not.toMatch(/Metformin/);
    expect(ctx).toMatch(/chose not to share medicine/);
    expect(ctx).toMatch(/chose not to share mood/);
  });

  it("the instructions forbid diagnosis and guessing, and use her name", async () => {
    const p = chatSystemPrompt(await elder(), "Ravi", "data");
    expect(p).toMatch(/Never diagnose/);
    expect(p).toMatch(/Never guess or invent/);
    expect(p).toMatch(/Amma/);
  });
});

describe("Ask about Amma: answering", () => {
  it("without an AI it still answers with real numbers", async () => {
    const r = await askAboutElder(await elder(), "Ravi", [{ role: "user", content: "How was Amma this week?" }]);
    expect(r.source).toBe("rules");
    expect(r.reply).toMatch(/Medicines this week: \d+ of \d+ doses taken/);
  });

  it("the endpoint validates input and rate-limits per parent", async () => {
    const ask = (body: unknown) => chatApi.request(`/elders/${DEMO.elderId}/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await ask({ messages: [] })).status).toBe(400);
    expect((await ask({ messages: [{ role: "assistant", content: "hi" }] })).status).toBe(400);
    const ok = await ask({ messages: [{ role: "user", content: "Is she taking her medicines?" }] });
    expect(ok.status).toBe(200);
    expect((await ok.json()).reply).toBeTruthy();
    let last = 200;
    for (let i = 0; i < 25 && last !== 429; i++) last = (await ask({ messages: [{ role: "user", content: `q${i}` }] })).status;
    expect(last).toBe(429);
  });
});
