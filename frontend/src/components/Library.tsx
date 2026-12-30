import { useRef } from "react";
import { AlertTriangle, FileText, FolderOpen, Hash, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { api, type Doc, type Health, type IndexStatus } from "../lib/api";

interface Props {
  docs: Doc[];
  status: IndexStatus | null;
  health: Health | null;
  onUpload: (files: File[]) => void;
  onChange: () => void;
  onClose: () => void;
}

function Row({ ok, label, value }: { ok: boolean | undefined; label: string; value: string }) {
  return (
    <div className="flex items-center gap-2.5 py-1 text-[13px]">
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ok ? "bg-ok" : ok === false ? "bg-bad" : "bg-faint"}`} />
      <span className="flex-1 text-ink-2">{label}</span>
      <span className="font-mono text-[11.5px] text-muted">{value}</span>
    </div>
  );
}

export default function Library({ docs, status, health, onUpload, onChange, onClose }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const o = health?.ollama;
  const totalChunks = docs.reduce((a, d) => a + d.chunks, 0);

  const remove = async (d: Doc) => {
    if (!confirm(`Remove “${d.title}”?\n\nThe file is moved to library/.trash - never deleted.`)) return;
    await api.remove(d.doc_id).catch(() => {});
    onChange();
  };

  return (
    <>
      <div className="flex items-start justify-between px-6 pt-6">
        <div>
          <h2 className="font-display text-2xl font-semibold">Library</h2>
          <p className="mt-1 text-[13px] text-muted">
            {docs.length} document{docs.length === 1 ? "" : "s"} · {totalChunks} chunks indexed
          </p>
        </div>
        <button onClick={onClose} aria-label="Close" className="-mr-2 grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-sunken hover:text-ink">
          <X size={18} />
        </button>
      </div>

      <div className="flex gap-2 px-6 pt-5">
        <button
          onClick={() => input.current?.click()}
          className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-ink px-4 py-2.5 text-[13.5px] font-medium text-bg transition hover:opacity-90"
        >
          <Plus size={16} /> Add files
        </button>
        <button onClick={() => api.scan().then(onChange)} title="Rescan folder" className="grid w-11 place-items-center rounded-xl border border-line text-muted hover:bg-sunken hover:text-ink">
          <RefreshCw size={15} />
        </button>
        <input ref={input} type="file" multiple accept=".pdf,.md,.markdown,.txt" className="hidden"
          onChange={(e) => { onUpload(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </div>
      <p className="px-6 pt-2 text-[11.5px] text-faint">Tip: drag files anywhere onto the window.</p>

      {status?.busy && (
        <div className="mx-6 mt-4 rounded-xl bg-sunken p-3">
          <div className="flex items-center gap-2 text-[13px] text-ink">
            <Loader2 size={14} className="animate-spin text-accent" />
            <span className="truncate">{status.current?.split("/").pop() ?? "Indexing"}</span>
          </div>
          <div className="mt-0.5 pl-6 text-[11.5px] text-muted">{status.stage}</div>
        </div>
      )}

      <ul className="mt-4 min-h-0 flex-1 overflow-y-auto px-3">
        {docs.map((d) => (
          <li key={d.source} className="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition hover:bg-sunken">
            <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${d.kind === "pdf" ? "bg-[var(--s8)]/12 text-[var(--s8)]" : "bg-[var(--s1)]/12 text-[var(--s1)]"}`}>
              {d.kind === "pdf" ? <FileText size={16} /> : <Hash size={16} />}
            </span>
            <a href={api.fileUrl(d.doc_id)} target="_blank" rel="noreferrer" className="min-w-0 flex-1" title={d.source}>
              <div className="truncate text-[14px] text-ink">{d.title}</div>
              <div className="truncate text-[12px] text-muted">
                {d.status === "ok"
                  ? `${d.kind === "pdf" ? `${d.pages} pages · ` : ""}${d.chunks} chunks`
                  : d.error ?? (d.status ? d.status : "waiting…")}
              </div>
            </a>
            {d.status && d.status !== "ok" && <AlertTriangle size={14} className="shrink-0 text-accent" />}
            {!d.status && <Loader2 size={14} className="shrink-0 animate-spin text-faint" />}
            <button onClick={() => remove(d)} title="Remove" className="shrink-0 rounded-lg p-1.5 text-faint opacity-0 transition group-hover:opacity-100 hover:text-bad focus:opacity-100">
              <Trash2 size={14} />
            </button>
          </li>
        ))}
        {!docs.length && <li className="px-3 py-10 text-center text-sm text-muted">Nothing here yet. Add some PDFs or notes.</li>}
      </ul>

      <div className="border-t border-line px-6 py-4">
        <div className="mb-1.5 text-[11px] font-semibold tracking-[0.12em] text-faint uppercase">Engine</div>
        <Row ok={health ? !!(o?.ok && o.chat_ready) : undefined} label="Answers" value={o?.chat_model ?? "-"} />
        <Row ok={health ? !!(o?.ok && o.embed_ready) : undefined} label="Embeddings" value={o?.embed_model ?? "-"} />
        <Row ok={health?.reranker.loaded} label="Reranker" value="MiniLM-L6 · ONNX" />
        {health && (
          <div className="mt-3 flex items-center gap-2 text-[11.5px] text-faint" title={health.config.library}>
            <FolderOpen size={12} className="shrink-0" />
            <span className="truncate">{health.config.watch ? "Watching " : ""}{health.config.library}</span>
          </div>
        )}
        <button
          onClick={() => confirm("Rebuild the whole index from scratch?") && api.reindex().then(onChange)}
          className="mt-2 text-[11.5px] text-faint underline-offset-2 hover:text-ink hover:underline"
        >
          Rebuild index
        </button>
      </div>
    </>
  );
}
