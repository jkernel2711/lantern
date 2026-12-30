import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Loader2, X } from "lucide-react";
import { api, type ChunkDetail } from "../lib/api";

export default function SourcePanel({ chunkId, onClose }: { chunkId: string; onClose: () => void }) {
  const [c, setC] = useState<ChunkDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setC(null); setErr(null); setLoaded(false);
    api.chunk(chunkId).then(setC).catch((e) => setErr(String(e.message)));
  }, [chunkId]);

  useEffect(() => {
    if (!c) return;
    if (c.kind === "pdf" && loaded && c.focus && scroller.current) {
      const img = scroller.current.querySelector("img");
      if (img) scroller.current.scrollTo({ top: Math.max(0, img.offsetTop + img.clientHeight * c.focus.top - 80), behavior: "smooth" });
    }
    if (c.kind === "md") mark.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [c, loaded]);

  const [l0, l1] = c?.kind === "md" ? (c.loc as number[]) : [0, 0];

  return (
    <>
      <div className="flex items-start gap-3 border-b border-line px-6 py-5">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold tracking-[0.12em] text-accent uppercase">
            {c ? (c.kind === "pdf" ? `Page ${c.page} of ${c.page_count}` : c.heading || "Note") : "Source"}
          </div>
          <h2 className="mt-1 truncate font-display text-xl font-semibold">{c?.title ?? "Loading…"}</h2>
          {c && <div className="mt-0.5 truncate text-[12px] text-faint">{c.source}</div>}
        </div>
        {c && (
          <a href={api.fileUrl(c.doc_id, c.kind === "pdf" ? c.page : undefined)} target="_blank" rel="noreferrer"
            className="flex shrink-0 items-center gap-1 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 transition hover:border-line-strong hover:text-ink">
            Open file <ArrowUpRight size={13} />
          </a>
        )}
        <button onClick={onClose} aria-label="Close" className="-mr-2 grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-sunken hover:text-ink">
          <X size={18} />
        </button>
      </div>

      {err && <div className="p-6 text-sm text-bad">{err}</div>}
      {!c && !err && <div className="grid flex-1 place-items-center"><Loader2 className="animate-spin text-accent" /></div>}

      {c?.kind === "pdf" && (
        <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto bg-sunken p-5">
          {!loaded && <div className="grid h-60 place-items-center"><Loader2 className="animate-spin text-accent" /></div>}
          <img
            src={api.previewUrl(c.id)}
            alt={`${c.title}, page ${c.page}, with the cited passage highlighted`}
            onLoad={() => setLoaded(true)}
            className={`mx-auto w-full max-w-[540px] rounded-lg shadow-xl ring-1 ring-black/5 ${loaded ? "rise" : "h-0"}`}
          />
        </div>
      )}

      {c?.kind === "md" && (
        <div className="min-h-0 flex-1 overflow-y-auto py-5 font-mono text-[12.5px] leading-[1.75]">
          {c.doc_lines?.map((line, i) => {
            const n = i + 1;
            const hit = n >= l0 && n <= l1;
            return (
              <div key={i} ref={n === l0 ? mark : undefined}
                className={`flex gap-4 px-6 ${hit ? "text-ink" : "text-faint"}`}
                style={hit ? { background: "var(--hl)" } : undefined}>
                <span className="w-6 shrink-0 text-right text-[10.5px] opacity-50 select-none">{n}</span>
                <span className="min-w-0 break-words whitespace-pre-wrap">{line || " "}</span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
