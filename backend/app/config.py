"""Central configuration. Every value can be overridden with a LANTERN_* environment variable."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _env(name: str, default: str) -> str:
    return os.environ.get(f"LANTERN_{name}", default)


@dataclass
class Settings:
    # Paths
    library_dir: Path = field(default_factory=lambda: Path(_env("LIBRARY_DIR", str(ROOT / "library"))))
    data_dir: Path = field(default_factory=lambda: Path(_env("DATA_DIR", str(ROOT / "data"))))

    # Ollama
    ollama_url: str = _env("OLLAMA_URL", "http://127.0.0.1:11434")
    chat_model: str = _env("CHAT_MODEL", "gemma4:26b-nvfp4")
    embed_model: str = _env("EMBED_MODEL", "nomic-embed-text")
    num_ctx: int = int(_env("NUM_CTX", "4096"))
    keep_alive: str = _env("KEEP_ALIVE", "30m")

    # Reranker (ONNX cross-encoder via fastembed, CPU)
    rerank_model: str = _env("RERANK_MODEL", "Xenova/ms-marco-MiniLM-L-6-v2")
    rerank_enabled: bool = _env("RERANK", "1") == "1"

    # Chunking: ~180 words ≈ 240 tokens. Small chunks keep the prompt short, which is
    # what matters on CPU: prompt evaluation (~38 tok/s) dominates time-to-first-token.
    chunk_words: int = int(_env("CHUNK_WORDS", "180"))
    chunk_overlap: int = int(_env("CHUNK_OVERLAP", "30"))

    # Retrieval
    candidates: int = int(_env("CANDIDATES", "20"))   # per retriever (vector + BM25)
    top_k: int = int(_env("TOP_K", "4"))              # chunks that reach the LLM
    rrf_k: int = 60

    # Watcher
    watch: bool = _env("WATCH", "1") == "1"

    @property
    def db_dir(self) -> Path:
        return self.data_dir / "lancedb"

    @property
    def models_dir(self) -> Path:
        return self.data_dir / "models"

    @property
    def manifest_path(self) -> Path:
        return self.data_dir / "manifest.json"

    def ensure_dirs(self) -> None:
        for p in (self.library_dir, self.data_dir, self.db_dir, self.models_dir):
            p.mkdir(parents=True, exist_ok=True)


settings = Settings()

SUPPORTED_EXTS = {".pdf", ".md", ".markdown", ".txt"}
