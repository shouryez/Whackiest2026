import type { LiveEvent } from "@kaiseho/shared";
import { bus } from "../../engine/events";
import { editTelegram, escapeHtml as esc, sendTelegramMsg } from "../../engine/notify/telegram";
import { env } from "../../env";
import { getRepo } from "../../repo";
import { chatIdFor } from "./alerts";

/**
 * Live call ticker: while KaiseHo is on a call with her, ONE Telegram message on the primary child's
 * phone updates itself in place: who's talking, each thing done (medicines, a hand-off to Sehat Didi,
 * a gas order waiting for OK, a scam blocked), and the end of the call. No transcript text: only the
 * redacted action labels the dashboard already shows. Edits are batched (Telegram allows about one
 * edit per second per chat).
 */
type Ticker = { chatId: string; messageId?: number; elderName: string; startedAt: number; lines: string[]; status: "ringing" | "live" | "ended"; agents: string[]; dirty: boolean; timer?: ReturnType<typeof setTimeout>; endedLabel?: string; sending?: Promise<void> };
const tickers = new Map<string, Ticker>(); // elderId → ticker
const EDIT_EVERY_MS = 1200;
const MAX_LINES = 12;

const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

export function tickerHtml(t: Ticker, now = Date.now()): string {
  const head = t.status === "ended"
    ? `✅ <b>Call with ${esc(t.elderName)} ended</b>${t.endedLabel ? ` · ${esc(t.endedLabel)}` : ""}`
    : t.status === "ringing" ? `📞 <b>KaiseHo is calling ${esc(t.elderName)}…</b>` : `🟢 <b>Live: ${esc(t.agents.at(-1) ?? "Saathi")} is on the call with ${esc(t.elderName)}</b> · ${mmss(now - t.startedAt)}`;
  const body = t.lines.slice(-MAX_LINES).map((l) => `• ${esc(l)}`).join("\n");
  return `${head}${body ? `\n\n${body}` : "\n\n<i>Listening…</i>"}${t.status === "ended" ? "\n\n<i>The summary follows in a moment.</i>" : ""}`;
}

function schedule(elderId: string) {
  const t = tickers.get(elderId);
  if (!t || t.timer) return;
  t.timer = setTimeout(() => { t.timer = undefined; void flush(elderId); }, EDIT_EVERY_MS);
}

async function flush(elderId: string): Promise<void> {
  const t = tickers.get(elderId);
  if (!t || !t.dirty) return;
  await t.sending;
  t.dirty = false;
  const html = tickerHtml(t);
  t.sending = (async () => {
    if (!t.messageId) t.messageId = (await sendTelegramMsg(t.chatId, html)) ?? undefined;
    else await editTelegram(t.chatId, t.messageId, html, []);
  })().catch(() => {});
  await t.sending;
  if (t.status === "ended") setTimeout(() => { if (tickers.get(elderId) === t) tickers.delete(elderId); }, 60_000);
}

/** What one event adds to the ticker (null: nothing worth a line). */
export function lineFor(ev: LiveEvent): string | null {
  const p = ev.payload as Record<string, unknown>;
  const label = typeof p.label === "string" ? p.label : undefined;
  switch (ev.type) {
    case "tool.called":
      if (p.tool === "speech" || p.tool === "scene" || !label) return null;
      return label.replace(/\s+/g, " ").slice(0, 120);
    case "tool.rejected": return `⛔ Blocked by KaiseHo's rules: ${String(p.tool)}`;
    case "agent.switched": return label ?? null;
    case "alert.created": { const a = p.alert as { title?: string; severity?: string } | undefined; return a?.title ? `${a.severity === "emergency" ? "🆘" : a.severity === "urgent" ? "🚨" : "🔔"} ${a.title}` : null; }
    case "errand.updated": case "appointment.updated": return label ?? null;
    default: return null;
  }
}

export async function onEvent(ev: LiveEvent): Promise<void> {
  if (!ev.elderId || !env.TELEGRAM_BOT_TOKEN) return;
  const p = ev.payload as Record<string, unknown>;
  let t = tickers.get(ev.elderId);
  if (ev.type === "call.ringing" && !p.inbound) {
    const repo = getRepo();
    const elder = await repo.getElder(ev.elderId);
    const primary = elder && (await repo.listMembers(elder.familyId)).find((m) => m.role === "primary");
    const chatId = primary && chatIdFor(primary);
    if (!elder || !chatId) return;
    if (t?.timer) clearTimeout(t.timer);
    t = { chatId, elderName: elder.preferredName, startedAt: Date.now(), lines: [], status: "ringing", agents: ["Saathi"], dirty: true };
    tickers.set(ev.elderId, t);
    await flush(ev.elderId);
    return;
  }
  if (!t || t.status === "ended") return;
  if (ev.type === "call.in_progress") { t.status = "live"; t.startedAt = Date.now(); t.dirty = true; }
  else if (ev.type === "call.ended") {
    t.status = "ended";
    t.endedLabel = p.status === "completed" ? (typeof p.durationSec === "number" ? `${mmss((p.durationSec as number) * 1000)} long` : "completed") : String(p.status ?? "");
    t.dirty = true;
    if (t.timer) { clearTimeout(t.timer); t.timer = undefined; }
    await flush(ev.elderId);
    return;
  } else {
    if (ev.type === "agent.switched" && Array.isArray(p.agents)) t.agents = p.agents as string[];
    const line = lineFor(ev);
    if (!line) return;
    if (t.status === "ringing") t.status = "live";
    t.lines.push(line);
    t.dirty = true;
  }
  schedule(ev.elderId);
}

let started = false;
export function startCallTicker(): void {
  if (started || !env.TELEGRAM_CALL_TICKER) return;
  started = true;
  bus.on("event", (ev: LiveEvent) => { void onEvent(ev).catch((err) => console.warn("[ticker]", (err as Error).message)); });
}

/** Tests: the ticker for one parent. */
export const tickerOf = (elderId: string) => tickers.get(elderId);
export const resetTickers = () => { for (const t of tickers.values()) if (t.timer) clearTimeout(t.timer); tickers.clear(); };
