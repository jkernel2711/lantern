"""The RAG brain, as a generator of UI events.

Every message is first *routed* - not everything deserves a full retrieval pass on a CPU:

  chat     "hi", "thanks", "who are you"           -> tiny LLM reply, no search            (~2-4 s)
  library  "what documents do I have?"             -> answered from the index, no LLM      (instant)
  summary  "summarize the DevOps Handbook"         -> representative chunks of that doc    (cached after 1st)
  rag      everything else:
     (rewrite follow-up) -> embed -> dense + BM25 -> RRF -> cross-encoder rerank
       -> contextual compression (keep only the sentences that answer the question)
       -> LLM with numbered sources -> streamed answer with citations
  general  rag found nothing relevant              -> says so honestly, short labelled general answer

Every stage emits timings so the UI can show *how* an answer happened.
"""
from __future__ import annotations

import json
import re
import time
from typing import Iterator

import numpy as np

from . import llm, rerank
from .config import settings
from .store import store

# ----------------------------------------------------------------------------- prompts
SYSTEM = """You are Lantern, an expert assistant answering from the user's documents.
Answer directly in the first sentence, then give supporting detail as short bullets or steps with **bold** key terms.
Use ONLY the numbered sources and cite claims like [1] or [2][3]. If they only partly answer, say what's missing.
No LaTeX. Never invent facts."""

CHAT_SYSTEM = """You are Lantern, a friendly local research assistant that runs fully offline and answers \
questions about the user's documents with page-level citations. The user's library contains: {library}.
Reply briefly and warmly (1-3 sentences). If useful, suggest a question they could ask about their documents."""

GENERAL_SYSTEM = """You are Lantern, a research assistant for the user's documents. The user's library \
({library}) has NOTHING relevant to this question - the search found no matching passages.
Write two short paragraphs, no list numbering:
First paragraph: one sentence saying their documents don't cover this.
Second paragraph: start with "**General knowledge:**" and give a short, accurate answer (2-4 sentences) \
if you know it, or say you don't know. No citations."""

SUMMARY_SYSTEM = """You are Lantern. Write a clear, well-structured summary of the document "{title}" \
using ONLY the numbered excerpts, which are spread across the whole document.
Format: one-sentence overview, then 4-7 bullet points of the key ideas (bold the key term in each), \
then one line "**Takeaway:**". Cite excerpts like [1][2]. No LaTeX."""

REWRITE = """Earlier conversation:
{history}

New message: {question}

Turn the new message into ONE standalone search query. If the new message names its own topic, output it \
unchanged and ignore the earlier conversation. Only if it is incomplete by itself (it says "it", "that", \
"why?", "an example"), add the topic it refers to. Never repeat an earlier question. Output only the query.
Query:"""

# ----------------------------------------------------------------------------- routing
GREETING = re.compile(
    r"^\s*(hi+|hello+|hey+|yo|hiya|howdy|sup|good (morning|afternoon|evening|night)|thanks?( you)?( so much)?|thx|ty|"
    r"cool|nice|great|awesome|ok(ay)?|bye|who are you|what are you|what can you do|help|how are you)\b[\s!?.,]*\w{0,12}[\s!?.]*$",
    re.I)
LIBRARY_Q = re.compile(
    r"\b(what|which|list|show|how many)\b.*\b(documents?|docs?|files?|pdfs?|notes|books?|library|sources|uploaded|indexed)\b"
    r"|\bwhat('?s| is) in (my|the) library\b|\bwhat (can|should) i ask\b", re.I)
SUMMARY_Q = re.compile(
    r"^\s*(please\s+)?(summari[sz]e|summary of|give me (a |an )?(summary|overview|tl;?dr)|tl;?dr|overview of|"
    r"what('?s| is) (the )?.{0,60}\babout\b)", re.I)
FOLLOW_UP = re.compile(
    r"\b(it|its|it's|this|that|these|those|they|them|their|he|she|his|her|former|latter|above|previous|"
    r"the (first|second|third|last|other) (one|way|step|point|lab))\b|^\s*(and|but|so|also|then|what about|how about|why|example)\b",
    re.I)
STOP = set("a an the of to in on for and or is are was what how why do does my me i you about summarize summary "
           "give please overview tldr document doc book file pdf notes note".split())

MAX_CTX_WORDS = 260   # contextual-compression budget: ~350 prompt tokens of evidence -> fast CPU prefill
MAX_SOURCES = 5
WINDOW = 32           # long unpunctuated runs (TOCs, tables, code) are split into windows of this many words


def _ms(t0: float) -> int:
    return int((time.perf_counter() - t0) * 1000)


def _words(s: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]+", s.lower()) if w not in STOP and len(w) > 1]


def _library() -> list[dict]:
    return [d for d in store.docs()]


def _library_line() -> str:
    docs = _library()
    return ", ".join(f"\"{d['title']}\"" for d in docs[:12]) or "no documents yet"


def _match_doc(question: str) -> dict | None:
    """Fuzzy-match a document title mentioned in the question."""
    docs = _library()
    if not docs:
        return None
    q = set(_words(question))
    best, score = None, 0.0
    for d in docs:
        t = set(_words(d["title"] + " " + d["source"].rsplit("/", 1)[-1].rsplit(".", 1)[0]))
        if not t:
            continue
        s = len(q & t) / min(len(t), 4)
        if s > score:
            best, score = d, s
    if score >= 0.5:
        return best
    return docs[0] if len(docs) == 1 else None


def route(question: str, history: list[dict]) -> tuple[str, dict | None]:
    q = question.strip()
    if GREETING.match(q):
        return "chat", None
    if LIBRARY_Q.search(q) and len(q.split()) <= 12:
        return "library", None
    if SUMMARY_Q.search(q):
        doc = _match_doc(q)
        if doc:
            return "summary", doc
    return "rag", None


def needs_rewrite(question: str, history: list[dict]) -> bool:
    return bool(history) and (len(question.split()) <= 4 or bool(FOLLOW_UP.search(question)))


# ----------------------------------------------------------------------------- formatting
def _label(r: dict) -> str:
    if r["kind"] == "pdf":
        return f"{r['title']} - page {r['page']}"
    return r["title"] + (f" - {r['heading']}" if r.get("heading") else "")


def _public(c: dict) -> dict:
    keep = ("id", "doc_id", "source", "title", "kind", "page", "heading", "text", "dense_rank", "bm25_rank",
            "similarity", "rrf", "rerank", "final_rank", "selected", "context_words")
    return {k: c.get(k) for k in keep}


def _fmt_history(history: list[dict]) -> str:
    out = []
    for m in history[-4:]:
        who = "User" if m.get("role") == "user" else "Assistant"
        out.append(f"{who}: {re.sub(r'\s+', ' ', m.get('content', ''))[:240]}")
    return "\n".join(out)


def _memory(history: list[dict]) -> list[dict]:
    """One short exchange of memory: enough for 'expand on that', cheap on CPU prefill."""
    q = next((m for m in reversed(history) if m.get("role") == "user"), None)
    a = next((m for m in reversed(history) if m.get("role") == "assistant"), None)
    if q and a and a.get("content"):
        clean = re.sub(r"\[\d+\]", "", a["content"])
        return [{"role": "user", "content": q["content"][:300]}, {"role": "assistant", "content": clean[:450]}]
    return []


# ----------------------------------------------------------------------------- compression
SENT = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])|\n+")


def compress(query: str, sources: list[dict], budget: int = MAX_CTX_WORDS) -> None:
    """Contextual compression: score every sentence of the selected chunks against the query with the
    cross-encoder and keep the best ones (in reading order) within a word budget. Writes s['context']."""
    total = sum(len(s["text"].split()) for s in sources)
    if total <= budget or not rerank.available():
        share = max(60, budget // max(1, len(sources)))
        for s in sources:
            s["context"] = " ".join(s["text"].split()[:share])
        return

    sents: list[tuple[int, int, str]] = []  # (source idx, sentence idx, text)
    for i, s in enumerate(sources):
        j = 0
        for piece in (p.strip() for p in SENT.split(s["text"])):
            words = piece.split()
            for w0 in range(0, len(words), WINDOW):
                win = " ".join(words[w0:w0 + WINDOW])
                if len(win.split()) >= 3:
                    sents.append((i, j, win))
                j += 1
    scores = rerank.score(query, [x[2] for x in sents])
    order = np.argsort(scores)[::-1]

    chosen: set[int] = set()
    used = 0
    # guarantee each source contributes its best sentence (so every citation has substance)
    for i in range(len(sources)):
        best = next((k for k in order if sents[k][0] == i), None)
        if best is not None:
            chosen.add(int(best))
            used += len(sents[best][2].split())
    for k in order:
        n = len(sents[k][2].split())
        if k in chosen or used + n > budget:
            continue
        chosen.add(int(k))
        used += n

    for i, s in enumerate(sources):
        picked = sorted((sents[k][1], sents[k][2]) for k in chosen if sents[k][0] == i)
        parts, last = [], None
        for j, txt in picked:
            if last is not None and j != last + 1:
                parts.append("…")
            parts.append(txt)
            last = j
        s["context"] = " ".join(parts) if parts else " ".join(s["text"].split()[:60])


# ----------------------------------------------------------------------------- retrieval
def retrieve(query: str, *, use_rerank: bool = True, top_k: int | None = None) -> dict:
    top_k = top_k or MAX_SOURCES
    timings: dict[str, int] = {}

    t = time.perf_counter()
    qvec = llm.embed([query], query=True)[0]
    timings["embed"] = _ms(t)

    t = time.perf_counter()
    cands, counts = store.hybrid(qvec, query, settings.candidates)
    timings["search"] = _ms(t)

    pool = cands[:20]
    reranked = False
    if use_rerank and pool and rerank.available():
        t = time.perf_counter()
        for c, s in zip(pool, rerank.score(query, [c["fts"] for c in pool])):
            c["rerank"] = round(s, 4)
        pool.sort(key=lambda c: c["rerank"], reverse=True)
        timings["rerank"] = _ms(t)
        reranked = True

    if reranked:
        best = pool[0]["rerank"] if pool else 0
        # keep what the cross-encoder vouches for, relative to the best hit
        selected = [c for c in pool[:top_k] if c["rerank"] >= max(0.02, best * 0.25)]
    else:
        selected = pool[:3]
    sel = {c["id"] for c in selected}
    for i, c in enumerate(pool):
        c["final_rank"] = i + 1
        c["selected"] = c["id"] in sel

    confidence = pool[0]["rerank"] if (reranked and pool) else None
    return {"sources": [{**c, "n": i + 1} for i, c in enumerate(selected)], "candidates": pool, "counts": counts,
            "timings": timings, "reranked": reranked, "confidence": confidence}


# ----------------------------------------------------------------------------- answer modes
def _stream(messages: list[dict], timings: dict, t_all: float) -> Iterator[dict]:
    yield {"type": "stage", "stage": "generate"}
    t = time.perf_counter()
    stats: dict = {}
    for ev in llm.stream_chat(messages):
        if "token" in ev:
            timings.setdefault("first_token", _ms(t))
            yield {"type": "token", "t": ev["token"]}
        elif ev.get("done"):
            stats = ev["stats"]
    timings["generate"] = _ms(t)
    timings["total"] = _ms(t_all)
    if stats.get("gen_s"):
        stats["tok_per_s"] = round(stats["gen_tokens"] / stats["gen_s"], 1)
    yield {"type": "done", "timings": timings, "stats": stats}


def _library_answer() -> str:
    docs = _library()
    if not docs:
        return "Your library is empty. Drag PDFs or Markdown notes onto the window to add them."
    total = sum(d["chunks"] for d in docs)
    lines = [f"Your library has **{len(docs)} document{'s' if len(docs) != 1 else ''}** ({total} searchable passages):", ""]
    for d in docs:
        meta = f"{d['pages']} pages" if d["kind"] == "pdf" else "note"
        lines.append(f"- **{d['title']}** · {meta} · {d['chunks']} passages")
    try:
        from . import kmap
        data = kmap._cache.get("data")
        if data and data.get("clusters"):
            topics = ", ".join(c["label"].replace(" · ", "/") for c in data["clusters"][:6])
            lines += ["", f"Main topics: {topics}."]
    except Exception:  # noqa: BLE001
        pass
    lines += ["", f"Try asking a specific question, or *“summarize {docs[0]['title']}”*."]
    return "\n".join(lines)


def _summary_sources(doc: dict, k: int = 6) -> list[dict]:
    """Pick k chunks that represent the whole document: k-means over its embeddings, nearest to each centroid."""
    from .kmap import _kmeans
    rows, vecs = store.doc_rows(doc["doc_id"])
    if not rows:
        return []
    if len(rows) <= k:
        idx = list(range(len(rows)))
    else:
        v = vecs / np.maximum(np.linalg.norm(vecs, axis=1, keepdims=True), 1e-9)
        labels = _kmeans(v, k, seed=1)
        idx = []
        for j in range(k):
            members = np.where(labels == j)[0]
            if len(members):
                center = v[members].mean(0)
                idx.append(int(members[np.argmax(v[members] @ center)]))
        idx = sorted(set(idx))
    out = []
    for n, i in enumerate(idx, start=1):
        r = dict(rows[i])
        r.update(n=n, selected=True, context=" ".join(r["text"].split()[:85]))
        out.append(r)
    return out


def _summary_cache_path():
    return settings.data_dir / "summaries.json"


def answer(question: str, history: list[dict], *, use_rerank: bool = True, rewrite: bool = True) -> Iterator[dict]:
    t_all = time.perf_counter()
    timings: dict[str, int] = {}
    if store.count() == 0:
        yield {"type": "mode", "mode": "library"}
        yield {"type": "token", "t": "Your library is empty. Drag PDFs or Markdown notes onto the window and I'll index them."}
        yield {"type": "done", "timings": {"total": _ms(t_all)}, "stats": {}}
        return

    mode, doc = route(question, history)

    # ---- small talk: no retrieval at all
    if mode == "chat":
        yield {"type": "mode", "mode": "chat"}
        msgs = [{"role": "system", "content": CHAT_SYSTEM.format(library=_library_line())}, *_memory(history),
                {"role": "user", "content": question}]
        yield from _stream(msgs, timings, t_all)
        return

    # ---- library overview: straight from the index
    if mode == "library":
        yield {"type": "mode", "mode": "library"}
        yield {"type": "token", "t": _library_answer()}
        yield {"type": "done", "timings": {"total": _ms(t_all)}, "stats": {}}
        return

    # ---- document summary (cached per document version)
    if mode == "summary" and doc:
        yield {"type": "mode", "mode": "summary", "title": doc["title"]}
        yield {"type": "stage", "stage": "retrieve"}
        t = time.perf_counter()
        sources = _summary_sources(doc)
        timings["search"] = _ms(t)
        yield {"type": "retrieval", "query": f"summary of {doc['title']}", "sources": [_public(s) | {"n": s["n"]} for s in sources],
               "candidates": [_public(s) for s in sources], "counts": {"dense": 0, "bm25": 0, "fused": len(sources)},
               "reranked": False, "confidence": None, "timings": timings}
        key = f"{doc['doc_id']}:{doc['chunks']}:{settings.chat_model}"
        cache = {}
        try:
            cache = json.loads(_summary_cache_path().read_text("utf-8"))
        except Exception:  # noqa: BLE001
            pass
        if key in cache:
            text = cache[key]
            for i in range(0, len(text), 24):  # replay quickly so it still feels alive
                yield {"type": "token", "t": text[i:i + 24]}
                time.sleep(0.008)
            timings["first_token"] = timings["total"] = _ms(t_all)
            yield {"type": "done", "timings": timings, "stats": {"cached": True}}
            return
        ctx = "\n\n".join(f"[{s['n']}] {_label(s)}\n{s['context']}" for s in sources)
        msgs = [{"role": "system", "content": SUMMARY_SYSTEM.format(title=doc["title"])},
                {"role": "user", "content": f"Excerpts:\n{ctx}\n\nSummarize \"{doc['title']}\"."}]
        out = []
        for ev in _stream(msgs, timings, t_all):
            if ev["type"] == "token":
                out.append(ev["t"])
            yield ev
        cache[key] = "".join(out)
        try:
            _summary_cache_path().write_text(json.dumps(cache, indent=1), "utf-8")
        except Exception:  # noqa: BLE001
            pass
        return

    # ---- full RAG
    query = question
    if rewrite and needs_rewrite(question, history):
        yield {"type": "stage", "stage": "rewrite"}
        t = time.perf_counter()
        try:
            out = llm.complete([{"role": "user", "content": REWRITE.format(history=_fmt_history(history), question=question)}],
                               max_tokens=40)
            out = out.strip().strip('"').splitlines()[0].strip() if out.strip() else ""
            if 3 <= len(out) <= 300:
                query = out
        except Exception:  # noqa: BLE001
            pass
        timings["rewrite"] = _ms(t)
        yield {"type": "query", "query": query, "rewritten": query != question}

    yield {"type": "stage", "stage": "retrieve"}
    res = retrieve(query, use_rerank=use_rerank)
    timings.update(res["timings"])
    sources = res["sources"]
    found = bool(sources) and (not res["reranked"] or (res["confidence"] or 0) >= 0.02)

    if found:
        t = time.perf_counter()
        compress(query, sources)
        timings["compress"] = _ms(t)
        for s in sources:
            s["context_words"] = len(s["context"].split())

    yield {"type": "mode", "mode": "rag" if found else "general"}
    yield {"type": "retrieval", "query": query, "sources": [_public(s) | {"n": s["n"]} for s in sources] if found else [],
           "candidates": [_public(c) for c in res["candidates"]], "counts": res["counts"], "reranked": res["reranked"],
           "confidence": res["confidence"], "timings": timings}

    if not found:
        msgs = [{"role": "system", "content": GENERAL_SYSTEM.format(library=_library_line())}, {"role": "user", "content": question}]
        yield from _stream(msgs, timings, t_all)
        return

    ctx = "\n\n".join(f"[{s['n']}] {_label(s)}\n{s['context']}" for s in sources)
    memory = _memory(history) if needs_rewrite(question, history) else []  # memory only for follow-ups
    msgs = [{"role": "system", "content": SYSTEM}, *memory,
            {"role": "user", "content": f"Sources:\n{ctx}\n\nQuestion: {question}"}]
    yield from _stream(msgs, timings, t_all)


# kept for tests / external callers
def build_messages(question: str, sources: list[dict], history: list[dict]) -> list[dict]:
    for s in sources:
        s.setdefault("context", s["text"])
    ctx = "\n\n".join(f"[{s['n']}] {_label(s)}\n{s['context']}" for s in sources)
    return [{"role": "system", "content": SYSTEM}, *_memory(history), {"role": "user", "content": f"Sources:\n{ctx}\n\nQuestion: {question}"}]
