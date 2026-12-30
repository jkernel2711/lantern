"""Thin Ollama client: embeddings, one-shot completion, and streaming chat."""
from __future__ import annotations

import json
from typing import Iterator

import httpx

from .config import settings

# nomic-embed-text was trained with task prefixes; using them measurably improves retrieval.
DOC_PREFIX = "search_document: "
QUERY_PREFIX = "search_query: "

_client = httpx.Client(base_url=settings.ollama_url, timeout=httpx.Timeout(600.0, connect=5.0))


def embed(texts: list[str], *, query: bool = False, batch: int = 32) -> list[list[float]]:
    prefix = QUERY_PREFIX if query else DOC_PREFIX
    out: list[list[float]] = []
    for i in range(0, len(texts), batch):
        chunk = [prefix + t for t in texts[i : i + batch]]
        r = _client.post("/api/embed", json={"model": settings.embed_model, "input": chunk,
                                             "keep_alive": settings.keep_alive})
        r.raise_for_status()
        out.extend(r.json()["embeddings"])
    return out


def _options(**extra) -> dict:
    return {"num_ctx": settings.num_ctx, "temperature": 0.2, **extra}


def complete(messages: list[dict], *, max_tokens: int = 64) -> str:
    r = _client.post("/api/chat", json={
        "model": settings.chat_model, "messages": messages, "stream": False, "think": False,
        "keep_alive": settings.keep_alive, "options": _options(num_predict=max_tokens),
    })
    r.raise_for_status()
    return r.json()["message"]["content"].strip()


def stream_chat(messages: list[dict]) -> Iterator[dict]:
    """Yields {'token': str} chunks, then a final {'done': True, 'stats': {...}}."""
    payload = {"model": settings.chat_model, "messages": messages, "stream": True, "think": False,
               "keep_alive": settings.keep_alive, "options": _options(num_predict=700)}
    with _client.stream("POST", "/api/chat", json=payload) as r:
        r.raise_for_status()
        for line in r.iter_lines():
            if not line:
                continue
            data = json.loads(line)
            if data.get("error"):
                raise RuntimeError(data["error"])
            tok = data.get("message", {}).get("content", "")
            if tok:
                yield {"token": tok}
            if data.get("done"):
                ns = 1e9
                yield {"done": True, "stats": {
                    "prompt_tokens": data.get("prompt_eval_count", 0),
                    "prompt_s": round(data.get("prompt_eval_duration", 0) / ns, 2),
                    "gen_tokens": data.get("eval_count", 0),
                    "gen_s": round(data.get("eval_duration", 0) / ns, 2),
                    "load_s": round(data.get("load_duration", 0) / ns, 2),
                }}


def health() -> dict:
    try:
        tags = _client.get("/api/tags", timeout=3).json().get("models", [])
        names = {m["name"] for m in tags}
        def has(m: str) -> bool:
            return m in names or f"{m}:latest" in names
        return {"ok": True, "chat_model": settings.chat_model, "chat_ready": has(settings.chat_model),
                "embed_model": settings.embed_model, "embed_ready": has(settings.embed_model)}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": str(e)}


def warmup() -> None:
    """Load both models into RAM so the first question doesn't pay the ~10s load cost."""
    try:
        embed(["warmup"], query=True)
        _client.post("/api/generate", json={"model": settings.chat_model, "prompt": "",
                                            "keep_alive": settings.keep_alive}, timeout=120)
    except Exception:  # noqa: BLE001
        pass
