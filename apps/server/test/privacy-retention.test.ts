import { beforeEach, describe, expect, it } from "vitest";
import { env } from "../src/env";
import { forgetAtProvider } from "../src/engine/postcall";
import * as errands from "../src/packs/kaiseho/errands";
import { initJobs } from "../src/packs/kaiseho/jobs";
import { purgeTranscripts } from "../src/packs/kaiseho/postcall";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { getRepo } from "../src/repo";

/** Transcripts don't outlive 24 h anywhere: not with the voice provider, not in Telegram. */
const repo = getRepo();

beforeEach(async () => {
  await initJobs();
  await seedDemo({ resetEvents: true });
});

describe("the voice provider's copy", () => {
  it("is deleted once the call is processed", async () => {
    const saved = env.ELEVENLABS_API_KEY;
    (env as { ELEVENLABS_API_KEY?: string }).ELEVENLABS_API_KEY = "test-key";
    try {
      const calls: { url: string; method?: string }[] = [];
      const fake = (async (url: string, init?: RequestInit) => { calls.push({ url, method: init?.method }); return new Response(null, { status: 204 }); }) as unknown as typeof fetch;
      expect(await forgetAtProvider("conv_abc123def456", fake)).toBe(true);
      expect(calls).toEqual([{ url: "https://api.elevenlabs.io/v1/convai/conversations/conv_abc123def456", method: "DELETE" }]);
      // Simulated calls and odd ids are never sent.
      expect(await forgetAtProvider("sim_12345678", fake)).toBe(false);
      expect(await forgetAtProvider("../../agents", fake)).toBe(false);
      expect(calls).toHaveLength(1);
    } finally {
      (env as { ELEVENLABS_API_KEY?: string }).ELEVENLABS_API_KEY = saved;
    }
  });
});

describe("Telegram copies of a shop-call transcript", () => {
  it("are removed after the retention window", async () => {
    const elder = (await repo.getElder(DEMO.elderId))!;
    const { errand } = await errands.createErrand(elder, { kind: "gas", intent: "order", requestedBy: "family:mem_priya", byName: "Priya" });
    const old = new Date(Date.now() - (env.TRANSCRIPT_RETENTION_HOURS + 1) * 3600_000).toISOString();
    const fresh = new Date().toISOString();
    await repo.putErrand({ ...(await repo.getErrand(DEMO.elderId, errand.errandId))!, transcriptMessages: [{ chatId: "1", messageId: 10, sentAt: old }, { chatId: "1", messageId: 11, sentAt: fresh }] });
    await purgeTranscripts();
    expect((await repo.getErrand(DEMO.elderId, errand.errandId))!.transcriptMessages).toEqual([{ chatId: "1", messageId: 11, sentAt: fresh }]);
  });
});
