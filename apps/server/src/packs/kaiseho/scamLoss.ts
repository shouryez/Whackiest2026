import type { Elder } from "@kaiseho/shared";
import { redactPII } from "../../control/redact";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";

/**
 * Chaukidar's "she already shared something" path. The first hour after a fraud is the golden hour:
 * a complaint on 1930 can freeze money still moving between accounts. KaiseHo never touches money or
 * numbers; it gets the family moving with exactly the steps that match what she shared.
 *
 * Official links: National Cyber Crime Reporting Portal (cybercrime.gov.in, helpline 1930) and the
 * DoT's Sanchar Saathi "Chakshu" service for reporting the fraud number that called her.
 */
export type Shared = "money" | "otp" | "pin_password" | "card_or_bank_number" | "aadhaar_pan" | "remote_app";

export const LINKS = {
  cybercrime: "https://cybercrime.gov.in",
  chakshu: "https://sancharsaathi.gov.in/sfc/",
  aadhaarLock: "https://myaadhaar.uidai.gov.in/",
};

/** The checklist, most urgent first, for what she shared. */
export function goldenHourSteps(shared: Shared[], paidBy?: string): string[] {
  const s = new Set(shared);
  const steps: string[] = [];
  if (s.has("money")) {
    steps.push("📞 Call 1930 NOW (cyber-fraud helpline). Within the first hour the money can often still be frozen. Keep the time, amount and UPI/bank details ready from her phone or passbook.");
    steps.push(`🏦 Call her bank's 24×7 helpline and report the ${paidBy && paidBy !== "unknown" ? `${paidBy} ` : ""}transaction as fraud; ask them to block further debits.`);
  }
  if (s.has("otp") || s.has("pin_password") || s.has("card_or_bank_number")) {
    steps.push("🔒 Block her debit/credit card and net-banking from the bank app or helpline, and change her UPI PIN.");
  }
  if (s.has("remote_app")) {
    steps.push("📵 A screen-sharing app (AnyDesk, TeamViewer, QuickSupport…) may be on her phone: switch off mobile data and Wi-Fi, uninstall it, then change her banking passwords from another phone.");
  }
  if (s.has("aadhaar_pan")) {
    steps.push(`🪪 Lock her Aadhaar biometrics on mAadhaar or ${LINKS.aadhaarLock}, and watch for loans or SIMs in her name.`);
  }
  steps.push(`📝 File a complaint on ${LINKS.cybercrime} (the 1930 call gives you an acknowledgement number to use).`);
  steps.push(`🚩 Report the caller's number on Sanchar Saathi Chakshu (${LINKS.chakshu}): take it from her call log or SMS. KaiseHo never asks her to read numbers aloud.`);
  return steps;
}

export async function reportScamLoss(elder: Elder, input: { shared: Shared[]; amount_text?: string; paid_by?: string; when_text?: string; story?: string; callId?: string }) {
  const shared = [...new Set(input.shared)];
  const lost = shared.includes("money");
  const steps = goldenHourSteps(shared, input.paid_by);
  const n = elder.preferredName;
  const what = shared.map((x) => ({ money: "sent money", otp: "shared an OTP", pin_password: "shared a PIN or password", card_or_bank_number: "shared card or bank details", aadhaar_pan: "shared Aadhaar/PAN", remote_app: "installed an app the caller asked for" })[x]).join(", ");
  const primary = (await getRepo().listMembers(elder.familyId)).find((m) => m.role === "primary");
  const alert = await createAlert({
    elder, severity: "urgent", type: "scam",
    title: lost ? `⏱️ ${n} sent money to a scammer: act in the next hour` : `${n} ${what} with a scammer`,
    body: `${n} told KaiseHo she ${what}${input.amount_text ? ` (${redactPII(input.amount_text).slice(0, 40)})` : ""}${input.when_text ? `, ${redactPII(input.when_text).slice(0, 40)}` : ""}.${input.story ? ` “${redactPII(input.story).slice(0, 160)}”` : ""} Steps: ${steps.map((x) => x.replace(/^\S+\s/, "")).join(" ")}`,
    data: { shared, amount: input.amount_text, paidBy: input.paid_by, callId: input.callId, golden: lost },
    telegramLines: steps,
    buttons: [
      [{ text: "📝 cybercrime.gov.in", url: LINKS.cybercrime }, { text: "🚩 Report the number", url: LINKS.chakshu }],
      [{ text: `☎️ I'm on it (calling 1930)`, callback_data: `called:${elder.elderId}` }],
    ],
  });
  // Money is moving: Telegram may sit unread, so the primary child also gets a short briefing phone call.
  let briefing: string | undefined;
  if (lost && primary) {
    const { briefingCall } = await import("./emergency");
    briefing = await briefingCall(elder, alert, { name: primary.name, relation: primary.relation, phone: primary.phone }, {
      recommended_actions: `Call the cyber-fraud helpline 1930 right now: the first hour is when money can still be frozen. Then call her bank to block further debits. The full checklist is on Telegram.`,
    }).catch(() => undefined);
  }
  const who = primary?.name ?? "her family";
  return {
    alertId: alert.alertId, briefing,
    say: lost
      ? `Speak slowly and kindly: it is not her fault, these people are professionals. Tell her ${who} is being told right now and will call the cyber helpline 1930 to try to stop the money. She must not answer that number again, not send anything more, and keep her phone on. Then offer to connect her family (connect_family, emergency=true is fine here).`
      : `Tell her kindly it's good she told you. Her family is being told right now and will block anything that needs blocking. She must not answer that number again or share anything more. Then offer to connect her family.`,
  };
}
