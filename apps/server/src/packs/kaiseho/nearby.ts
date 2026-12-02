import type { Elder } from "@kaiseho/shared";

/**
 * Nearest help: hospitals and pharmacies around her home, from OpenStreetMap (Overpass API, free, no
 * key; only her approximate coordinates are sent, never her name). Used in emergencies: the Telegram
 * alert and the family's briefing call say "nearest hospital: JSS Hospital, 2.1 km", with a map link.
 * Cached for a week per location.
 */
export interface Place { name: string; kind: "hospital" | "clinic" | "pharmacy"; km: number; lat: number; lon: number; phone?: string; emergency?: boolean; map: string }
export interface NearbyHelp { hospitals: Place[]; pharmacies: Place[]; at: string }

const cache = new Map<string, { at: number; v: NearbyHelp }>();
const WEEK = 7 * 86400_000;

export function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371, toR = (d: number) => (d * Math.PI) / 180;
  const dLat = toR(b.lat - a.lat), dLon = toR(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 10) / 10;
}

type OsmEl = { lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> };

export function parseOverpass(home: { lat: number; lon: number }, els: OsmEl[]): NearbyHelp {
  const places = els.map((e): Place | null => {
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    const t = e.tags ?? {};
    if (lat === undefined || lon === undefined || !t.name) return null;
    const kind = (t.amenity === "pharmacy" ? "pharmacy" : t.amenity === "clinic" ? "clinic" : "hospital") as Place["kind"];
    return { name: t.name, kind, km: km(home, { lat, lon }), lat, lon, phone: t.phone ?? t["contact:phone"], emergency: t.emergency === "yes", map: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}` };
  }).filter((p): p is Place => p !== null);
  const byDist = (a: Place, b: Place) => (b.emergency ? 1 : 0) - (a.emergency ? 1 : 0) || a.km - b.km;
  return {
    hospitals: places.filter((p) => p.kind !== "pharmacy").sort((a, b) => a.km - b.km).slice(0, 8).sort(byDist).slice(0, 3),
    pharmacies: places.filter((p) => p.kind === "pharmacy").sort((a, b) => a.km - b.km).slice(0, 3),
    at: new Date().toISOString(),
  };
}

export async function nearbyHelp(elder: Pick<Elder, "lat" | "lon">, fetcher?: typeof fetch): Promise<NearbyHelp | null> {
  if (typeof elder.lat !== "number" || typeof elder.lon !== "number") return null;
  if (process.env.VITEST && !fetcher) return null; // tests never touch the network
  const key = `${elder.lat.toFixed(3)},${elder.lon.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < WEEK) return hit.v;
  const q = `[out:json][timeout:10];(nwr["amenity"~"hospital|clinic"](around:4000,${elder.lat},${elder.lon});nwr["amenity"="pharmacy"](around:2000,${elder.lat},${elder.lon}););out center 60;`;
  const viaNominatim = async (): Promise<NearbyHelp | null> => {
    // Fallback: Nominatim search inside a ~4 km box (Overpass refuses some cloud IPs). 1 request/second policy.
    const d = 0.036;
    const box = `${elder.lon! - d},${elder.lat! + d},${elder.lon! + d},${elder.lat! - d}`;
    const els: OsmEl[] = [];
    for (const [q, amenity] of [["hospital", "hospital"], ["pharmacy", "pharmacy"]] as const) {
      const r = await (fetcher ?? fetch)(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=10&bounded=1&q=${q}&viewbox=${box}`, { headers: { "User-Agent": "KaiseHo/1.0 (elder-care app)", "Accept-Language": "en" }, signal: AbortSignal.timeout(10000) });
      if (r.ok) for (const p of (await r.json()) as { lat: string; lon: string; name?: string; type?: string; display_name?: string }[]) els.push({ lat: Number(p.lat), lon: Number(p.lon), tags: { amenity: p.type === "clinic" || p.type === "doctors" ? "clinic" : amenity, name: p.name || (p.display_name ?? "").split(",")[0] } });
      if (!fetcher) await new Promise((res) => setTimeout(res, 1100));
    }
    if (!els.length) return null;
    const v = parseOverpass({ lat: elder.lat!, lon: elder.lon! }, els);
    cache.set(key, { at: Date.now(), v });
    return v;
  };
  try {
    const r = await (fetcher ?? fetch)("https://overpass-api.de/api/interpreter", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "KaiseHo/1.0 (elder-care app)" }, body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(12000) });
    if (!r.ok) return (await viaNominatim().catch(() => null)) ?? hit?.v ?? null;
    const j = (await r.json()) as { elements?: OsmEl[] };
    const v = parseOverpass({ lat: elder.lat, lon: elder.lon }, j.elements ?? []);
    cache.set(key, { at: Date.now(), v });
    return v;
  } catch {
    return (await viaNominatim().catch(() => null)) ?? hit?.v ?? null;
  }
}

/** "Nearest hospital: JSS Hospital (2.1 km, 24×7 emergency)" for alerts and briefings. */
export function nearbyLine(h: NearbyHelp | null): string | undefined {
  const top = h?.hospitals[0];
  if (!top) return undefined;
  return `Nearest hospital: ${top.name} (${top.km} km${top.emergency ? ", emergency department" : ""}${top.phone ? `, ${top.phone}` : ""})`;
}
