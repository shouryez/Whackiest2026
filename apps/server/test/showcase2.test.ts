import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../src/env";
import { addDays, localDate, newId, nowIso } from "../src/engine/ids";
import { emit } from "../src/engine/events";
import { handleFamilyMcp } from "../src/mcp/familyServer";
import { endAdmission, claimShift, startAdmission } from "../src/packs/kaiseho/admission";
import { onEvent, resetTickers, tickerOf } from "../src/packs/kaiseho/callTicker";
import { castVote, startDecision } from "../src/packs/kaiseho/decisions";
import { demoRunning, playDay, playEmergencyDrill } from "../src/packs/kaiseho/demoDay";
import { initJobs } from "../src/packs/kaiseho/jobs";
import { km, nearbyLine, parseOverpass } from "../src/packs/kaiseho/nearby";
import { compareStrip } from "../src/packs/kaiseho/pillCheck";
import { podcastScript } from "../src/packs/kaiseho/podcast";
import { checkRepeats, findRepeats, fingerprint } from "../src/packs/kaiseho/repeats";
import { buildRideLinks, pickupTime } from "../src/packs/kaiseho/rides";
import { radarFor, radarNote, recordSighting } from "../src/packs/kaiseho/scamRadar";
import { DEMO, seedDemo } from "../src/packs/kaiseho/seed";
import { runSuggestion, suggestionsFor } from "../src/packs/kaiseho/suggestions";
import { planFor, ruleIntent, whenToIso } from "../src/packs/kaiseho/tgAssistant";
import { resetTraceRecorder, startTraceRecorder, tracesFlushed } from "../src/packs/kaiseho/traces";
import { airQuality } from "../src/engine/weather";
import { htmlToWhatsApp, sendWhatsApp } from "../src/engine/notify/whatsapp";
import { verifyInitData } from "../src/routes/tgapp";
import { getRepo } from "../src/repo";

/** End-to-end checks for the showcase features: every flow through its real entry point. */
const repo = getRepo();
const elder = async () => (await repo.getElder(DEMO.elderId))!;
const e2 = env as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};
const setEnv = (k: string, v: unknown) => { if (!(k in saved)) saved[k] = e2[k]; e2[k] = v; };
const until = async (fn: () => Promise<boolean> | boolean, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 60)); } return false; };

/** A fake Telegram/Twilio/network: records calls, answers like the real APIs. */
let calls: { url: string; body: string }[] = [];
let msgId = 100;
function fakeNet() {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url: String(url), body });
    if (String(url).includes("api.telegram.org")) return new Response(JSON.stringify({ ok: true, result: { message_id: ++msgId } }), { status: 200 });
    return new Response("{}", { status: 200 });
  }));
}

beforeEach(async () => {
  process.env.ERRAND_ANYTIME = "true";
  await initJobs();
  await seedDemo({ resetEvents: true });
  resetTraceRecorder(); startTraceRecorder();
  resetTickers();
});
afterEach(() => { vi.unstubAllGlobals(); for (const [k, v] of Object.entries(saved)) e2[k] = v; for (const k of Object.keys(saved)) delete saved[k]; });

describe("Telegram live call ticker", () => {
  it("one message on Ravi's phone, edited in place as the call goes, closed at the end", async () => {
    setEnv("TELEGRAM_BOT_TOKEN", "test-token");
    fakeNet();
    const ravi = (await repo.listMembers(DEMO.familyId)).find((m) => m.role === "primary")!;
    await repo.putMember({ ...ravi, telegramChatId: "111" });
    const ev = (type: string, payload: Record<string, unknown>) => ({ id: 1, ts: nowIso(), familyId: DEMO.familyId, elderId: DEMO.elderId, type, payload }) as Parameters<typeof onEvent>[0];
    await onEvent(ev("call.ringing", { callId: "c1", reason: "daily" }));
    expect(calls.filter((c) => c.url.endsWith("/sendMessage"))).toHaveLength(1);
    await onEvent(ev("call.in_progress", { callId: "c1" }));
    await onEvent(ev("tool.called", { tool: "log_medication", label: "💊 Logged Metformin (morning): taken ✓" }));
    await onEvent(ev("tool.called", { tool: "speech", label: "🗣️ hello" })); // speech is never shown
    await onEvent(ev("agent.switched", { agents: ["Saathi", "Sehat Didi"], label: "🔀 Agents on this call: Saathi → Sehat Didi" }));
    expect(tickerOf(DEMO.elderId)!.lines).toEqual(["💊 Logged Metformin (morning): taken ✓", "🔀 Agents on this call: Saathi → Sehat Didi"]);
    await onEvent(ev("call.ended", { callId: "c1", status: "completed", durationSec: 148 }));
    const edits = calls.filter((c) => c.url.endsWith("/editMessageText"));
    expect(edits.at(-1)!.body).toMatch(/Call with Amma ended.*2:28 long/s);
    expect(edits.at(-1)!.body).toMatch(/Logged Metformin/);
  });
});

describe("Suggestions engine", () => {
  it("mines her data into ranked, explained suggestions, and runs one through the normal tools", async () => {
    const list = await suggestionsFor(await elder());
    expect(list.length).toBeGreaterThan(0);
    expect(list.map((s) => s.priority)).toEqual([...list.map((s) => s.priority)].sort((a, b) => b - a));
    expect(list.find((s) => s.id === "circle")).toMatchObject({ category: "social" });
    const refill = list.find((s) => s.id.startsWith("refill-"));
    expect(refill?.action && "tool" in refill.action ? refill.action.tool : undefined).toBe("run_errand");
    const r = await runSuggestion(await elder(), refill!.id, "family:mem_ravi");
    expect(r.ok).toBe(true);
    expect((await repo.listErrands(DEMO.elderId)).some((e) => e.kind === "chemist" && e.createdAt > addDays(localDate("Asia/Kolkata"), -1))).toBe(true);
    // Audited like everything else.
    expect((await repo.listAudit(DEMO.elderId)).some((a) => a.tool === "run_errand" && a.actor === "family:mem_ravi")).toBe(true);
  });
});

describe("Advanced MCP (family door)", () => {
  const rpc = (method: string, params: Record<string, unknown> = {}) => handleFamilyMcp(new Request("http://x/mcp/family", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), { familyId: DEMO.familyId, memberId: "mem_ravi", name: "Ravi" }).then((r) => r.json() as Promise<{ result: Record<string, unknown> }>);

  it("lists resources per parent, ready-made prompts, and the chart app", async () => {
    const res = await rpc("resources/list");
    const uris = (res.result.resources as { uri: string }[]).map((r) => r.uri);
    expect(uris).toEqual(expect.arrayContaining(["kaiseho://eld_lakshmi/today", "kaiseho://eld_lakshmi/suggestions", "ui://kaiseho/trends-chart.html"]));
    const read = await rpc("resources/read", { uri: "kaiseho://eld_lakshmi/doctor-brief" });
    expect(JSON.stringify(read.result)).toMatch(/questionsForDoctor/);
    const prompts = (await rpc("prompts/list")).result.prompts as { name: string }[];
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(["weekly_family_review", "prepare_doctor_visit", "plan_the_week", "what_should_we_do"]));
    const chart = await rpc("tools/call", { name: "show_trends_chart", arguments: {} });
    expect((chart.result.structuredContent as { days: unknown[] }).days).toHaveLength(14);
    const tools = (await rpc("tools/list")).result.tools as { name: string; _meta?: { ui?: { resourceUri?: string } } }[];
    expect(tools.find((t) => t.name === "show_trends_chart")?._meta?.ui?.resourceUri).toBe("ui://kaiseho/trends-chart.html");
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["get_suggestions", "run_suggestion", "get_nearby_help", "set_hospital_mode"]));
  });
});

describe("Telegram assistant", () => {
  it("turns plain language into one safe action", async () => {
    expect(ruleIntent("how was amma today?").intent).toBe("ask");
    expect(ruleIntent("remind her at 6 to call the plumber")).toMatchObject({ intent: "set_reminder", when: "6" });
    expect(ruleIntent("move amma's doctor appointment to monday morning")).toMatchObject({ intent: "change_appointment", action: "reschedule", preferred: "monday morning" });
    expect(ruleIntent("book an uber for her").intent).toBe("book_ride");
    expect(ruleIntent("order a gas cylinder").intent).toBe("run_errand");
    expect(ruleIntent("I'll visit on Sunday").intent).toBe("tell");
    expect(whenToIso(await elder(), "6", new Date(`${localDate("Asia/Kolkata")}T09:00:00+05:30`))).toMatch(/T18:00$/);
    const plan = await planFor(await elder(), { intent: "set_reminder", reminder_text: "call the plumber", when: "6 pm" }, "Ravi");
    expect(plan).toMatchObject({ tool: "set_reminder_for_elder" });
    expect(await planFor(await elder(), { intent: "change_appointment", action: "cancel" }, "Ravi")).toMatchObject({ error: expect.stringMatching(/no upcoming/) });
  });

  it("the Mini App trusts only Telegram-signed data", () => {
    const token = "123:ABC";
    const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 111, first_name: "Ravi" }) });
    const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
    const hash = createHmac("sha256", createHmac("sha256", "WebAppData").update(token).digest()).update(check).digest("hex");
    params.set("hash", hash);
    expect(verifyInitData(params.toString(), token)).toEqual({ userId: "111", name: "Ravi" });
    params.set("hash", "0".repeat(64));
    expect(verifyInitData(params.toString(), token)).toBeNull();
  });

  it("sibling votes: the majority decides, everyone's copy shows the tally", async () => {
    const a = await startDecision(await elder(), "Ravi", "Should we book the cardiologist?");
    expect((await castVote(a.alertId, "Ravi", "y"))!.decided).toBeUndefined();
    expect((await castVote(a.alertId, "Priya", "y"))!.decided).toBe("yes");
    expect(await castVote(a.alertId, "Priya", "n")).toBeNull(); // closed
  });
});

describe("Rides, nearby help, air quality, WhatsApp", () => {
  it("Uber/Ola links open with her home and the clinic filled in", () => {
    const l = buildRideLinks({ lat: 12.2958, lon: 76.6394 }, { lat: 12.3134, lon: 76.6469, name: "Rao Clinic, Mysuru", address: "Kalidasa Road" });
    expect(decodeURIComponent(l.uber)).toMatch(/pickup\[latitude\]=12.2958.*dropoff\[latitude\]=12.3134.*dropoff\[nickname\]=Rao Clinic, Mysuru/);
    expect(l.ola).toMatch(/drop_lat=12.3134/);
    expect(pickupTime("2026-12-03T10:30")).toBe("09:45");
  });

  it("nearest hospital first (emergency departments ahead), pharmacies listed", () => {
    const h = parseOverpass({ lat: 12.2958, lon: 76.6394 }, [
      { lat: 12.30, lon: 76.64, tags: { amenity: "clinic", name: "Small Clinic" } },
      { lat: 12.31, lon: 76.65, tags: { amenity: "hospital", name: "JSS Hospital", emergency: "yes" } },
      { lat: 12.296, lon: 76.640, tags: { amenity: "pharmacy", name: "Apollo Pharmacy" } },
      { lat: 12.3, lon: 76.6, tags: { amenity: "hospital" } }, // no name: skipped
    ]);
    expect(h.hospitals[0].name).toBe("JSS Hospital");
    expect(h.pharmacies[0].name).toBe("Apollo Pharmacy");
    expect(nearbyLine(h)).toMatch(/Nearest hospital: JSS Hospital \(\d+(\.\d)? km, emergency department\)/);
    expect(km({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(111.2, 0);
  });

  it("air quality only speaks up when it's unhealthy", async () => {
    const fake = (aqi: number) => (async () => new Response(JSON.stringify({ current: { us_aqi: aqi, pm2_5: 80 } }))) as unknown as typeof fetch;
    expect((await airQuality(12, 76, fake(180)))!.note).toMatch(/unhealthy today \(AQI 180\).*indoors/);
    expect((await airQuality(12, 76, fake(40)))!.note).toBe("");
  });

  it("WhatsApp gets the same alert as plain text (only when configured)", async () => {
    expect(htmlToWhatsApp("<b>Amma</b> had a <i>fall</i> &amp; is ok")).toBe("*Amma* had a _fall_ & is ok");
    expect(await sendWhatsApp("+919800000000", "hi")).toBe(false); // not configured
    setEnv("TWILIO_WHATSAPP_FROM", "whatsapp:+14155238886"); setEnv("TWILIO_ACCOUNT_SID", "AC1"); setEnv("TWILIO_AUTH_TOKEN", "t");
    const seen: string[] = [];
    const ok = await sendWhatsApp("+919800000000", "<b>Hi</b>", (async (_u: string, i?: RequestInit) => { seen.push(String(i?.body)); return new Response("{}", { status: 201 }); }) as unknown as typeof fetch);
    expect(ok).toBe(true);
    expect(decodeURIComponent(seen[0]).replace(/\+/g, " ")).toMatch(/To=whatsapp: 919800000000|To=whatsapp:\s?\+?919800000000/);
  });
});

describe("Innovations", () => {
  it("community scam radar: one parent's scam call warns another parent in the same city", async () => {
    const amma = await elder();
    const other = { ...amma, elderId: "eld_neighbour_test", name: "Saroja", preferredName: "Saroja", familyId: "fam_other" };
    await repo.putElder(other);
    await repo.putMember({ familyId: "fam_other", memberId: "mem_other", name: "Kiran", relation: "son", role: "primary", alertLevels: ["info", "watch", "urgent", "emergency"], language: "en" });
    const r = await recordSighting(amma, "electricity_cut");
    expect(r).toMatchObject({ recorded: true, warned: 1 });
    expect(await radarNote(other)).toMatch(/power will be cut tonight.*going around in Mysuru/);
    expect(await radarNote(amma)).toBe("none"); // her own report isn't echoed back to her
    expect((await radarFor(other)).local[0]).toMatchObject({ pattern: "electricity_cut", reports: 1 });
    const warned = (await repo.listAlerts("fam_other")).find((a) => (a.data as { radar?: boolean }).radar);
    expect(warned?.body).not.toMatch(/Lakshmi|Amma/); // nothing about the other family
  });

  it("repeated-story detector keeps only hashes and flags the same story in 3 calls", async () => {
    const story = "When I was young my father took us to Lakshmi talkies to see Kasturi Nivasa with groundnuts";
    const fp = fingerprint(story)!;
    expect(JSON.stringify(fp)).not.toMatch(/groundnuts/);
    expect(findRepeats([fp], [{ callId: "a", fingerprints: [fp] }]).across[0].calls).toBe(2);
    const e = await elder();
    for (const id of ["c_r1", "c_r2"]) await repo.putCall({ elderId: e.elderId, callId: id, reason: "daily", status: "completed", attempt: 1, startedAt: nowIso(), fingerprints: [fp] } as never);
    const call = { elderId: e.elderId, callId: "c_r3", reason: "daily", status: "completed", attempt: 1, startedAt: nowIso() };
    const r = await checkRepeats(e, call as never, [{ callId: "c_r3", elderId: e.elderId, idx: 0, role: "elder", text: story, purgeAt: nowIso() }]);
    expect(r.alerted).toBe(true);
    expect((await repo.listAlerts(DEMO.familyId)).find((a) => (a.data as { repeats?: boolean }).repeats)?.title).toMatch(/repeated a story/);
  });

  it("hospital mode pauses calls, shares shifts, and discharge restarts with a welcome-home check", async () => {
    let e = await startAdmission(await elder(), { hospital: "JSS Hospital", reason: "knee surgery", byName: "Ravi" });
    expect(e.admission).toMatchObject({ active: true, hospital: "JSS Hospital" });
    const today = localDate(e.tz).replace(/-/g, "");
    expect(await claimShift(e, today, "night", "Priya")).toBe(true);
    expect(await claimShift(e, today, "night", "Ravi")).toBe(false); // already taken
    e = await endAdmission((await repo.getElder(DEMO.elderId))!, "Ravi");
    expect(e.admission?.active).toBe(false);
    expect((await repo.listMemories(DEMO.elderId)).some((m) => /came home from JSS Hospital/.test(m.text) && m.followUpAfter === addDays(localDate(e.tz), 1))).toBe(true);
  });

  it("pill-strip check compares the strip with her list", () => {
    const meds = [{ name: "Metformin", dose: "500 mg" }];
    expect(compareStrip(meds, { readable: true, names: ["Glycomet (Metformin)"], strength: "500 mg" }, "Amma").verdict).toBe("match");
    expect(compareStrip(meds, { readable: true, names: ["Metformin"], strength: "1000 mg" }, "Amma").verdict).toBe("strength_differs");
    expect(compareStrip(meds, { readable: true, names: ["Amlodipine"], strength: "5 mg" }, "Amma").message).toMatch(/NOT on Amma's medicine list/);
    expect(compareStrip(meds, { readable: false }, "Amma").verdict).toBe("unreadable");
  });

  it("the family podcast script uses only her shared week", async () => {
    const lines = await podcastScript(await elder());
    expect(lines[0].text).toMatch(/This week with Amma/);
    expect(new Set(lines.map((l) => l.speaker))).toEqual(new Set(["A", "B"]));
  });
});

describe("Stage demos", () => {
  it("a safe emergency drill produces a full timeline without ringing anyone", async () => {
    const { alertId } = await playEmergencyDrill(await elder(), { pauseMs: 40 });
    expect(await until(() => demoRunning() === null)).toBe(true);
    await tracesFlushed();
    const t = (await repo.getTrace(DEMO.elderId, alertId))!;
    expect(t.steps.map((s) => s.type)).toEqual(expect.arrayContaining(["alert.created", "briefing.calling", "alert.acked", "bridge.updated"]));
    expect(t.steps.find((s) => s.type === "briefing.calling")?.label).toMatch(/simulated/);
  }, 30000);

  it("'A day in 3 minutes' plays every scene through the real pipeline", async () => {
    const labels: string[] = [];
    const { bus } = await import("../src/engine/events");
    const on = (ev: { type: string; payload: Record<string, unknown> }) => { if (ev.payload.tool === "scene") labels.push(String(ev.payload.label)); };
    bus.on("event", on);
    await playDay(await elder(), { pauseMs: 30 });
    expect(await until(() => demoRunning() === null, 40000)).toBe(true);
    bus.off("event", on);
    expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/Daily check-in/), expect.stringMatching(/suspicious call/), expect.stringMatching(/watch/), expect.stringMatching(/four calls/), expect.stringMatching(/evening note/)]));
    expect((await repo.listAlerts(DEMO.familyId)).some((a) => a.type === "scam")).toBe(true);
    expect((await repo.listCalls(DEMO.elderId)).filter((c) => c.mode === "simulated").length).toBeGreaterThanOrEqual(4);
    emit("demo.reset", DEMO.familyId, {});
    void newId;
  }, 60000);
});
