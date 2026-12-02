"use client";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { ELDER_ID, api } from "./api";
import { useApi } from "./live";

/** Which parent the app is showing (multi-parent families). ?elder=<id> or the last one picked. */
export interface ElderLite { elderId: string; name: string; preferredName: string; status: string; gender?: "female" | "male" | "other" | null }

/** Pronouns for the parent being shown: she/her for Amma, he/his for Appa, they/their if unknown. */
export interface Pronouns { she: string; her: string; hers: string; herObj: string; She: string; Her: string; s: string }
export function pronounsFor(gender?: string | null): Pronouns {
  if (gender === "male") return { she: "he", her: "his", hers: "his", herObj: "him", She: "He", Her: "His", s: "s" };
  if (gender === "female") return { she: "she", her: "her", hers: "hers", herObj: "her", She: "She", Her: "Her", s: "s" };
  return { she: "they", her: "their", hers: "theirs", herObj: "them", She: "They", Her: "Their", s: "" };
}
interface ElderState { elderId: string; elder?: ElderLite; elders: ElderLite[]; setElderId: (id: string) => void; n: string; p: Pronouns }
const Ctx = createContext<ElderState>({ elderId: ELDER_ID, elders: [], setElderId: () => {}, n: "Amma", p: pronounsFor("female") });

export function ElderProvider({ children }: { children: React.ReactNode }) {
  const { data } = useApi<ElderLite[]>("/elders");
  const [elderId, setId] = useState(ELDER_ID);
  useEffect(() => {
    try {
      const q = new URLSearchParams(location.search).get("elder");
      const saved = q ?? localStorage.getItem("k-elder");
      if (saved) setId(saved);
      if (q) localStorage.setItem("k-elder", q);
    } catch { /* private mode: default parent */ }
  }, []);
  const elders = data ?? [];
  // The landing page's Amma | Appa switch leaves a wish ("k-want-parent"). Once the parent list is in,
  // open the parent of that kind: by the gender in their profile, else the name they go by.
  useEffect(() => {
    if (!data?.length) return;
    let want: string | null = null;
    try { if (!new URLSearchParams(location.search).get("elder")) want = localStorage.getItem("k-want-parent"); } catch { /* private mode */ }
    if (want !== "amma" && want !== "appa") return;
    let off = false;
    (async () => {
      const kinds = await Promise.all(data.map(async (e) => {
        let g: string | undefined;
        try { g = (await api<{ elder: { gender?: string } }>(`/elders/${e.elderId}/profile`)).elder.gender; } catch { /* offline */ }
        const kind = g === "male" ? "appa" : g === "female" ? "amma" : /appa|papa|father|dad/i.test(e.preferredName) ? "appa" : "amma";
        return { e, kind };
      }));
      if (off) return;
      const pick = kinds.filter((k) => k.kind === want).sort((a, b) => Number(a.e.status === "pending_consent") - Number(b.e.status === "pending_consent"))[0];
      try { localStorage.removeItem("k-want-parent"); } catch { /* private mode */ }
      if (pick) { setId(pick.e.elderId); try { localStorage.setItem("k-elder", pick.e.elderId); } catch { /* private mode */ } }
    })();
    return () => { off = true; };
  }, [data]);
  // If the saved id no longer exists (demo reset), fall back to the first active parent.
  useEffect(() => {
    if (elders.length && !elders.some((e) => e.elderId === elderId)) setId(elders.find((e) => e.status !== "pending_consent")?.elderId ?? elders[0].elderId);
  }, [elders, elderId]);
  const setElderId = useCallback((id: string) => {
    setId(id);
    try { localStorage.setItem("k-elder", id); } catch { /* ignore */ }
  }, []);
  const elder = elders.find((e) => e.elderId === elderId);
  return <Ctx.Provider value={{ elderId, elder, elders, setElderId, n: elder?.preferredName ?? "Amma", p: pronounsFor(elder ? elder.gender : "female") }}>{children}</Ctx.Provider>;
}

export const useElder = () => useContext(Ctx);
