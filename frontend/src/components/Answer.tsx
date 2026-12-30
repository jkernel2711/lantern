import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertCircle, BookOpen, Check, ChevronDown, Copy, FileText, Globe, Hash, Library, RotateCcw, Search, Zap } from "lucide-react";
import { sourceLabel, type Message, type Source } from "../lib/api";
import Trace from "./Trace";

function useTicker(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((x) => x + 1), 100);
    return () => clearInterval(t);
  }, [on]);
}

function stageText(m: Message) {
  if (m.mode === "summary") return m.stage === "generate" ? `Summarizing ${m.modeTitle ?? "the document"}` : "Picking passages from across the document";
  if (m.mode === "chat") return "Thinking";
  if (m.mode === "general") return "Not in your library, answering from general knowledge";
  if (m.stage === "rewrite") return "Understanding your follow-up";
  if (m.stage === "generate") return `Reading ${m.retrieval?.sources.length ?? ""} source${m.retrieval?.sources.length === 1 ? "" : "s"}`;
  return "Searching your library";
}

function Working({ m }: { m: Message }) {
  useTicker(!!m.streaming);
  const elapsed = m.startedAt ? (Date.now() - m.startedAt) / 1000 : 0;
  const steps = ["rewrite", "retrieve", "generate"].filter((x) => x !== "rewrite" || m.rewritten || m.stage === "rewrite");
  const idx = Math.max(0, steps.indexOf(m.stage ?? "retrieve"));
  return (
    <div className="mt-6 flex items-center gap-3">
      <div className="flex gap-1">
        {steps.map((x, i) => (
          <span key={x} className={`h-1.5 rounded-full transition-all duration-500 ${i < idx ? "w-4 bg-accent" : i === idx ? "dot-live w-6 bg-accent" : "w-1.5 bg-line-strong"}`} />
        ))}
      </div>
      <span className="shimmer text-[14px] font-medium">{stageText(m)}</span>
      <span className="font-mono text-[12px] text-faint tabular-nums">{elapsed.toFixed(1)}s</span>
    </div>
  );
}

function ModeBadge({ m }: { m: Message }) {
  const map = {
    summary: { icon: BookOpen, text: `Summary · ${m.modeTitle ?? ""}`, cls: "bg-[var(--s1)]/12 text-[var(--s1)]" },
    general: { icon: Globe, text: "Not in your documents · general knowledge", cls: "bg-accent/12 text-accent" },
    library: { icon: Library, text: "From your library index", cls: "bg-[var(--s3)]/12 text-[var(--s3)]" },
  } as const;
  const b = m.mode && m.mode in map ? map[m.mode as keyof typeof map] : null;
  if (!b) return null;
  const Icon = b.icon;
  return (
    <div className={`mt-4 inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium ${b.cls}`}>
      <Icon size={13} className="shrink-0" /> <span className="truncate">{b.text}</span>
      {m.stats?.cached && <span className="flex items-center gap-0.5 opacity-80"><Zap size={11} /> instant</span>}
    </div>
  );
}

function SourceCard({ s, onClick }: { s: Source; onClick: () => void }) {
  return (
    <button onClick={onClick}
      className="group flex w-[232px] shrink-0 flex-col rounded-2xl border border-line bg-surface/80 p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-accent/60 hover:bg-surface">
      <span className="flex items-center gap-2 text-[11.5px] text-muted">
        <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-accent/15 font-mono text-[10.5px] font-semibold text-accent">{s.n}</span>
        <span className="truncate font-medium text-ink-2">{s.title}</span>
      </span>
      {/* the passage itself, so cards from the same document still tell you something */}
      <span className="mt-2.5 line-clamp-3 font-display text-[13.5px] leading-[1.5] text-ink-2 [font-variation-settings:'opsz'_14]">{s.text}</span>
      <span className="mt-auto flex items-center gap-2 pt-3 text-[11px] text-faint">
        {s.kind === "pdf" ? <FileText size={12} /> : <Hash size={12} />}
        <span className="truncate">{sourceLabel(s)}</span>
        {s.rerank != null && (
          <span className="ml-auto font-mono text-[10.5px]" title="How relevant the reranker judged this passage">{Math.round(s.rerank * 100)}% match</span>
        )}
      </span>
    </button>
  );
}

const withCitations = (text: string) =>
  text
    .replace(/\$([^$\n]{1,40})\$/g, "*$1*")
    .replace(/\[(\d{1,2})\](?!\()/g, "[$1](#cite-$1)");

function IconBtn({ title, onClick, children }: { title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} title={title} aria-label={title} className="grid h-8 w-8 place-items-center rounded-full text-muted transition hover:bg-sunken hover:text-ink">
      {children}
    </button>
  );
}

function Answer({ m, onCite, onRegenerate, onCopy }: { m: Message; onCite: (id: string) => void; onRegenerate?: () => void; onCopy: () => void }) {
  const [trace, setTrace] = useState(false);
  const [copied, setCopied] = useState(false);
  const sources = m.retrieval?.sources ?? [];
  const md = useMemo(() => withCitations(m.content), [m.content]);
  const t = m.timings;
  const conf = m.retrieval?.confidence;
  const isRag = m.mode === "rag" || (!m.mode && !!m.retrieval);
  const grounding = !isRag || conf == null ? null : conf > 0.5 ? ["Well grounded", "text-ok"] : conf > 0.05 ? ["Partly grounded", "text-accent"] : ["Weak match", "text-bad"];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.content);
      setCopied(true);
      onCopy();
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };

  return (
    <div>
      <ModeBadge m={m} />
      {m.rewritten && (
        <div className="mt-3 flex items-center gap-1.5 text-[13px] text-muted">
          <Search size={13} className="shrink-0" /> Searched for <span className="truncate italic text-ink-2">“{m.rewritten}”</span>
        </div>
      )}

      {/* sources arrive before the answer: something to read while the CPU reads them */}
      {sources.length > 0 && (
        <div className="-mx-5 mt-5 flex gap-2.5 overflow-x-auto px-5 pb-1">
          {sources.map((s) => <SourceCard key={s.id} s={s} onClick={() => onCite(s.id)} />)}
        </div>
      )}

      {m.streaming && !m.content && <Working m={m} />}

      {m.content && (
        <div className={`answer mt-5 ${m.streaming ? "streaming" : ""}`}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) => {
                if (href?.startsWith("#cite-")) {
                  const n = Number(href.slice(6));
                  const s = sources.find((x) => x.n === n);
                  if (!s) return <sup className="text-faint">[{n}]</sup>;
                  return (
                    <button onClick={() => onCite(s.id)} title={`${s.title} · ${sourceLabel(s)}`}
                      className="relative -top-[0.4em] mx-[1px] inline-grid h-[17px] min-w-[17px] place-items-center rounded-full bg-accent/15 px-1 align-baseline font-mono text-[10px] font-semibold text-accent transition hover:bg-accent hover:text-accent-ink">
                      {n}
                    </button>
                  );
                }
                return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
              },
            }}
          >
            {md}
          </ReactMarkdown>
        </div>
      )}

      {m.error && (
        <div className="mt-5 flex items-start gap-2.5 rounded-2xl bg-bad/10 px-4 py-3 text-[14px] text-bad">
          <AlertCircle size={17} className="mt-0.5 shrink-0" /> {m.error}
        </div>
      )}

      {!m.streaming && (m.content || m.error) && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-muted">
            {grounding && <span className={`font-medium ${grounding[1]}`}>● {grounding[0]}</span>}
            {t?.first_token != null && !m.stats?.cached && <span>{(t.first_token / 1000).toFixed(1)}s to first word</span>}
            {t?.total != null && <span>{(t.total / 1000).toFixed(1)}s total</span>}
            <span className="ml-auto flex items-center">
              {m.content && <IconBtn title="Copy answer" onClick={copy}>{copied ? <Check size={15} className="text-ok" /> : <Copy size={15} />}</IconBtn>}
              {onRegenerate && <IconBtn title="Regenerate" onClick={onRegenerate}><RotateCcw size={15} /></IconBtn>}
              {m.retrieval && (
                <button onClick={() => setTrace((x) => !x)} className="ml-1 flex items-center gap-1 rounded-full px-2.5 py-1 font-medium text-ink-2 transition hover:bg-sunken hover:text-ink">
                  How I found this <ChevronDown size={14} className={`transition ${trace ? "rotate-180" : ""}`} />
                </button>
              )}
            </span>
          </div>
          {trace && m.retrieval && <Trace m={m} onOpen={onCite} />}
        </div>
      )}
    </div>
  );
}

export default memo(Answer);
