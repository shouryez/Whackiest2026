import type { Elder } from "@kaiseho/shared";
import { addDays, localDate, nowIso } from "../../engine/ids";
import { getRepo } from "../../repo";
import { createAlert } from "./alerts";
import { pr } from "./pronouns";

/**
 * Ayushman Vay Vandana (AB PM-JAY for senior citizens): every Indian aged 70+ gets up to ₹5 lakh a
 * year of free hospital treatment at empanelled hospitals, whatever the income, verified by Aadhaar
 * e-KYC. Those on CGHS / ECHS / CAPF choose one scheme; private insurance doesn't matter.
 * Enrol: the Ayushman app, beneficiary.nha.gov.in, or a Common Service Centre. Helpline 14555.
 *
 * Munshi ji / Saathi ask once whether she has the card; the family gets the enrolment steps.
 * KaiseHo never asks for or stores her Aadhaar number.
 */
export const VAY_VANDANA = {
  name: "Ayushman Vay Vandana card",
  minAge: 70,
  cover: "₹5 lakh a year of free hospital treatment at empanelled hospitals",
  portal: "https://beneficiary.nha.gov.in/",
  helpline: "14555",
  steps: [
    "Install the official “Ayushman App” (Play Store / App Store) or open beneficiary.nha.gov.in, and choose Vay Vandana enrolment.",
    "Log in with your mobile number and OTP, then enter her Aadhaar and complete the Aadhaar OTP or face e-KYC (her Aadhaar-linked mobile is needed).",
    "Add a recent photo; the card is usually ready to download within a day. A Common Service Centre (CSC) or any empanelled hospital can also enrol her.",
    "If she's on CGHS, ECHS or CAPF, she must choose one: her current scheme or Vay Vandana. Private insurance doesn't affect eligibility.",
    "Nobody from the government calls asking for an OTP or a fee for this card: any such call is a scam.",
  ],
};

export type VayStatus = NonNullable<NonNullable<Elder["schemes"]>["vayVandana"]>["status"];

export function vayVandanaStatus(elder: Elder) {
  const age = elder.age;
  const s = elder.schemes?.vayVandana;
  const eligible = typeof age === "number" && age >= VAY_VANDANA.minAge;
  const yearsToGo = typeof age === "number" && !eligible ? VAY_VANDANA.minAge - age : undefined;
  const status: VayStatus | "unknown" = s?.status ?? "unknown";
  const needsHelp = eligible && (status === "unknown" || status === "no_card" || status === "unsure");
  return { scheme: VAY_VANDANA.name, eligible, age: age ?? null, yearsToGo: yearsToGo ?? null, status, needsHelp, cover: VAY_VANDANA.cover, steps: VAY_VANDANA.steps, portal: VAY_VANDANA.portal, helpline: VAY_VANDANA.helpline, updatedAt: s?.updatedAt ?? null };
}

/** Saathi / Munshi ji: ask once (then at most every 30 days while unknown). */
export function schemeNote(elder: Elder, today = localDate(elder.tz)): string {
  const v = vayVandanaStatus(elder);
  if (!v.eligible || v.status !== "unknown") return "none";
  const asked = elder.schemes?.vayVandana?.askedOn;
  if (asked && asked > addDays(today, -30)) return "none";
  return `She is ${v.age}, so she qualifies for the free government health cover for everyone over 70 (the Ayushman Vay Vandana card: ${VAY_VANDANA.cover}). If the moment is right (not during a worry), ask once, simply: "Do you have the Ayushman card for seniors?" Then call log_scheme_status with has_card / no_card / unsure / not_interested / other_scheme (CGHS, ECHS…). If no or unsure, tell her the family will help her get it; never ask for her Aadhaar number.`;
}

/** Saved from the call or the dashboard; the family gets the steps when she doesn't have it yet. */
export async function setVayVandana(elder: Elder, status: VayStatus, by: string): Promise<ReturnType<typeof vayVandanaStatus>> {
  const repo = getRepo();
  const today = localDate(elder.tz);
  const prev = elder.schemes?.vayVandana?.status;
  elder.schemes = { ...(elder.schemes ?? {}), vayVandana: { status, updatedAt: nowIso(), askedOn: by === "elder" ? today : elder.schemes?.vayVandana?.askedOn, by } };
  await repo.putElder(elder);
  const v = vayVandanaStatus(elder);
  if (v.eligible && (status === "no_card" || status === "unsure") && prev !== status) await sendSteps(elder, status === "unsure" ? "isn't sure whether" : "doesn't have");
  return v;
}

async function sendSteps(elder: Elder, phrase: string): Promise<void> {
  const p = pr(elder);
  await createAlert({
    elder, severity: "info", type: "pension",
    title: `${elder.preferredName} can get free health cover: ${VAY_VANDANA.name}`,
    body: `${elder.preferredName} is ${elder.age} and ${phrase} ${p.she} has the ${VAY_VANDANA.name}. Everyone over 70 gets ${VAY_VANDANA.cover}, whatever the income. It takes about 15 minutes with ${p.hers} Aadhaar-linked phone.`,
    data: { scheme: "vay_vandana" },
    telegramLines: VAY_VANDANA.steps.map((s, i) => `${i + 1}. ${s}`).concat([`☎️ Helpline ${VAY_VANDANA.helpline}`]),
    buttons: [[{ text: "🏥 Open the enrolment site", url: VAY_VANDANA.portal }]],
  });
}

/** Once, when a parent is (or turns) 70 and nobody has told KaiseHo about the card yet. */
export async function checkSchemes(elder: Elder): Promise<boolean> {
  const v = vayVandanaStatus(elder);
  if (!v.eligible || v.status !== "unknown") return false;
  const sent = (await getRepo().listAlerts(elder.familyId)).some((a) => a.elderId === elder.elderId && (a.data as { scheme?: string }).scheme === "vay_vandana");
  if (sent) return false;
  await sendSteps(elder, "KaiseHo doesn't know yet whether");
  return true;
}
