import type { Appointment, Elder } from "@kaiseho/shared";
import { localDate } from "../../engine/ids";
import { sendTelegramMsg, type InlineButton } from "../../engine/notify/telegram";
import { getRepo } from "../../repo";

/**
 * Rides to the doctor without a phone call: Uber and Ola deep links that open the app with pickup =
 * her home and drop = the clinic already filled in (a family member taps "Book"). Fully automatic
 * pre-booking needs Uber's partner-only APIs, so KaiseHo prepares everything up to that tap, and
 * reminds the family 45 minutes before pick-up. Her saved local auto (an errand) stays as a fallback.
 *
 * The clinic's location is looked up once on OpenStreetMap (only the clinic's name and city are
 * sent, never anything about her) and saved on the clinic.
 */
export interface RideLinks { pickup: string; uber: string; ola?: string; maps: string; clinic: string; hasDrop: boolean }

const UA = "KaiseHo/1.0 (elder-care app; contact via the app)";
const geoCache = new Map<string, { lat: number; lon: number } | null>();

export async function geocode(q: string, fetcher?: typeof fetch): Promise<{ lat: number; lon: number } | null> {
  if (!fetcher && process.env.VITEST) return null; // tests never call the internet
  const key = q.toLowerCase().trim();
  if (geoCache.has(key)) return geoCache.get(key)!;
  try {
    const r = await (fetcher ?? fetch)(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(q)}`, { headers: { "User-Agent": UA, "Accept-Language": "en" }, signal: AbortSignal.timeout(6000) });
    const j = (await r.json()) as { lat: string; lon: string }[];
    const hit = j[0] ? { lat: Number(j[0].lat), lon: Number(j[0].lon) } : null;
    geoCache.set(key, hit);
    return hit;
  } catch {
    return null;
  }
}

/** The clinic's coordinates: saved, or looked up once and saved. */
async function clinicPlace(elder: Elder, clinicId: string): Promise<{ lat?: number; lon?: number; name: string; address: string } | undefined> {
  const c = elder.clinics?.find((x) => x.clinicId === clinicId);
  if (!c) return undefined;
  const address = c.address ?? `${c.name}, ${elder.city ?? ""}`.trim();
  if (typeof c.lat === "number" && typeof c.lon === "number") return { lat: c.lat, lon: c.lon, name: c.name, address };
  const hit = (await geocode(c.address ? `${c.address}` : `${c.name}, ${elder.city}`)) ?? (elder.city ? await geocode(`${c.name.split(",")[0]} ${elder.city}`) : null);
  if (hit) {
    c.lat = hit.lat; c.lon = hit.lon;
    await getRepo().putElder(elder);
    return { ...hit, name: c.name, address };
  }
  return { name: c.name, address };
}

const q = (o: Record<string, string | number | undefined>) => Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");

export function buildRideLinks(from: { lat: number; lon: number }, to: { lat?: number; lon?: number; name: string; address: string }): Omit<RideLinks, "pickup"> {
  const hasDrop = typeof to.lat === "number" && typeof to.lon === "number";
  const uber = `https://m.uber.com/ul/?${q({
    action: "setPickup", "pickup[latitude]": from.lat, "pickup[longitude]": from.lon, "pickup[nickname]": "Home",
    "dropoff[latitude]": to.lat, "dropoff[longitude]": to.lon, "dropoff[nickname]": to.name, "dropoff[formatted_address]": to.address,
  })}`;
  const ola = hasDrop ? `https://book.olacabs.com/?${q({ serviceType: "p2p", lat: from.lat, lng: from.lon, pickup_name: "Home", drop_lat: to.lat, drop_lng: to.lon, drop_name: to.name })}` : undefined;
  const maps = `https://www.google.com/maps/dir/?${q({ api: 1, origin: `${from.lat},${from.lon}`, destination: hasDrop ? `${to.lat},${to.lon}` : to.address, travelmode: "driving" })}`;
  return { uber, ola, maps, clinic: to.name, hasDrop };
}

export function pickupTime(slotLocalIso: string, minutesBefore = 45): string {
  const [h, m] = slotLocalIso.slice(11, 16).split(":").map(Number);
  const t = Math.max(0, h * 60 + m - minutesBefore);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export async function rideLinks(elder: Elder, appt: Appointment): Promise<RideLinks | undefined> {
  if (!appt.slotLocalIso || typeof elder.lat !== "number" || typeof elder.lon !== "number") return undefined;
  const to = await clinicPlace(elder, appt.clinicId);
  if (!to) return undefined;
  return { pickup: pickupTime(appt.slotLocalIso), ...buildRideLinks({ lat: elder.lat, lon: elder.lon }, to) };
}

export function rideButtons(l: RideLinks): InlineButton[][] {
  return [[{ text: "🚕 Uber", url: l.uber }, ...(l.ola ? [{ text: "🚖 Ola", url: l.ola }] : []), { text: "🗺️ Route", url: l.maps }]];
}

/**
 * Every 5 minutes (care watch): 60–40 minutes before a confirmed visit with no booked auto, the primary
 * child gets "time to book the ride" with the one-tap links (once per appointment).
 */
const reminded = new Set<string>();
export async function rideReminders(elder: Elder, now = new Date()): Promise<string[]> {
  const repo = getRepo();
  const today = localDate(elder.tz, now);
  const nowMin = (() => { const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: elder.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now).split(":").map(Number); return h * 60 + m; })();
  const sent: string[] = [];
  for (const a of await repo.listAppointments(elder.elderId)) {
    if (a.status !== "confirmed" || !a.slotLocalIso || a.slotLocalIso.slice(0, 10) !== today || a.ride || reminded.has(a.appointmentId)) continue;
    const [h, m] = a.slotLocalIso.slice(11, 16).split(":").map(Number);
    const until = h * 60 + m - nowMin;
    if (until > 60 || until < 35) continue;
    const links = await rideLinks(elder, a);
    if (!links) continue;
    const primary = (await repo.listMembers(elder.familyId)).find((x) => x.role === "primary");
    const { chatIdFor } = await import("./alerts");
    const chat = primary && chatIdFor(primary);
    reminded.add(a.appointmentId);
    if (!chat) continue;
    await sendTelegramMsg(chat, `🚕 <b>Time to book ${elder.preferredName}'s ride</b>\n${a.doctor}, ${a.clinicName} at ${a.slotLocalIso.slice(11, 16)}. Pick-up from home around <b>${links.pickup}</b>.\nThe app opens with her home and the clinic filled in: just tap Book.${a.details?.arriveBy ? `\nReach by ${a.details.arriveBy}.` : ""}`, rideButtons(links));
    sent.push(a.appointmentId);
  }
  return sent;
}

/** Tests. */
export const resetRides = () => { reminded.clear(); geoCache.clear(); };

