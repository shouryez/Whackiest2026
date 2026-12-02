"use client";
/**
 * "Ask about Amma": a chat panel on every app page. Answers come from her calls, check-ins, medicines,
 * readings, watch, alerts and errands (POST /api/elders/:id/chat). It respects what she chose to share,
 * says when the data doesn't cover a question, and never diagnoses.
 */
import { ArrowUp, MessageCircleHeart, RotateCcw, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AmmaPortrait } from "@/components/AmmaPortrait";
import { cx } from "@/components/ui";
import { post } from "@/lib/api";
import { useElder } from "@/lib/elder";

type Turn = { role: "user" | "assistant"; content: string; source?: "ai" | "rules" };

const key = (elderId: string) => `k-ask-${elderId}`;
const load = (elderId: string): Turn[] => { try { return JSON.parse(sessionStorage.getItem(key(elderId)) ?? "[]"); } catch { return []; } };
const save = (elderId: string, t: Turn[]) => { try { sessionStorage.setItem(key(elderId), JSON.stringify(t.slice(-30))); } catch { /* private mode */ } };

/** Plain text with light formatting: "- " bullets and **bold**. */
function Reply({ text }: { text: string }) {
  return (
    <div className="space-y-1.5">
      {text.split(/\n+/).filter((l) => l.trim()).map((line, i) => {
        const bullet = /^\s*[-•*]\s+/.test(line);
        const parts = line.replace(/^\s*[-•*]\s+/, "").split(/\*\*(.+?)\*\*/g);
        const body = parts.map((p, j) => (j % 2 ? <b key={j} className="font-semibold">{p}</b> : p));
        return bullet
          ? <p key={i} className="flex gap-2"><span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-saffron" /><span>{body}</span></p>
          : <p key={i}>{body}</p>;
      })}
    </div>
  );
}

export function AskChat() {
  const { elderId, n } = useElder();
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { if (elderId) setTurns(load(elderId)); }, [elderId]);
  useEffect(() => { if (elderId) save(elderId, turns); }, [elderId, turns]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }); }, [turns, busy]);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const suggestions = [
    `How was ${n} this week?`,
    `Is ${n} taking medicines on time?`,
    `How have ${n}'s mood and sleep been?`,
    `What should I talk to ${n} about today?`,
    "Anything I should be worried about?",
  ];

  const ask = async (q: string) => {
    const question = q.trim();
    if (!question || busy || !elderId) return;
    const next: Turn[] = [...turns, { role: "user", content: question }];
    setTurns(next); setText(""); setBusy(true); setErr(null);
    try {
      const r = await post<{ reply: string; source: "ai" | "rules" }>(`/elders/${elderId}/chat`, { messages: next.map(({ role, content }) => ({ role, content })) });
      setTurns([...next, { role: "assistant", content: r.reply, source: r.source }]);
    } catch (e) {
      setErr((e as Error).message || "Couldn't reach KaiseHo. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* launcher */}
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? "Close chat" : `Ask about ${n}`}
        className={cx("fixed right-5 bottom-5 z-40 flex h-14 items-center gap-2.5 rounded-full bg-saffron pr-5 pl-4 text-[14px] font-semibold text-on-saffron shadow-[0_18px_40px_-14px_rgba(242,103,31,.75)] transition hover:-translate-y-0.5 hover:brightness-105", open && "pointer-events-none translate-y-2 opacity-0")}
      >
        <MessageCircleHeart className="size-5" />Ask about {n}
      </button>

      {/* panel */}
      <section
        aria-hidden={!open}
        className={cx("fixed right-3 bottom-3 z-50 flex h-[min(640px,calc(100vh-24px))] w-[min(420px,calc(100vw-24px))] origin-bottom-right flex-col overflow-hidden rounded-[28px] border border-sand bg-[var(--k-hcard-bg,#fff)] shadow-[0_30px_80px_-30px_rgba(20,30,45,.55)] transition duration-300",
          open ? "scale-100 opacity-100" : "pointer-events-none scale-95 opacity-0")}
      >
        <header className="flex items-center gap-3 border-b border-sand px-4 py-3">
          <div className="size-11 shrink-0 overflow-hidden rounded-full ring-2 ring-saffron/30">
            <AmmaPortrait live={false} ring="grey" round label={false} zoom={1.6} elderId={elderId} className="!aspect-square h-full w-full" />
          </div>
          <div className="min-w-0 flex-1 leading-tight">
            <p className="text-[15px] font-semibold tracking-[-0.01em]">Ask about {n}</p>
            <p className="truncate text-[11.5px] text-muted">From {n}&apos;s calls, check-ins, medicines and readings</p>
          </div>
          {turns.length > 0 && (
            <button onClick={() => { setTurns([]); setErr(null); }} aria-label="New conversation" title="New conversation" className="grid size-9 place-items-center rounded-full text-muted hover:bg-ink/[0.06] hover:text-ink"><RotateCcw className="size-4" /></button>
          )}
          <button onClick={() => setOpen(false)} aria-label="Close" className="grid size-9 place-items-center rounded-full text-muted hover:bg-ink/[0.06] hover:text-ink"><X className="size-4.5" /></button>
        </header>

        <div ref={list} className="scrollbar-thin flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {turns.length === 0 && (
            <div className="pt-2">
              <div className="rounded-[20px] bg-saffron-soft px-4 py-3.5 text-[13.5px] leading-relaxed">
                <p className="flex items-center gap-1.5 font-semibold"><Sparkles className="size-4 text-saffron" />Hi! Ask me anything about {n}.</p>
                <p className="mt-1 text-muted">I answer from {n}&apos;s daily calls, mood, sleep, medicines, readings and watch, only what {n} agreed to share. I never diagnose.</p>
              </div>
              <p className="mt-4 mb-2 text-[11.5px] font-medium text-muted">Try asking</p>
              <div className="flex flex-col items-start gap-2">
                {suggestions.map((s) => (
                  <button key={s} onClick={() => ask(s)} className="rounded-full border border-sand bg-paper px-3.5 py-2 text-left text-[13px] transition hover:border-saffron/50 hover:bg-saffron-soft">{s}</button>
                ))}
              </div>
            </div>
          )}

          {turns.map((t, i) => t.role === "user" ? (
            <div key={i} className="flex justify-end">
              <p className="max-w-[85%] rounded-[18px] rounded-br-[6px] bg-ink px-3.5 py-2.5 text-[14px] leading-snug text-[var(--k-bg,#fff)]">{t.content}</p>
            </div>
          ) : (
            <div key={i} className="flex justify-start">
              <div className="max-w-[92%] rounded-[18px] rounded-bl-[6px] border border-sand bg-paper px-3.5 py-2.5 text-[14px] leading-relaxed">
                <Reply text={t.content} />
                {t.source === "rules" && <p className="mt-2 text-[11px] text-muted">Quick summary (AI unavailable right now)</p>}
              </div>
            </div>
          ))}

          {busy && (
            <div className="flex justify-start">
              <div className="flex items-center gap-1.5 rounded-[18px] rounded-bl-[6px] border border-sand bg-paper px-4 py-3.5" aria-label="Thinking">
                {[0, 1, 2].map((d) => <span key={d} className="size-2 animate-bounce rounded-full bg-saffron/70" style={{ animationDelay: `${d * 0.15}s` }} />)}
              </div>
            </div>
          )}
          {err && <p className="rounded-[14px] bg-danger-soft px-3 py-2 text-[12.5px] text-danger">{err}</p>}
        </div>

        <form onSubmit={(e) => { e.preventDefault(); void ask(text); }} className="border-t border-sand p-3">
          <div className="flex items-end gap-2 rounded-[20px] border border-sand bg-paper px-3 py-2 focus-within:border-saffron/60">
            <textarea
              ref={input} value={text} rows={1} maxLength={1500}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(text); } }}
              placeholder={`Ask about ${n}…`}
              className="max-h-28 min-h-[24px] flex-1 resize-none bg-transparent py-1 text-[14px] !outline-none focus:!outline-none focus-visible:!outline-none focus:ring-0 placeholder:text-faint"
            />
            <button type="submit" disabled={busy || !text.trim()} aria-label="Send" className="grid size-9 shrink-0 place-items-center rounded-full bg-saffron text-on-saffron transition disabled:opacity-40"><ArrowUp className="size-4.5" /></button>
          </div>
          <p className="mt-1.5 px-1 text-[10.5px] text-faint">Answers come from KaiseHo&apos;s records. For medical decisions, ask {n}&apos;s doctor.</p>
        </form>
      </section>
    </>
  );
}
