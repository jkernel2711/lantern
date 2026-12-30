<div align="center">

<img src="frontend/public/lantern.svg" width="72" alt="Lantern logo" />

# Lantern

**Chat with your PDFs and Markdown notes, 100% offline, on a CPU-only laptop.**

Hybrid search · cross-encoder reranking · page-accurate citations · a retrieval inspector · a knowledge map of everything you've written.

![Python](https://img.shields.io/badge/Python-3.12%2B-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![LanceDB](https://img.shields.io/badge/LanceDB-hybrid%20search-E05D44)
![Ollama](https://img.shields.io/badge/Ollama-gemma4%3A26b-000000?logo=ollama&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Tailwind](https://img.shields.io/badge/Tailwind-v4-06B6D4?logo=tailwindcss&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-green)

<img src="docs/screenshots/home.png" alt="Lantern home screen" />

</div>

---

## Why this exists

Most "chat with your PDFs" demos assume a GPU and a cloud API. Lantern is built for an ordinary laptop
(**i7-1165G7, 16 GB RAM, no GPU**) and never sends a byte off the machine. That constraint drove every design
decision. The biggest one: on a CPU **the LLM reads prompts at only ~40 tokens/s**, so the retrieval layer has to be
precise enough to send *one to four* excellent passages instead of a dozen mediocre ones.

## Features

| | |
|---|---|
| **Smart routing** | Greetings answer in ~2 s without search, "what's in my library?" is answered instantly from the index, "summarize X" builds a cached whole-document summary, and off-topic questions get an honest "not in your documents" with a labelled general-knowledge answer |
| **Contextual compression** | The cross-encoder scores every *sentence* of the top passages and keeps only the ~260 most relevant words, which halves the prompt and the CPU wait |
| **Multiple chats** | Saved conversations with search, new chat (Ctrl K), copy and regenerate |
| **Hybrid retrieval** | Dense vectors (`nomic-embed-text`) **+** BM25 full-text in LanceDB, merged with Reciprocal Rank Fusion |
| **Cross-encoder reranking** | MiniLM-L6 (ONNX, CPU, ~80 MB) re-scores 20-30 candidates in under a second |
| **Adaptive context** | Sends only the chunks the reranker vouches for, which cuts prompt prefill time by up to 4x |
| **Page-accurate citations** | Every `[1]` is clickable. PDFs render the page with the **exact lines highlighted**; Markdown jumps to the line range |
| **Retrieval inspector** | Shows each candidate's vector rank, BM25 rank and rerank score, plus a timing waterfall of where every millisecond went |
| **Follow-up understanding** | "and what k does it use?" is rewritten into a standalone query from the chat history before searching |
| **Knowledge map** | UMAP projection of every chunk, auto-clustered into labelled topics. *Ask the map* shows where a question lands |
| **Auto-indexing** | Watches the library folder and incrementally re-indexes only changed files (SHA-1 manifest) |
| **Streaming UI** | Token streaming over NDJSON, a live pipeline status with elapsed timer, and a grounding-confidence badge |
| **Calm, editorial UI** | Light (paper & ink) and dark (graphite & lamplight) themes, sources shown *before* the answer streams, drag-and-drop anywhere, slide-over source viewer |
| **Fully offline** | Ollama for the LLM and embeddings; the reranker is cached locally and forced into HF offline mode |

<img src="docs/screenshots/chat-inspector.png" alt="Answer with the &quot;How I found this&quot; trace open" />
<sub><b>How I found this</b>: every candidate with vector / keyword / rerank scores, and where every millisecond went.</sub>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/citation-source.png" alt="Clicking a citation highlights the passage in the PDF"/><br/><sub><b>Click a citation</b>: the PDF page renders with the cited lines highlighted.</sub></td>
<td width="50%"><img src="docs/screenshots/knowledge-map.png" alt="Knowledge map"/><br/><sub><b>Knowledge map</b>: topics found automatically; the star marks where your question lands.</sub></td>
</tr>
</table>

## How it works

```mermaid
flowchart LR
    subgraph Ingest["Ingest (background thread)"]
        F[library/ folder] -->|watchdog| P[Parse<br/>PyMuPDF · Markdown]
        P --> C[Chunk ~180 words<br/>+ page, bbox, heading]
        C --> E[Embed<br/>nomic-embed-text]
        E --> DB[(LanceDB<br/>vectors + BM25 index)]
    end

    subgraph Query["Query (per question)"]
        Q[Question + history] --> RW[Rewrite follow-up<br/>gemma4:26b-nvfp4]
        RW --> QE[Embed query]
        QE --> HS{Hybrid search}
        DB --> HS
        HS -->|top 20 dense| RRF[Reciprocal<br/>Rank Fusion]
        HS -->|top 20 BM25| RRF
        RRF --> RR[Cross-encoder rerank<br/>MiniLM · ONNX]
        RR -->|1-4 best chunks| LLM[gemma4:26b-nvfp4<br/>via Ollama]
        LLM -->|NDJSON stream| UI[React UI<br/>citations · inspector]
    end
```

**Reciprocal Rank Fusion:** `score(d) = Σ 1 / (60 + rank_r(d))` over the dense and BM25 rankings. It needs no
score normalisation, and documents both retrievers agree on rise to the top.

**Adaptive context:** if the top rerank score is ≥ 0.02, only chunks above that bar are sent. Otherwise the top 3
are sent and the model is told to say when the answer isn't there.

## Current model

The default is **gemma4:26b-nvfp4** (26B, 16 GB download). Measured on an Apple M5 Pro with 24 GB memory, Ollama 0.40, thinking off:

| Model | Generation | One 3-part grounded question (782-token prompt) |
|---|---|---|
| **gemma4:26b-nvfp4** | **78-89 tok/s** | all 3 parts right, 45 tokens |
| qwen3.5:4b (previous default) | 72 tok/s | all 3 parts right, 85-87 tokens |

It stays in memory alongside `nomic-embed-text` on 24 GB. On a machine with less memory, use a smaller model:
`LANTERN_CHAT_MODEL=qwen3.5:4b`.

## Original CPU benchmarks (old Windows laptop, qwen3.5:4b)

*Intel i7-1165G7 (4C/8T), 16 GB RAM, Iris Xe (unused, so everything runs on the CPU), Windows 11, Ollama 0.40.*

| Model | Generation | Prompt prefill | Verdict |
|---|---|---|---|
| **qwen3.5:4b** (Q4) | **11.5 tok/s** | **38 tok/s** | chosen for that laptop: best quality per second |
| llama3.1:8b (Q4) | 7.4 tok/s | 19 tok/s | ❌ 2x slower, not better at grounded QA |

| Pipeline stage (warm) | Time |
|---|---|
| Embed query | ~50 ms |
| Hybrid search (LanceDB) | ~40 ms |
| Rerank 20 candidates | ~0.8 s |
| Follow-up rewrite | ~5 s |
| Prompt prefill (~350-450 tokens) | ~8-11 s |
| Contextual compression | ~0.5-1.5 s |
| **Typical time to first token** | **~10-15 s** (was 20-25 s before compression) |
| Indexing | ~1 s per small document |

Prefill dominates, which is exactly why reranking and adaptive context matter more here than on a GPU.

## Quick start

**Prerequisites:** [Python 3.11+](https://python.org), [Node 20+](https://nodejs.org), [Ollama](https://ollama.com).

```bash
git clone https://github.com/jkernel2711/lantern.git
```
Double-click `OPEN.command`. The first run installs everything, builds the UI, pulls the models and opens http://127.0.0.1:7950.

Drop PDFs or `.md` notes into the `library/` folder (or drag them onto the sidebar). They're indexed automatically.

<details>
<summary><b>Manual setup</b></summary>

```bash
ollama pull gemma4:26b-nvfp4 && ollama pull nomic-embed-text
python -m venv .venv && source .venv/bin/activate
pip install -r backend/requirements-dev.txt
(cd frontend && npm install && npm run build)
cd backend && uvicorn app.main:app --port 7950
```

For hot reload, add `--reload` to the uvicorn command and run `npm run dev` in `frontend/` (Vite on :5173, proxied to the API).
</details>

## Configuration

All settings are environment variables (see [`backend/app/config.py`](backend/app/config.py)):

| Variable | Default | |
|---|---|---|
| `LANTERN_LIBRARY_DIR` | `./library` | Folder to index and watch, e.g. your Obsidian vault |
| `LANTERN_CHAT_MODEL` | `gemma4:26b-nvfp4` | Any Ollama chat model |
| `LANTERN_EMBED_MODEL` | `nomic-embed-text` | Any Ollama embedding model |
| `LANTERN_TOP_K` | `4` | Max chunks sent to the LLM |
| `LANTERN_CHUNK_WORDS` | `180` | Chunk size (≈240 tokens) |
| `LANTERN_RERANK` | `1` | `0` disables the cross-encoder |
| `LANTERN_WATCH` | `1` | `0` disables folder watching |

## Tech stack

| Layer | Choice | Why |
|---|---|---|
| LLM + embeddings | **Ollama** · gemma4:26b-nvfp4 · nomic-embed-text | Strong local model for a 24 GB Mac; one local runtime |
| Vector DB | **LanceDB** (embedded) | Vectors + native BM25 full-text in one file-based store, no server |
| Reranker | **fastembed** · MiniLM-L6 cross-encoder (ONNX Runtime) | Big precision gain for <1 s of CPU |
| Parsing | **PyMuPDF** | Fast, with per-line bounding boxes for highlight-accurate citations |
| API | **FastAPI** · NDJSON streaming | Typed, async-friendly, simple streaming |
| Map | **UMAP** + k-means (silhouette-selected k) + TF-IDF labels | Topic discovery with no LLM calls |
| Frontend | **React 18 · TypeScript · Vite · Tailwind v4** | Fast builds, strict types |
| Quality | **pytest** (Ollama faked) · GitHub Actions | CI runs without any models |

## Project structure

```
backend/app/
  config.py     settings (env-overridable)
  parsing.py    PDF/Markdown → chunks with page, bbox, heading, line range
  indexer.py    incremental background indexer (SHA-1 manifest, live progress)
  watcher.py    debounced folder watcher
  store.py      LanceDB: dense + BM25 search, Reciprocal Rank Fusion
  rerank.py     ONNX cross-encoder (offline-first)
  rag.py        the pipeline: rewrite → retrieve → rerank → prompt → stream
  kmap.py       knowledge map: UMAP, clustering, topic labels
  main.py       FastAPI routes + serves the built UI
backend/tests/  parsing, fusion, end-to-end API tests (fake Ollama)
frontend/src/   React UI: Chat, MessageView, Inspector, SourceView, KnowledgeMap, Sidebar
library/        your documents, created on first run
```

## Tests

```bash
cd backend && pytest -q        # 14 tests, ~3 s, no models required
```

The suite swaps Ollama for a deterministic hashing embedder and a canned LLM, then exercises parsing, RRF, hybrid
search, streaming chat, follow-up rewriting, PDF preview rendering, uploads, the safe-delete trash, and path
traversal protection.

## Privacy

Nothing leaves your machine. The only network access ever made is the one-time download of models (Ollama pull and
the ~80 MB reranker), after which the reranker is pinned to offline mode. Removing a document moves it to
`library/.trash`. Lantern never hard-deletes your files.

## License

MIT
