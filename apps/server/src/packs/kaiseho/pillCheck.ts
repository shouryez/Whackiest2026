import type { Elder } from "@kaiseho/shared";
import { z } from "zod";
import { llmVisionJson, type ImageInput } from "../../engine/llm";
import { getRepo } from "../../repo";

/**
 * Pill-strip check: a helper (or the family) sends a photo of a medicine strip that just arrived.
 * The AI reads the brand/generic name and strength printed on it, and KaiseHo compares it with HER
 * medicine list: ✅ "this is her Metformin 500 mg", ⚠️ "same medicine, different strength", or
 * ❌ "not on her list: check before she takes it". It never says "it's safe to take": the family
 * and the doctor decide. Nothing from the photo is stored.
 */
const Read = z.object({
  readable: z.boolean(),
  names: z.array(z.string().max(60)).max(4).optional(),
  strength: z.string().max(30).optional(),
  expiry: z.string().max(20).optional(),
});

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const strengthOf = (s?: string) => s?.toLowerCase().replace(/\s+/g, "").match(/\d+(\.\d+)?(mg|mcg|g|ml|iu)/)?.[0];

export type PillVerdict = { verdict: "match" | "strength_differs" | "not_on_list" | "unreadable"; read?: z.infer<typeof Read>; med?: string; message: string };

/** Pure comparison (tested without a model). */
export function compareStrip(meds: { name: string; dose: string }[], read: z.infer<typeof Read>, n: string): PillVerdict {
  if (!read.readable || !read.names?.length) return { verdict: "unreadable", read, message: "I couldn't read the name on that strip. Try a sharper photo of the printed side, in good light." };
  const stripNames = read.names.map(norm);
  const hit = meds.find((m) => stripNames.some((x) => x.includes(norm(m.name)) || norm(m.name).includes(x)));
  const printed = `${read.names[0]}${read.strength ? ` ${read.strength}` : ""}`;
  if (!hit) return { verdict: "not_on_list", read, message: `❌ “${printed}” is NOT on ${n}'s medicine list. Please check with the doctor or chemist before ${n} takes it.` };
  const want = strengthOf(hit.dose), got = strengthOf(read.strength);
  if (want && got && want !== got) return { verdict: "strength_differs", read, med: `${hit.name} ${hit.dose}`, message: `⚠️ Same medicine as ${n}'s ${hit.name}, but a different strength: the strip says ${read.strength}, ${n}'s list says ${hit.dose}. Check with the chemist before ${n} takes it.` };
  return { verdict: "match", read, med: `${hit.name} ${hit.dose}`, message: `✅ Matches ${n}'s ${hit.name} ${hit.dose}${read.expiry ? ` (expiry ${read.expiry}: check it's not past)` : ""}. It's on ${n}'s list as prescribed.` };
}

export async function checkPillStrip(elder: Elder, image: ImageInput): Promise<PillVerdict> {
  const meds = (await getRepo().listMedications(elder.elderId)).filter((m) => m.active).map((m) => ({ name: m.name, dose: m.dose }));
  const read = await llmVisionJson({
    system: "You read the printed text on a medicine strip or box photo from India. Return the medicine names exactly as printed (brand and generic if both appear), the strength (e.g. '500 mg'), and the expiry date if visible. If you can't read a name clearly, set readable=false. Never guess.",
    user: "What medicine is this strip?",
    image, schema: Read, timeoutMs: 40000,
  });
  if (!read) return { verdict: "unreadable", message: "The medicine reader isn't available right now. Please compare the name on the strip with her list on the Health page." };
  return compareStrip(meds, read, elder.preferredName);
}
