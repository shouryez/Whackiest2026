import type { Elder } from "@kaiseho/shared";
import { z } from "zod";
import { llmJson } from "../../engine/llm";
import { localDate } from "../../engine/ids";
import { escapeHtml, sendTelegram, sendTelegramAudio } from "../../engine/notify/telegram";
import { putBlob } from "../../engine/storage";
import { env } from "../../env";
import { getRepo } from "../../repo";

/**
 * The Sunday family podcast: a warm two-voice, ~90-second audio recap of her week (how she was, what
 * made her smile, the people she saw, what's coming up), sent to the family on Telegram. Built only
 * from what she shares with the family; never medicine names if she keeps them private. Two ElevenLabs
 * voices take turns; the clips are joined into one MP3. On demand (/podcast, dashboard) or every
 * Sunday when PODCAST_WEEKLY=true (it uses voice credits).
 */
const Script = z.object({ lines: z.array(z.object({ speaker: z.enum(["A", "B"]), text: z.string().min(3).max(320) })).min(4).max(14) });
export type PodcastLine = { speaker: "A" | "B"; text: string };

export async function podcastScript(elder: Elder): Promise<PodcastLine[]> {
  const { weeklySummary } = await import("./family");
  const w = await weeklySummary(elder, 7);
  const { peopleView } = await import("./people");
  const people = await peopleView(elder).catch(() => ({ shared: false as const, people: [] }));
  const names = people.shared ? people.people.filter((p) => p.mentions30 > 0).slice(0, 4).map((p) => p.name) : [];
  const upcoming = (await getRepo().listAppointments(elder.elderId)).filter((a) => a.status === "confirmed" && (a.slotLocalIso ?? "") >= localDate(elder.tz)).slice(0, 1).map((a) => `${a.doctor} on ${a.slotSpoken}`);
  const facts = { name: elder.preferredName, narrative: w.narrative, numbers: w.numbers, highlights: w.highlights, memories: w.recentMemories, people: names, upcoming };
  const ai = await llmJson({
    system: `Write a warm, 90-second two-host family podcast recap of ${elder.preferredName}'s week, for her children. Host A is Asha, host B is Dev. Alternate A and B, 8 to 10 short lines, plain spoken English with a little Indian warmth. Open with "This week with ${elder.preferredName}". Use ONLY the facts given; never invent events, never give medical advice, no medicine names unless they appear in the facts. Mention people she saw by name if given. End with one kind suggestion for the family (a call, a visit) and "See you next Sunday".`,
    user: JSON.stringify(facts),
    schema: Script, timeoutMs: 30000,
  });
  if (ai) return ai.lines;
  const n = elder.preferredName, x = w.numbers;
  return [
    { speaker: "A", text: `This week with ${n}. Hi, I'm Asha.` },
    { speaker: "B", text: `And I'm Dev. ${n} had ${x.callsCompleted} check-in calls with KaiseHo this week.` },
    { speaker: "A", text: x.moodAvg ? `Her mood averaged ${x.moodAvg} out of 5${x.moodPrev ? `, compared with ${x.moodPrev} the week before` : ""}.` : `She was her usual self in the calls.` },
    { speaker: "B", text: x.adherencePct !== null ? `Medicines were taken ${x.adherencePct} percent of the time.` : `Her routine stayed steady.` },
    ...(w.highlights[0] ? [{ speaker: "A" as const, text: `A lovely moment: ${w.highlights[0]}.` }] : []),
    ...(names.length ? [{ speaker: "B" as const, text: `She talked about ${names.join(", ")}.` }] : []),
    ...(upcoming[0] ? [{ speaker: "A" as const, text: `Coming up: her visit to ${upcoming[0]}.` }] : []),
    { speaker: "B", text: `A five-minute call from family this week would make her day. See you next Sunday!` },
  ];
}

async function tts(text: string, voice: string): Promise<Buffer | null> {
  const r = await fetch(`${env.ELEVENLABS_API_BASE}/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
    method: "POST", headers: { "xi-api-key": env.ELEVENLABS_API_KEY!, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: env.ELEVENLABS_TTS_MODEL }), signal: AbortSignal.timeout(45000),
  });
  if (!r.ok) { console.warn("[podcast tts]", r.status); return null; }
  return Buffer.from(await r.arrayBuffer());
}

/** Script → two voices → one MP3 → Telegram to the children (or the text if audio isn't available). */
export async function sendPodcast(elder: Elder): Promise<{ lines: number; audio: boolean; sentTo: number }> {
  const lines = await podcastScript(elder);
  const voiceA = env.PODCAST_VOICE_A ?? env.ELEVENLABS_DIGEST_VOICE_ID;
  const voiceB = env.PODCAST_VOICE_B ?? "nA3lV1dWW9pBPUzJWMkF";
  let mp3: Buffer | null = null;
  if (env.ELEVENLABS_API_KEY && voiceA && !process.env.VITEST) {
    const parts: Buffer[] = [];
    for (const l of lines) { const b = await tts(l.text, l.speaker === "A" ? voiceA : voiceB); if (!b) { parts.length = 0; break; } parts.push(b); }
    if (parts.length) { mp3 = Buffer.concat(parts); await putBlob(`digests/podcast-${elder.elderId}-${localDate(elder.tz)}.mp3`, mp3, "audio/mpeg").catch(() => undefined); }
  }
  const { chatIdFor } = await import("./alerts");
  const members = (await getRepo().listMembers(elder.familyId)).filter((m) => m.role === "primary" || m.role === "secondary");
  const caption = `🎧 This week with ${elder.preferredName}: your 90-second family podcast`;
  let sentTo = 0;
  for (const m of members) {
    const chat = chatIdFor(m);
    if (!chat) continue;
    const ok = mp3 ? await sendTelegramAudio(chat, mp3, `this-week-with-${elder.preferredName.toLowerCase()}.mp3`, caption)
      : await sendTelegram(chat, `${caption}\n\n${lines.map((l) => `<b>${l.speaker === "A" ? "Asha" : "Dev"}:</b> ${escapeHtml(l.text)}`).join("\n")}`);
    if (ok) sentTo++;
  }
  return { lines: lines.length, audio: Boolean(mp3), sentTo };
}
