import { env } from "../../env";

/**
 * WhatsApp alerts (optional): many Indian families live on WhatsApp, not Telegram. Uses Twilio's
 * WhatsApp sender (the free sandbox works: each family member sends "join <code>" once to the
 * sandbox number). Off unless TWILIO_WHATSAPP_FROM is set; each member opts in (/whatsapp on).
 * Plain text only (no buttons); Telegram and the dashboard stay the places to tap actions.
 */
export function whatsappReady(): boolean {
  return Boolean(env.TWILIO_WHATSAPP_FROM && env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN);
}

/** Telegram HTML → WhatsApp text (*bold*, _italic_). */
export function htmlToWhatsApp(html: string): string {
  return html
    .replace(/<b>(.*?)<\/b>/gs, "*$1*").replace(/<i>(.*?)<\/i>/gs, "_$1_")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs, "$2 ($1)").replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').slice(0, 1500);
}

export async function sendWhatsApp(toPhone: string, html: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (!whatsappReady() || !/^\+\d{8,15}$/.test(toPhone)) return false;
  const from = env.TWILIO_WHATSAPP_FROM!.startsWith("whatsapp:") ? env.TWILIO_WHATSAPP_FROM! : `whatsapp:${env.TWILIO_WHATSAPP_FROM}`;
  try {
    const r = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ From: from, To: `whatsapp:${toPhone}`, Body: htmlToWhatsApp(html) }).toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.warn("[whatsapp]", r.status, (await r.text()).slice(0, 160));
    return r.ok;
  } catch (err) {
    console.warn("[whatsapp]", (err as Error).message);
    return false;
  }
}
