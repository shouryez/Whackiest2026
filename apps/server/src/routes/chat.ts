import { Hono } from "hono";
import { z } from "zod";
import { askAboutElder } from "../packs/kaiseho/chatbot";
import { getRepo } from "../repo";

/**
 * POST /api/elders/:id/chat  { messages: [{ role: "user" | "assistant", content }] } → { reply, source }
 * The family's "Ask about her" chat (family token, via /api/*). Rate-limited per parent so it can't run up AI costs.
 */
const Body = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(1500) })).min(1).max(30),
});
const recent = new Map<string, number[]>();
const LIMIT_PER_MIN = 20;

export const chatApi = new Hono();

/** GET /api/elders/:id/people: her circle for the "Her people" page (respects her share-memories choice). */
chatApi.get("/elders/:id/people", async (c) => {
  const elder = await getRepo().getElder(c.req.param("id"));
  if (!elder) return c.json({ error: "not found" }, 404);
  return c.json(await (await import("../packs/kaiseho/people")).peopleView(elder));
});
chatApi.post("/elders/:id/chat", async (c) => {
  const elder = await getRepo().getElder(c.req.param("id"));
  if (!elder) return c.json({ error: "not found" }, 404);
  const parsed = Body.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "bad request" }, 400);
  if (parsed.data.messages.at(-1)!.role !== "user") return c.json({ error: "the last message must be the question" }, 400);

  const now = Date.now();
  const hits = (recent.get(elder.elderId) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= LIMIT_PER_MIN) return c.json({ error: "Too many questions in a minute. Please wait a moment." }, 429);
  recent.set(elder.elderId, [...hits, now]);

  // Hackathon auth: the family token is Ravi (primary). Real per-member sessions would name the asker here.
  const asker = (await getRepo().listMembers(elder.familyId)).find((m) => m.role === "primary")?.name ?? "The family";
  return c.json(await askAboutElder(elder, asker, parsed.data.messages));
});
