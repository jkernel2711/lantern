"""Test setup: isolated data/library dirs and a fake Ollama, so tests run anywhere (incl. CI)."""
import hashlib
import os
import sys
import tempfile
from pathlib import Path

import numpy as np
import pytest

_tmp = Path(tempfile.mkdtemp(prefix="lantern-test-"))
os.environ["LANTERN_DATA_DIR"] = str(_tmp / "data")
os.environ["LANTERN_LIBRARY_DIR"] = str(_tmp / "library")
os.environ["LANTERN_WATCH"] = "0"
os.environ["LANTERN_RERANK"] = "0"  # no model download in CI

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

DIM = 64
VOCAB: dict[str, int] = {}


def fake_embed(texts, *, query=False, batch=32):
    """Deterministic bag-of-words hashing embedder: texts sharing words get similar vectors."""
    out = []
    for t in texts:
        v = np.zeros(DIM, dtype=np.float32)
        for w in t.lower().split():
            w = "".join(c for c in w if c.isalnum())
            if len(w) > 2:
                v[int(hashlib.md5(w.encode()).hexdigest(), 16) % DIM] += 1
        n = np.linalg.norm(v)
        out.append((v / n if n else v + 1e-3).tolist())
    return out


def fake_stream_chat(messages):
    yield {"token": "RRF uses k = 60 "}
    yield {"token": "[1]."}
    yield {"done": True, "stats": {"prompt_tokens": 100, "prompt_s": 1.0, "gen_tokens": 8, "gen_s": 0.5, "load_s": 0}}


@pytest.fixture(autouse=True, scope="session")
def fake_ollama():
    # session scope: must be active before module-scoped fixtures start the indexer thread
    from app import llm
    mp = pytest.MonkeyPatch()
    mp.setattr(llm, "embed", fake_embed)
    mp.setattr(llm, "stream_chat", fake_stream_chat)
    mp.setattr(llm, "complete", lambda messages, max_tokens=64: "standalone query about fusion")
    mp.setattr(llm, "warmup", lambda: None)
    yield
    mp.undo()


@pytest.fixture
def library():
    from app.config import settings
    settings.ensure_dirs()
    return settings.library_dir
