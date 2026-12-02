import type { Elder } from "@kaiseho/shared";
import { editTelegram, escapeHtml as esc, type InlineButton } from "../../engine/notify/telegram";
import { emit } from "../../engine/events";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";

/**
 * Sibling votes ("/decide Should we book the cardiologist?"): one card to every child on Telegram.
 * Each tap updates the tally on EVERY copy; once more than half of the children agree, the card shows
 * the decision and closes. Stored on the alert (type "plan"), so it survives restarts and shows on the
 * dashboard's alerts list.
 */
type Vote = "y" | "n" | "u";
type Decision = { decision: true; question: string; by: string; votes: Record<string, Vote>; voters: number; decided?: "yes" | "no" };
const WORD: Record<Vote, string> = { y: "✅ Yes", n: "❌ No", u: "🤷 Not sure" };

const buttons = (alertId: string): InlineButton[][] => [[{ text: "✅ Yes", callback_data: `dv:${alertId}:y` }, { text: "❌ No", callback_data: `dv:${alertId}:n` }, { text: "🤷 Not sure", callback_data: `dv:${alertId}:u` }]];

export function decisionHtml(elderName: string, d: Decision): string {
  const lines = Object.entries(d.votes).map(([who, v]) => `${WORD[v]} · ${esc(who)}`);
  const count = (v: Vote) => Object.values(d.votes).filter((x) => x === v).length;
  return [
    `🗳️ <b>${esc(d.by)} asks the family</b> (about ${esc(elderName)})`,
    `<i>${esc(d.question)}</i>`, "",
    `Yes ${count("y")} · No ${count("n")} · Not sure ${count("u")} · of ${d.voters}`,
    ...(lines.length ? ["", ...lines] : []),
    ...(d.decided ? ["", `🏁 <b>Decided: ${d.decided === "yes" ? "YES" : "NO"}</b> (majority of ${d.voters})`] : ["", "<i>Tap to vote. Everyone sees the tally.</i>"]),
  ].join("\n");
}

export async function startDecision(elder: Elder, by: string, question: string) {
  const members = (await getRepo().listMembers(elder.familyId)).filter((m) => m.role === "primary" || m.role === "secondary");
  const d: Decision = { decision: true, question: question.slice(0, 200), by, votes: {}, voters: Math.max(1, members.length) };
  const alert = await createAlert({ elder, severity: "info", type: "plan", title: `🗳️ ${by} asks: ${d.question}`, body: "Vote below; everyone sees the tally.", data: d, buttons: [] });
  // Add the vote buttons once the Telegram copies exist (in the background: the bot replies at once).
  void addButtonsWhenSent(alert.alertId, () => ({ html: decisionHtml(elder.preferredName, d), buttons: buttons(alert.alertId) }));
  return alert;
}

export async function castVote(alertId: string, who: string, v: Vote): Promise<Decision | null> {
  const repo = getRepo();
  const a = await repo.getAlert(alertId);
  const d = a?.data as Decision | undefined;
  if (!a || !d?.decision || d.decided) return null;
  d.votes = { ...d.votes, [who]: v };
  const yes = Object.values(d.votes).filter((x) => x === "y").length;
  const no = Object.values(d.votes).filter((x) => x === "n").length;
  if (yes > d.voters / 2) d.decided = "yes";
  else if (no > d.voters / 2) d.decided = "no";
  await repo.putAlert({ ...a, data: d, ...(d.decided ? { status: "acked" as const, ackedBy: `vote: ${d.decided}` } : {}) });
  const elder = await repo.getElder(a.elderId);
  const html = decisionHtml(elder?.preferredName ?? "her", d);
  for (const t of a.telegram ?? []) await editTelegram(t.chatId, t.messageId, html, d.decided ? [] : buttons(alertId));
  emit("plan.updated", a.familyId, { label: d.decided ? `🗳️ Family decided: ${d.decided} · ${d.question}` : `🗳️ ${who} voted ${WORD[v]} · ${d.question}` }, a.elderId);
  return d;
}

/** Wait (up to ~6 s) for an alert's Telegram copies to exist, then edit each with new text and buttons. */
export async function addButtonsWhenSent(alertId: string, render: () => { html: string; buttons: InlineButton[][] }): Promise<number> {
  const { telegramEnabled } = await import("../../engine/notify/telegram");
  if (!telegramEnabled()) return 0;
  const repo = getRepo();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const a = await repo.getAlert(alertId);
    if (a?.telegram?.length) {
      const { html, buttons: b } = render();
      for (const t of a.telegram) await editTelegram(t.chatId, t.messageId, html, b);
      return a.telegram.length;
    }
  }
  return 0;
}
