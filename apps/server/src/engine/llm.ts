import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { z } from "zod";
import { env } from "../env";

/**
 * One interface for every LLM job (plan.md Section 14): strict-JSON in, zod-validated out.
 * Providers: "anthropic" (Messages API) now; "bedrock" in Phase 4. With LLM_PROVIDER=none,
 * callers fall back to deterministic rules, so the demo never depends on an API key.
 * On a parse failure we retry once, then return null (callers degrade gracefully).
 */
/** Circuit breaker: when the provider says the quota is used up, skip AI for a while so rules answer instantly. */
let coolUntil = 0;
export function llmCoolingDown(): boolean { return Date.now() < coolUntil; }
function tripBreaker(err: Error): void {
  if (/LLM 429/.test(err.message) && /quota|RESOURCE_EXHAUSTED|rate/i.test(err.message)) {
    coolUntil = Date.now() + 10 * 60_000;
    console.warn("[llm] quota exhausted: using rules for the next 10 minutes");
  }
}

/** OpenRouter is configured as a fallback (see callOpenRouter). */
export const openRouterEnabled = (): boolean => Boolean(env.OPENROUTER_API_KEY);

export function llmEnabled(): boolean {
  if (llmCoolingDown()) return openRouterEnabled();
  if (openRouterEnabled()) return true;
  if (env.LLM_PROVIDER === "anthropic") return Boolean(env.ANTHROPIC_API_KEY);
  if (env.LLM_PROVIDER === "bedrock") return Boolean(env.BEDROCK_MODEL_ID);
  if (env.LLM_PROVIDER === "gemini") return Boolean(env.GEMINI_API_KEY);
  return false;
}

let bedrock: BedrockRuntimeClient | undefined;
/** AWS Bedrock (Converse API): the model runs inside AWS, so call data stays in our cloud account. */
async function callBedrock(system: string, user: string, timeoutMs: number): Promise<string> {
  bedrock ??= new BedrockRuntimeClient({ region: env.AWS_REGION });
  const r = await bedrock.send(
    new ConverseCommand({
      modelId: env.BEDROCK_MODEL_ID!,
      system: [{ text: system }],
      messages: [{ role: "user", content: [{ text: user }] }],
      inferenceConfig: { maxTokens: 1500, temperature: 0.2 },
    }),
    { abortSignal: AbortSignal.timeout(timeoutMs) },
  );
  return (r.output?.message?.content ?? []).map((c) => ("text" in c ? c.text : "")).join("");
}

/** Google Gemini (generateContent). JSON mode keeps replies machine-readable. */
/**
 * Busy, rate-limited or missing models (503/429/500/404) fall through to the next one.
 * Free-tier quotas are counted per model ("GenerateRequestsPerDayPerProjectPerModel"), so when one model's
 * daily quota is spent, the next model usually still works. A spent model is skipped until Google's retryDelay.
 */
const GEMINI_FALLBACKS = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-flash-preview"];
const spentUntil = new Map<string, number>();
/** Models whose quota is used up right now (for the health check and logs). */
export function geminiSpentModels(): string[] { return [...spentUntil].filter(([, t]) => t > Date.now()).map(([m]) => m); }
async function callGemini(system: string, user: string, timeoutMs: number, image?: ImageInput, model?: string): Promise<string> {
  const models = [...new Set([model ?? env.LLM_MODEL ?? GEMINI_FALLBACKS[0], ...GEMINI_FALLBACKS])].filter((m) => (spentUntil.get(m) ?? 0) <= Date.now());
  const deadline = Date.now() + timeoutMs;
  let lastErr: Error = new Error("LLM 429: quota used up on every Gemini model");
  let quotaOnly = true;
  for (const m of models) {
    const left = deadline - Date.now();
    if (left < 300) break;
    try {
      return await callGeminiModel(m, system, user, left, image);
    } catch (err) {
      lastErr = err as Error;
      const quota = /LLM 429/.test(lastErr.message) && /quota|RESOURCE_EXHAUSTED/i.test(lastErr.message);
      if (!quota) quotaOnly = false;
      if (!/LLM (503|429|500|404)/.test(lastErr.message)) throw lastErr;
      console.warn(`[llm] ${m} ${quota ? "quota used up" : "unavailable"}, trying the next model`);
    }
  }
  if (quotaOnly) tripBreaker(lastErr); // every model is out of quota: let the rules answer for a while
  throw lastErr;
}

async function callGeminiModel(m: string, system: string, user: string, timeoutMs: number, image?: ImageInput): Promise<string> {
  const parts: Record<string, unknown>[] = image ? [{ inline_data: { mime_type: image.mediaType, data: image.base64 } }, { text: user }] : [{ text: user }];
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": env.GEMINI_API_KEY!, "content-type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts }],
      generationConfig: { responseMimeType: "application/json", temperature: image ? 0 : 0.2, maxOutputTokens: 4096 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 429 && /quota|RESOURCE_EXHAUSTED/i.test(text)) {
      // Daily quota: skip this model until Google says it resets (fallback 10 min for per-minute limits).
      const secs = Number(text.match(/"retryDelay":\s*"(\d+)(?:\.\d+)?s"/)?.[1] ?? 600);
      spentUntil.set(m, Date.now() + Math.max(60, secs) * 1000);
    }
    throw new Error(`LLM ${res.status} (${m}): ${text.slice(0, 200)}`);
  }
  const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return (body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
}

async function callAnthropic(system: string, user: string, timeoutMs: number): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": env.ANTHROPIC_API_KEY!,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.LLM_MODEL ?? "claude-haiku-5-5",
      max_tokens: 1500,
      system,
      messages: [{ role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { content: { type: string; text?: string }[] };
  return body.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
}

// ---------- OpenRouter fallback ----------
type ChatMsg = { role: "user" | "assistant"; content: string };

/** OpenRouter's OpenAI-compatible API. Its servers call the model, so a region Gemini refuses (e.g. Hong Kong) still works. */
async function callOpenRouter(system: string, messages: ChatMsg[], timeoutMs: number, opts: { json?: boolean; image?: ImageInput } = {}): Promise<string> {
  const msgs: Record<string, unknown>[] = [{ role: "system", content: system }];
  messages.forEach((m, i) => {
    const last = i === messages.length - 1;
    msgs.push(last && opts.image && m.role === "user"
      ? { role: "user", content: [{ type: "image_url", image_url: { url: `data:${opts.image.mediaType};base64,${opts.image.base64}` } }, { type: "text", text: m.content }] }
      : { role: m.role, content: m.content });
  });
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "content-type": "application/json", "x-title": "KaiseHo" },
    body: JSON.stringify({
      model: env.OPENROUTER_MODEL, messages: msgs, temperature: opts.json ? 0.2 : 0.4, max_tokens: opts.json ? 4096 : 1200,
      // "Thinking" models can spend the whole token budget on hidden reasoning and return an empty reply; we want the answer.
      reasoning: { enabled: false },
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`LLM ${res.status} (openrouter): ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[] };
  const content = body.choices?.[0]?.message?.content ?? "";
  if (!content.trim()) throw new Error(`LLM empty reply (openrouter, finish: ${body.choices?.[0]?.finish_reason ?? "?"})`);
  return content;
}

/** When the main provider refuses the server's region (Gemini in Hong Kong), skip it for a while instead of retrying every call. */
let primaryBlockedUntil = 0;

/** Try the main provider; if it fails (quota, region, outage) and OpenRouter is set, use it instead. */
async function withFallback(primary: (() => Promise<string>) | null, fallback: () => Promise<string>): Promise<string> {
  if (primary && !llmCoolingDown() && Date.now() >= primaryBlockedUntil) {
    try { return await primary(); } catch (err) {
      const msg = (err as Error).message;
      if (/location is not supported|not available in your region/i.test(msg)) {
        primaryBlockedUntil = Date.now() + 6 * 3600_000;
        console.warn("[llm] main provider doesn't serve this server's region; using OpenRouter for the next 6 hours");
      }
      if (!openRouterEnabled() || (err as Error).name === "TimeoutError") throw err;
      console.warn(`[llm] main provider failed (${msg.slice(0, 90)}); using OpenRouter`);
    }
  }
  if (!openRouterEnabled()) throw new Error("no LLM available");
  return fallback();
}

/** The configured main provider, or null when it has no key (then OpenRouter alone is used). */
function primaryText(system: string, user: string, timeoutMs: number): (() => Promise<string>) | null {
  if (env.LLM_PROVIDER === "bedrock" && env.BEDROCK_MODEL_ID) return () => callBedrock(system, user, timeoutMs);
  if (env.LLM_PROVIDER === "gemini" && env.GEMINI_API_KEY) return () => callGemini(system, user, timeoutMs);
  if (env.LLM_PROVIDER === "anthropic" && env.ANTHROPIC_API_KEY) return () => callAnthropic(system, user, timeoutMs);
  return null;
}

/** Some models write null for "not present"; our schemas treat missing as optional. */
function stripNulls(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)]));
  return v;
}

function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("no JSON object in reply");
  return JSON.parse(text.slice(start, end + 1));
}

export async function llmJson<T>(opts: {
  system: string;
  user: string;
  schema: z.ZodType<T>;
  timeoutMs?: number;
}): Promise<T | null> {
  if (!llmEnabled()) return null;
  const system = `${opts.system}\nReply with ONE JSON object only. No prose, no code fences.`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const t = opts.timeoutMs ?? 20000;
      const text = await withFallback(primaryText(system, opts.user, t), () => callOpenRouter(system, [{ role: "user", content: opts.user }], t, { json: true }));
      const parsed = opts.schema.safeParse(stripNulls(extractJson(text)));
      if (parsed.success) return parsed.data;
      console.warn("[llm] schema mismatch", parsed.error.issues.slice(0, 3));
    } catch (err) {
      console.warn("[llm]", (err as Error).message);
      if ((err as Error).name === "TimeoutError") return null;
    }
  }
  return null;
}

// ---------- audio (grandchildren's voice notes) ----------
/** Speech → text with Gemini (audio inline). Null when the provider isn't Gemini or the call fails. */
export async function llmTranscribe(audio: { mimeType: string; base64: string }, hint = ""): Promise<string | null> {
  if (env.LLM_PROVIDER !== "gemini" || !env.GEMINI_API_KEY || llmCoolingDown()) return null;
  try {
    const out = await callGemini(
      "Transcribe this short family voice message exactly as spoken. If it is in Hindi or Kannada, transcribe in that script and add an English translation after ' / '. Reply with JSON {\"text\": string}.",
      hint || "Transcribe.", 30000, { mediaType: audio.mimeType as ImageInput["mediaType"], base64: audio.base64 },
    );
    const parsed = extractJson(out) as { text?: string } | null;
    return parsed?.text?.trim() || null;
  } catch (err) {
    console.warn("[llm audio]", (err as Error).message);
    return null;
  }
}

// ---------- vision (prescription photos, plan.md P2-2) ----------
export type ImageInput = { mediaType: "image/jpeg" | "image/png" | "image/webp"; base64: string };

async function visionAnthropic(system: string, user: string, img: ImageInput, timeoutMs: number): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: env.LLM_VISION_MODEL ?? env.LLM_MODEL ?? "claude-sonnet-5-5",
      max_tokens: 2000,
      system,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: img.mediaType, data: img.base64 } },
        { type: "text", text: user },
      ] }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { content: { type: string; text?: string }[] };
  return body.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
}

async function visionBedrock(system: string, user: string, img: ImageInput, timeoutMs: number): Promise<string> {
  bedrock ??= new BedrockRuntimeClient({ region: env.AWS_REGION });
  const format = img.mediaType.split("/")[1] as "jpeg" | "png" | "webp";
  const r = await bedrock.send(
    new ConverseCommand({
      modelId: env.LLM_VISION_MODEL ?? env.BEDROCK_MODEL_ID!,
      system: [{ text: system }],
      messages: [{ role: "user", content: [{ image: { format, source: { bytes: Buffer.from(img.base64, "base64") } } }, { text: user }] }],
      inferenceConfig: { maxTokens: 2000, temperature: 0 },
    }),
    { abortSignal: AbortSignal.timeout(timeoutMs) },
  );
  return (r.output?.message?.content ?? []).map((c) => ("text" in c ? c.text : "")).join("");
}

/** Image + instructions → zod-validated JSON. Returns null when no LLM is configured or the reply is unusable. */
export async function llmVisionJson<T>(opts: { system: string; user: string; image: ImageInput; schema: z.ZodType<T>; timeoutMs?: number }): Promise<T | null> {
  if (!llmEnabled()) return null;
  const system = `${opts.system}\nReply with ONE JSON object only. No prose, no code fences.`;
  const primary = env.LLM_PROVIDER === "bedrock" && env.BEDROCK_MODEL_ID ? visionBedrock
    : env.LLM_PROVIDER === "gemini" && env.GEMINI_API_KEY ? (s: string, u: string, img: ImageInput, t: number) => callGemini(s, u, t, img, env.LLM_VISION_MODEL)
    : env.LLM_PROVIDER === "anthropic" && env.ANTHROPIC_API_KEY ? visionAnthropic : null;
  const call = (s: string, u: string, img: ImageInput, t: number) =>
    withFallback(primary ? () => primary(s, u, img, t) : null, () => callOpenRouter(s, [{ role: "user", content: u }], t, { json: true, image: img }));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const parsed = opts.schema.safeParse(stripNulls(extractJson(await call(system, opts.user, opts.image, opts.timeoutMs ?? 45000))));
      if (parsed.success) return parsed.data;
      console.warn("[llm vision] schema mismatch", parsed.error.issues.slice(0, 3));
    } catch (err) {
      console.warn("[llm vision]", (err as Error).message);
      if ((err as Error).name === "TimeoutError") return null;
    }
  }
  return null;
}

// ---------- multi-turn chat (the family's "Ask about her" chatbot) ----------
async function chatGemini(system: string, messages: ChatMsg[], timeoutMs: number): Promise<string> {
  const models = [...new Set([env.LLM_MODEL ?? GEMINI_FALLBACKS[0], ...GEMINI_FALLBACKS])].filter((m) => (spentUntil.get(m) ?? 0) <= Date.now());
  let lastErr: Error = new Error("LLM 429: quota used up on every Gemini model");
  for (const m of models) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": env.GEMINI_API_KEY!, "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map((x) => ({ role: x.role === "assistant" ? "model" : "user", parts: [{ text: x.content }] })),
        generationConfig: { temperature: 0.4, maxOutputTokens: 1200 },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      return (body.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    }
    const text = await res.text();
    lastErr = new Error(`LLM ${res.status} (${m}): ${text.slice(0, 200)}`);
    if (res.status === 429 && /quota|RESOURCE_EXHAUSTED/i.test(text)) {
      spentUntil.set(m, Date.now() + Math.max(60, Number(text.match(/"retryDelay":\s*"(\d+)/)?.[1] ?? 600)) * 1000);
      continue;
    }
    if ([404, 500, 503].includes(res.status)) continue;
    throw lastErr; // e.g. 400 "User location is not supported": no other Gemini model will help
  }
  throw lastErr;
}

async function chatAnthropic(system: string, messages: ChatMsg[], timeoutMs: number): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: env.LLM_MODEL ?? "claude-haiku-5-5", max_tokens: 1200, system, messages }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { content: { type: string; text?: string }[] };
  return body.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
}

/** A plain-text reply to a conversation, or null when no AI is reachable (callers fall back to rules). */
export async function llmChat(opts: { system: string; messages: ChatMsg[]; timeoutMs?: number }): Promise<string | null> {
  if (!llmEnabled()) return null;
  const t = opts.timeoutMs ?? 30000;
  const primary = env.LLM_PROVIDER === "gemini" && env.GEMINI_API_KEY ? () => chatGemini(opts.system, opts.messages, t)
    : env.LLM_PROVIDER === "anthropic" && env.ANTHROPIC_API_KEY ? () => chatAnthropic(opts.system, opts.messages, t)
    : null;
  try {
    const text = (await withFallback(primary, () => callOpenRouter(opts.system, opts.messages, t))).trim();
    return text || null;
  } catch (err) {
    console.warn("[llm chat]", (err as Error).message.slice(0, 160));
    tripBreaker(err as Error);
    return null;
  }
}
