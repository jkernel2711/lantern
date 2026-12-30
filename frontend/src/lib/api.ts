export type Kind = "pdf" | "md";

export interface Source {
  n?: number;
  id: string;
  doc_id: string;
  source: string;
  title: string;
  kind: Kind;
  page: number;
  heading: string;
  text: string;
  dense_rank: number | null;
  bm25_rank: number | null;
  similarity: number | null;
  rrf: number | null;
  rerank: number | null;
  final_rank: number | null;
  selected: boolean | null;
  context_words?: number | null;
}

export interface Timings {
  rewrite?: number;
  compress?: number;
  embed?: number;
  search?: number;
  rerank?: number;
  first_token?: number;
  generate?: number;
  total?: number;
}

export interface GenStats {
  prompt_tokens?: number;
  prompt_s?: number;
  gen_tokens?: number;
  gen_s?: number;
  load_s?: number;
  cached?: boolean;
  tok_per_s?: number;
}

export interface Retrieval {
  query: string;
  sources: Source[];
  candidates: Source[];
  counts: { dense: number; bm25: number; fused: number };
  reranked: boolean;
  confidence: number | null;
}

export type Stage = "rewrite" | "retrieve" | "generate" | null;
export type Mode = "rag" | "chat" | "library" | "summary" | "general";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  stage?: Stage;
  startedAt?: number;
  rewritten?: string;
  retrieval?: Retrieval;
  timings?: Timings;
  stats?: GenStats;
  error?: string;
  streaming?: boolean;
  mode?: Mode;
  modeTitle?: string;
}

export interface Doc {
  doc_id: string;
  source: string;
  title: string;
  kind: Kind;
  chunks: number;
  pages: number;
  status: "ok" | "error" | "empty" | null;
  error: string | null;
  size: number | null;
  indexed_at: number | null;
}

export interface IndexStatus {
  busy: boolean;
  current: string | null;
  stage: string | null;
  done: number;
  total: number;
  queued: number;
  files: number;
  chunks: number;
  last_error: string | null;
  events: { t: number; msg: string }[];
}

export interface Health {
  ollama: { ok: boolean; chat_model?: string; chat_ready?: boolean; embed_model?: string; embed_ready?: boolean; error?: string };
  reranker: { enabled: boolean; model: string; loaded: boolean; error: string | null };
  index: IndexStatus;
  config: { chunk_words: number; top_k: number; candidates: number; library: string; watch: boolean };
}

export interface ChunkDetail extends Source {
  loc: number[] | number[][];
  focus?: { top: number; aspect: number };
  page_count?: number;
  doc_lines?: string[];
}

export interface MapData {
  points: { id: string; x: number; y: number; cluster: number; doc_id: string; title: string; kind: Kind; page: number; heading: string; snippet: string }[];
  clusters: { id: number; label: string; size: number; x: number; y: number }[];
  method: string;
  count: number;
}

async function j<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      msg = (await r.json()).detail ?? msg;
    } catch { /* not json */ }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

export const api = {
  health: () => j<Health>("/api/health"),
  status: () => j<IndexStatus>("/api/status"),
  docs: () => j<Doc[]>("/api/docs"),
  chunk: (id: string) => j<ChunkDetail>(`/api/chunk/${encodeURIComponent(id)}`),
  map: () => j<MapData>("/api/map"),
  search: (query: string) =>
    j<{ sources: Source[]; candidates: Source[] }>("/api/search", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, top_k: 6 }),
    }),
  scan: () => j<{ queued: number }>("/api/scan", { method: "POST" }),
  reindex: () => j<{ queued: number }>("/api/reindex", { method: "POST" }),
  remove: (docId: string) => j<{ ok: boolean }>(`/api/docs/${docId}`, { method: "DELETE" }),
  upload: (files: File[]) => {
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    return j<{ saved: string[] }>("/api/upload", { method: "POST", body: fd });
  },
  previewUrl: (id: string) => `/api/preview/${encodeURIComponent(id)}`,
  fileUrl: (docId: string, page?: number) => `/api/file/${docId}${page ? `#page=${page}` : ""}`,
};

export type ChatEvent =
  | { type: "stage"; stage: Stage }
  | { type: "mode"; mode: Mode; title?: string }
  | { type: "query"; query: string; rewritten: boolean }
  | ({ type: "retrieval"; timings: Timings } & Retrieval)
  | { type: "token"; t: string }
  | { type: "done"; timings: Timings; stats: GenStats }
  | { type: "error"; message: string };

export async function streamChat(
  body: { question: string; history: { role: string; content: string }[]; rerank: boolean; rewrite: boolean },
  onEvent: (e: ChatEvent) => void,
  signal: AbortSignal,
) {
  const r = await fetch("/api/chat", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  if (!r.ok || !r.body) throw new Error(`Chat failed: ${r.status}`);
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onEvent(JSON.parse(line) as ChatEvent);
    }
  }
}

export const sourceLabel = (s: { kind: Kind; page: number; heading: string }) =>
  s.kind === "pdf" ? `p. ${s.page}` : s.heading || "note";
