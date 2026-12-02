import { z } from "zod";
import { env } from "../env";
import { verifyElevenLabs } from "./webhooks/verify";

/**
 * Ek Call post-call webhook (plan.md Section 8.6), pack-agnostic part:
 * verify HMAC → parse → hand off to the pack asynchronously (return 200 fast).
 * We never request audio: only the transcription and call-initiation-failure events.
 */
const TranscriptTurn = z.object({ role: z.string(), message: z.string().nullable().optional(), time_in_call_secs: z.number().optional() }).passthrough();

export const PostCallPayload = z.object({
  type: z.string(),
  event_timestamp: z.number().optional(),
  data: z.object({
    agent_id: z.string().optional(),
    conversation_id: z.string(),
    status: z.string().optional(),
    transcript: z.array(TranscriptTurn).optional().default([]),
    metadata: z.object({ call_duration_secs: z.number().optional() }).passthrough().optional(),
    analysis: z.object({
      transcript_summary: z.string().optional(),
      data_collection_results: z.record(z.string(), z.object({ value: z.unknown() }).passthrough()).optional(),
      evaluation_criteria_results: z.record(z.string(), z.object({ result: z.string() }).passthrough()).optional(),
    }).passthrough().optional(),
    conversation_initiation_client_data: z.object({ dynamic_variables: z.record(z.string(), z.unknown()).optional() }).passthrough().optional(),
    failure_reason: z.string().optional(),
  }).passthrough(),
});
export type PostCallPayload = z.infer<typeof PostCallPayload>;

export interface PostCallHooks {
  onTranscript(p: PostCallPayload): Promise<void>;
  onInitiationFailure(p: PostCallPayload): Promise<void>;
}

export async function handleElevenLabsWebhook(raw: string, signature: string | undefined, hooks: PostCallHooks): Promise<{ status: number; body: Record<string, unknown> }> {
  if (env.ELEVENLABS_WEBHOOK_SECRET) {
    const v = verifyElevenLabs(env.ELEVENLABS_WEBHOOK_SECRET, raw, signature);
    if (!v.ok) return { status: 401, body: { error: v.reason } };
  } else if (!env.DEMO_MODE) {
    return { status: 401, body: { error: "webhook secret not configured" } };
  }
  let parsed: PostCallPayload;
  try {
    parsed = PostCallPayload.parse(JSON.parse(raw));
  } catch {
    return { status: 400, body: { error: "bad payload" } };
  }
  const job =
    parsed.type === "post_call_transcription" || parsed.type === "transcript" ? hooks.onTranscript(parsed)
    : parsed.type === "call_initiation_failure" ? hooks.onInitiationFailure(parsed)
    : Promise.resolve(); // post_call_audio etc. are ignored on purpose (no audio stored)
  // Once our copy is saved (redacted, purged after TRANSCRIPT_RETENTION_HOURS), the provider's copy goes.
  job.then(() => forgetAtProvider(parsed.data.conversation_id)).catch((err) => console.error("[postcall]", err));
  return { status: 200, body: { ok: true } };
}

/** Delete the conversation (transcript, audio, analysis) from ElevenLabs. Best effort; their 1-day retention is the safety net. */
export async function forgetAtProvider(conversationId: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!env.ELEVENLABS_FORGET_CONVERSATIONS || !env.ELEVENLABS_API_KEY || !/^[\w-]{8,}$/.test(conversationId) || /^(sim|demo)_/.test(conversationId)) return false;
  try {
    const r = await fetcher(`https://api.elevenlabs.io/v1/convai/conversations/${conversationId}`, { method: "DELETE", headers: { "xi-api-key": env.ELEVENLABS_API_KEY } });
    if (r.ok || r.status === 404) { console.log(`[privacy] deleted conversation ${conversationId.slice(0, 12)}… at ElevenLabs`); return true; }
    console.warn(`[privacy] ElevenLabs delete failed (${r.status}); their 1-day retention will remove it`);
  } catch (err) {
    console.warn("[privacy] ElevenLabs delete failed:", (err as Error).message);
  }
  return false;
}
