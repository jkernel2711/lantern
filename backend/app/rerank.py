"""Cross-encoder reranking on CPU via fastembed (ONNX Runtime).

A bi-encoder (the embedder) scores query and chunk independently; a cross-encoder reads them
*together*, which is far more precise. It is too slow to run over a whole library, but scoring
~30 fused candidates takes well under a second on CPU, and lets us send only the best 4 chunks
to the LLM. Fewer prompt tokens = much faster answers on a CPU-only machine.
"""
from __future__ import annotations

import math
import os
import threading

from .config import settings

_model = None
_lock = threading.Lock()
_error: str | None = None


def _load():
    global _model, _error
    with _lock:
        if _model is None and _error is None:
            try:
                # Once the model is cached, never touch the network again (true offline mode).
                if any(settings.models_dir.glob("*ms-marco*")):
                    os.environ.setdefault("HF_HUB_OFFLINE", "1")
                os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
                from fastembed.rerank.cross_encoder import TextCrossEncoder
                _model = TextCrossEncoder(model_name=settings.rerank_model, cache_dir=str(settings.models_dir))
            except Exception as e:  # noqa: BLE001
                _error = str(e)
    return _model


def available() -> bool:
    return settings.rerank_enabled and _load() is not None


def status() -> dict:
    return {"enabled": settings.rerank_enabled, "model": settings.rerank_model,
            "loaded": _model is not None, "error": _error}


def score(query: str, texts: list[str]) -> list[float]:
    """Returns relevance probabilities in [0, 1] (sigmoid of the cross-encoder logits)."""
    model = _load()
    if model is None or not texts:
        return []
    logits = list(model.rerank(query, texts, batch_size=16))
    return [1 / (1 + math.exp(-float(x))) for x in logits]
