import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { sourceLabel, type Message } from "../lib/api";

const fmt = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);

// One validated categorical hue per pipeline stage, in fixed order; every stage is also text-labelled.
const STAGES = [
  { key: "rewrite", label: "Rewrite", hint: "LLM turns a follow-up into a standalone query", color: "var(--s1)" },
  { key: "embed", label: "Embed", hint: "nomic-embed-text via Ollama", color: "var(--s2)" },
  { key: "search", label: "Search", hint: "LanceDB vector + BM25, fused with RRF", color: "var(--s3)" },
  { key: "rerank", label: "Rerank", hint: "MiniLM cross-encoder on CPU", color: "var(--s4)" },
  { key: "compress", label: "Compress", hint: "Keeps only the sentences that answer the question", color: "var(--s5)" },
  { key: "prefill", label: "Reading", hint: "LLM reads the sources (prompt prefill), the CPU bottleneck", color: "var(--s6)" },
  { key: "decode", label: "Writing", hint: "Token generation", color: "var(--s7)" },
] as const;

function Story({ m }: { m: Message }) {
  const r = m.retrieval!;
  const s = m.stats ?? {};
  const B = ({ children }: { children: ReactNode }) => <b className="text-ink">{children}</b>;
  if (m.mode === "summary") {
    return <>Picked <B>{r.sources.length}</B> passages spread across the whole document (k-means over its embeddings, nearest passage to each centre) and summarized them{s.cached ? <>; this summary was <B>cached</B>, so it was instant</> : null}.</>;
  }
  const best = r.candidates[0]?.rerank;
  if (m.mode === "general") {
    return <>Searched <B>{r.counts.fused}</B> candidates, but the best relevance was only <B>{best != null ? `${(best * 100).toFixed(1)}%` : "low"}</B>, below the 2% bar. Rather than force irrelevant pages on the model, Lantern says so and gives a labelled general-knowledge answer.</>;
  }
  const words = r.sources.reduce((a, x) => a + (x.context_words ?? 0), 0);
  return (
    <>
      Found <B>{r.counts.dense}</B> passages by meaning and <B>{r.counts.bm25}</B> by keyword, merged them into <B>{r.counts.fused}</B> with rank fusion
      {r.reranked ? ", had a cross-encoder re-read each one, " : ", "}kept the best <B>{r.sources.length}</B>
      {words ? <>, and compressed them to the <B>{words}</B> most relevant words</> : null}
      {s.prompt_tokens ? <> ({s.prompt_tokens}-token prompt)</> : null}.
    </>
  );
}

export default function Trace({ m, onOpen }: { m: Message; onOpen: (id: string) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, []);
  const r = m.retrieval!;
  const t = m.timings ?? {};
  const s = m.stats ?? {};
  const vals: Record<string, number> = {
    rewrite: t.rewrite ?? 0, embed: t.embed ?? 0, search: t.search ?? 0, rerank: t.rerank ?? 0, compress: t.compress ?? 0,
    prefill: t.first_token ?? 0, decode: t.generate != null && t.first_token != null ? t.generate - t.first_token : 0,
  };
  const rows = STAGES.filter((x) => vals[x.key] > 0);
  const total = rows.reduce((a, x) => a + vals[x.key], 0) || 1;

  return (
    <div ref={ref} className="rise mt-3 scroll-mb-28 rounded-2xl bg-sunken/70 p-5">
      {/* the story in one sentence */}
      <p className="text-[13.5px] leading-relaxed text-ink-2">
        <Story m={m} />
      </p>

      {/* time */}
      <div className="mt-5 flex items-baseline justify-between">
        <span className="text-[11px] font-semibold tracking-[0.12em] text-faint uppercase">Time</span>
        <span className="font-mono text-[12px] text-muted">{fmt(t.total ?? total)}</span>
      </div>
      <div className="mt-2 flex h-2.5 gap-[2px] overflow-hidden rounded-full" role="img" aria-label="Time per pipeline stage">
        {rows.map((x) => (
          <div key={x.key} title={`${x.label}: ${fmt(vals[x.key])}`}
            onMouseEnter={() => setHover(x.key)} onMouseLeave={() => setHover(null)}
            className="h-full transition-opacity"
            style={{ width: `${(vals[x.key] / total) * 100}%`, background: x.color, opacity: hover && hover !== x.key ? 0.3 : 1 }} />
        ))}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1">
        {rows.map((x) => (
          <span key={x.key} title={x.hint} onMouseEnter={() => setHover(x.key)} onMouseLeave={() => setHover(null)}
            className={`flex items-center gap-1.5 text-[12px] transition ${hover && hover !== x.key ? "opacity-40" : ""}`}>
            <span className="h-2 w-2 rounded-full" style={{ background: x.color }} />
            <span className="text-muted">{x.label}</span>
            <span className="font-mono text-[11px] text-ink-2">{fmt(vals[x.key])}</span>
          </span>
        ))}
      </div>
      {(s.tok_per_s || s.prompt_s) && (
        <div className="mt-2 font-mono text-[11px] text-faint">
          {s.prompt_tokens && s.prompt_s ? `read ${Math.round(s.prompt_tokens / s.prompt_s)} tok/s` : ""}
          {s.tok_per_s ? ` · wrote ${s.tok_per_s} tok/s` : ""}
        </div>
      )}

      {/* candidates */}
      <div className="mt-6 flex items-baseline justify-between">
        <span className="text-[11px] font-semibold tracking-[0.12em] text-faint uppercase">Candidates</span>
        <span className="text-[11px] text-faint">vector rank · keyword rank · {r.reranked ? "relevance" : "fusion score"}</span>
      </div>
      <ol className="mt-2 space-y-0.5">
        {r.candidates.slice(0, 8).map((c) => (
          <li key={c.id}>
            <button onClick={() => onOpen(c.id)}
              className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-surface ${c.selected ? "" : "opacity-60 hover:opacity-100"}`}>
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-[10px] ${c.selected ? "bg-accent text-accent-ink" : "bg-line font-mono text-muted"}`}>
                {c.selected ? <Check size={11} strokeWidth={3} /> : c.final_rank}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-ink">{c.title}</span>
                <span className="block truncate text-[11.5px] text-muted">{sourceLabel(c)}</span>
              </span>
              <span className="w-7 text-center font-mono text-[11px] text-muted" title="Vector rank">{c.dense_rank ?? "–"}</span>
              <span className="w-7 text-center font-mono text-[11px] text-muted" title="Keyword (BM25) rank">{c.bm25_rank ?? "–"}</span>
              <span className="flex w-20 items-center gap-1.5">
                {c.rerank != null ? (
                  <>
                    <span className="h-1 flex-1 overflow-hidden rounded-full bg-line">
                      <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(3, c.rerank * 100)}%` }} />
                    </span>
                    <span className="w-6 text-right font-mono text-[10.5px] text-muted">{Math.round(c.rerank * 100)}</span>
                  </>
                ) : (
                  <span className="font-mono text-[10.5px] text-muted">{c.rrf?.toFixed(3)}</span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
