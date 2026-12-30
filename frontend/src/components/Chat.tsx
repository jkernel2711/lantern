import { useEffect, useRef, useState } from "react";
import { ArrowUp, ArrowUpRight, SlidersHorizontal, Square } from "lucide-react";
import type { Doc, Health, Message } from "../lib/api";
import Answer from "./Answer";
import Hero from "./Hero";

type Opts = { rerank: boolean; rewrite: boolean };

interface Props {
  messages: Message[];
  busy: boolean;
  opts: Opts;
  setOpts: (o: Opts) => void;
  onAsk: (q: string) => void;
  onStop: () => void;
  onCite: (chunkId: string) => void;
  onRegenerate: (botId: string) => void;
  onCopy: () => void;
  onLibrary: () => void;
  docs: Doc[];
  health: Health | null;
}

const short = (t: string) => (t.length > 30 ? t.slice(0, 28).trimEnd() + "…" : t);

/** Suggestions built from the user's actual library, not hard-coded samples. */
function suggestionsFor(docs: Doc[]): { label: string; q: string }[] {
  const out = [{ label: "What's in my library?", q: "What documents do I have?" }];
  docs.slice(0, 2).forEach((d) => out.push({ label: `Summarize ${short(d.title)}`, q: `Summarize ${d.title}` }));
  if (docs.length === 1) out.push({ label: "What are the key ideas?", q: `What are the most important ideas in ${docs[0].title}?` });
  return out; // three at most, so they sit on one line
}

function Switch({ on, onChange, title, hint }: { on: boolean; onChange: (v: boolean) => void; title: string; hint: string }) {
  return (
    <button type="button" onClick={() => onChange(!on)} className="flex w-full items-start gap-3 rounded-xl p-2.5 text-left transition hover:bg-sunken">
      <span className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${on ? "bg-accent" : "bg-line-strong"}`}>
        <span className={`h-4 w-4 rounded-full bg-white shadow transition ${on ? "translate-x-4" : ""}`} />
      </span>
      <span>
        <span className="block text-[13px] font-medium text-ink">{title}</span>
        <span className="block text-[12px] leading-snug text-muted">{hint}</span>
      </span>
    </button>
  );
}

function Composer({ busy, opts, setOpts, onSend, onStop, autoFocus, large }: {
  busy: boolean; opts: Opts; setOpts: (o: Opts) => void; onSend: (q: string) => void; onStop: () => void; autoFocus?: boolean; large?: boolean;
}) {
  const [q, setQ] = useState("");
  const [menu, setMenu] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 200) + "px";
  }, [q]);

  const send = () => {
    if (!q.trim() || busy) return;
    onSend(q.trim());
    setQ("");
  };

  const btn = large ? "h-12 w-12" : "h-10 w-10";
  return (
    <form onSubmit={(e) => { e.preventDefault(); send(); }}
      className={`card relative flex items-end gap-1 transition ${large ? "rounded-[28px] p-2 pl-2.5" : "rounded-[24px] p-1.5 pl-2"}`}>
      <div className="relative">
        <button type="button" onClick={() => setMenu((m) => !m)} title="Search settings" aria-label="Search settings"
          className={`grid ${btn} place-items-center rounded-full transition hover:bg-sunken ${!opts.rerank || !opts.rewrite ? "text-accent" : "text-muted hover:text-ink"}`}>
          <SlidersHorizontal size={17} />
        </button>
        {menu && (
          <>
            <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
            <div className="card rise absolute bottom-full left-0 z-20 mb-2 w-72 rounded-2xl p-1.5">
              <Switch on={opts.rerank} onChange={(v) => setOpts({ ...opts, rerank: v })} title="Rerank results"
                hint="A second model re-reads the top 20 hits and keeps only the best ones." />
              <Switch on={opts.rewrite} onChange={(v) => setOpts({ ...opts, rewrite: v })} title="Understand follow-ups"
                hint="Rewrites “what about its cost?” into a full question before searching." />
            </div>
          </>
        )}
      </div>
      <textarea
        ref={ta}
        value={q}
        rows={1}
        autoFocus={autoFocus}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
        placeholder={large ? "Ask your documents…" : "Ask a follow-up…"}
        className={`max-h-[200px] flex-1 resize-none bg-transparent px-1.5 text-ink outline-none placeholder:text-faint ${large ? "min-h-12 py-3 text-[17px]" : "min-h-10 py-2.5 text-[15.5px]"}`}
      />
      {busy ? (
        <button type="button" onClick={onStop} aria-label="Stop" className={`grid ${btn} shrink-0 place-items-center rounded-full bg-ink text-bg transition hover:opacity-85`}>
          <Square size={13} fill="currentColor" />
        </button>
      ) : (
        <button type="submit" aria-label="Ask" disabled={!q.trim()}
          className={`flame-bg grid ${btn} shrink-0 place-items-center rounded-full transition hover:brightness-110 active:scale-95 disabled:[background:var(--sunken)] disabled:text-faint`}>
          <ArrowUp size={large ? 21 : 19} strokeWidth={2.4} />
        </button>
      )}
    </form>
  );
}

export default function Chat({ messages, busy, opts, setOpts, onAsk, onStop, onCite, onRegenerate, onCopy, onLibrary, docs, health }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = (q: string) => { stick.current = true; onAsk(q); };

  // ------------------------------------------------------------ landing
  if (!messages.length) {
    const n = docs.length;
    const passages = docs.reduce((a, d) => a + d.chunks, 0);
    const model = health?.ollama.chat_model;
    return (
      <Hero docs={docs}>
        <div className="flex w-full max-w-[1100px] flex-1 flex-col items-center justify-center pt-24 pb-8 text-center">
          <h1 className="hero-title">
            <span className="word" style={{ animationDelay: "60ms" }}>Bring</span>{" "}
            <span className="word" style={{ animationDelay: "140ms" }}>your</span>{" "}
            <span className="word" style={{ animationDelay: "220ms" }}>documents</span>
            <br />
            <em className="word flame-text" style={{ animationDelay: "380ms" }}>to light.</em>
          </h1>
          <p className="rise mt-7 max-w-[30rem] text-[16.5px] leading-relaxed text-muted" style={{ animationDelay: "520ms" }}>
            Ask anything about your PDFs and notes. Every answer points to the exact page, and nothing ever leaves this machine.
          </p>

          <div className="rise mt-10 w-full max-w-[680px] text-left" style={{ animationDelay: "640ms" }}>
            <Composer busy={busy} opts={opts} setOpts={setOpts} onSend={send} onStop={onStop} autoFocus large />
          </div>

          <div className="rise mt-5 flex max-w-[760px] flex-wrap justify-center gap-2" style={{ animationDelay: "760ms" }}>
            {n > 0 ? suggestionsFor(docs).map(({ label, q: s }) => (
              <button key={label} onClick={() => send(s)} className="chip">{label}</button>
            )) : (
              <button onClick={onLibrary} className="chip flex items-center gap-1.5">Add your first document <ArrowUpRight size={14} /></button>
            )}
          </div>
        </div>

        <div className="rise eyebrow flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 pb-6 text-faint" style={{ animationDelay: "900ms" }}>
          <span>100% offline</span>
          <span className="text-accent">·</span>
          <span>{n} document{n === 1 ? "" : "s"}</span>
          <span className="text-accent">·</span>
          <span>{passages.toLocaleString()} passages</span>
          {model && <><span className="text-accent">·</span><span>{model}</span></>}
        </div>
      </Hero>
    );
  }

  // ------------------------------------------------------------ conversation
  const turns: { q: Message; a?: Message }[] = [];
  messages.forEach((m) => {
    if (m.role === "user") turns.push({ q: m });
    else if (turns.length) turns[turns.length - 1].a = m;
  });

  return (
    <div className="ambient relative flex h-full flex-col">
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; }}>
        <div className="mx-auto w-full max-w-[740px] px-5 pt-24 pb-10">
          {turns.map(({ q, a }, i) => (
            <section key={q.id} className={`rise ${i ? "mt-16 border-t border-line pt-14" : ""}`}>
              <div className="eyebrow text-accent">Question {String(i + 1).padStart(2, "0")}</div>
              <h2 className="mt-3 font-display text-[clamp(1.75rem,3.4vw,2.5rem)] leading-[1.12] font-[420] text-ink [text-wrap:balance]">{q.content}</h2>
              {a && <Answer m={a} onCite={onCite} onRegenerate={busy ? undefined : () => onRegenerate(a.id)} onCopy={onCopy} />}
            </section>
          ))}
        </div>
      </div>
      <div className="relative shrink-0 px-4 pb-5">
        <div className="pointer-events-none absolute inset-x-0 -top-12 h-12 bg-gradient-to-t from-bg to-transparent" />
        <div className="mx-auto w-full max-w-[740px]">
          <Composer busy={busy} opts={opts} setOpts={setOpts} onSend={send} onStop={onStop} />
        </div>
      </div>
    </div>
  );
}
