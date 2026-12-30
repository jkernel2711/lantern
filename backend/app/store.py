"""LanceDB-backed chunk store with hybrid retrieval (dense vectors + BM25 full-text)."""
from __future__ import annotations

import threading
from typing import Any

import lancedb
import numpy as np
import pyarrow as pa

from .config import settings

TABLE = "chunks"


def rrf(rankings: dict[str, list[str]], k: int = 60) -> list[tuple[str, float]]:
    """Reciprocal Rank Fusion: score(d) = Σ 1 / (k + rank_r(d)). Robust, score-scale free."""
    scores: dict[str, float] = {}
    for ids in rankings.values():
        for rank, cid in enumerate(ids, start=1):
            scores[cid] = scores.get(cid, 0.0) + 1.0 / (k + rank)
    return sorted(scores.items(), key=lambda kv: kv[1], reverse=True)


class Store:
    def __init__(self) -> None:
        settings.ensure_dirs()
        self.db = lancedb.connect(str(settings.db_dir))
        self.lock = threading.RLock()
        self._fts_dirty = False
        self.version = 0  # bumps on every write; used to cache derived views (knowledge map)

    # ------------------------------------------------------------------ table mgmt
    def _table(self):
        names = self.db.table_names() if hasattr(self.db, "table_names") else self.db.list_tables()
        names = getattr(names, "tables", names)
        return self.db.open_table(TABLE) if TABLE in names else None

    def _schema(self, dim: int) -> pa.Schema:
        return pa.schema([
            pa.field("id", pa.string()), pa.field("doc_id", pa.string()), pa.field("source", pa.string()),
            pa.field("title", pa.string()), pa.field("kind", pa.string()), pa.field("page", pa.int32()),
            pa.field("heading", pa.string()), pa.field("text", pa.string()), pa.field("fts", pa.string()),
            pa.field("ord", pa.int32()), pa.field("loc", pa.string()),
            pa.field("vector", pa.list_(pa.float32(), dim)),
        ])

    def count(self) -> int:
        t = self._table()
        return t.count_rows() if t is not None else 0

    # ------------------------------------------------------------------ writes
    def replace_doc(self, doc_id: str, rows: list[dict]) -> None:
        with self.lock:
            t = self._table()
            if t is None and rows:
                dim = len(rows[0]["vector"])
                t = self.db.create_table(TABLE, schema=self._schema(dim))
            if t is None:
                return
            t.delete(f"doc_id = '{doc_id}'")
            if rows:
                t.add(rows)
            self._fts_dirty = True
            self.version += 1

    def delete_doc(self, doc_id: str) -> None:
        with self.lock:
            t = self._table()
            if t is not None:
                t.delete(f"doc_id = '{doc_id}'")
                self._fts_dirty = True
                self.version += 1

    def reset(self) -> None:
        with self.lock:
            if self._table() is not None:
                self.db.drop_table(TABLE)
            self.version += 1

    def refresh_fts(self) -> None:
        with self.lock:
            t = self._table()
            if t is not None and self._fts_dirty and t.count_rows():
                t.create_fts_index("fts", replace=True)
                self._fts_dirty = False

    # ------------------------------------------------------------------ reads
    def vector_search(self, vec: list[float], limit: int) -> list[dict]:
        t = self._table()
        if t is None:
            return []
        return t.search(vec).metric("cosine").limit(limit).to_list()

    def text_search(self, query: str, limit: int) -> list[dict]:
        t = self._table()
        if t is None:
            return []
        self.refresh_fts()
        q = " ".join(w for w in "".join(c if c.isalnum() else " " for c in query).split() if len(w) > 1)
        if not q:
            return []
        try:
            return t.search(q, query_type="fts", fts_columns="fts").limit(limit).to_list()
        except TypeError:
            return t.search(q, query_type="fts").limit(limit).to_list()
        except Exception:  # noqa: BLE001 - index missing/corrupt: degrade to dense-only
            return []

    def hybrid(self, vec: list[float], query: str, n: int) -> tuple[list[dict], dict[str, Any]]:
        dense = self.vector_search(vec, n)
        sparse = self.text_search(query, n)
        by_id: dict[str, dict] = {}
        for r in dense + sparse:
            by_id.setdefault(r["id"], r)
        fused = rrf({"dense": [r["id"] for r in dense], "bm25": [r["id"] for r in sparse]}, settings.rrf_k)
        dense_rank = {r["id"]: i + 1 for i, r in enumerate(dense)}
        bm25_rank = {r["id"]: i + 1 for i, r in enumerate(sparse)}
        out = []
        for cid, score in fused:
            r = dict(by_id[cid])
            r.pop("vector", None)
            r["dense_rank"] = dense_rank.get(cid)
            r["bm25_rank"] = bm25_rank.get(cid)
            r["similarity"] = round(1 - r["_distance"], 4) if "_distance" in r and cid in dense_rank else None
            r["rrf"] = round(score, 5)
            out.append(r)
        return out, {"dense": len(dense), "bm25": len(sparse), "fused": len(out)}

    def get(self, chunk_id: str) -> dict | None:
        t = self._table()
        if t is None:
            return None
        safe = chunk_id.replace("'", "")
        rows = t.search().where(f"id = '{safe}'").limit(1).to_list()
        return rows[0] if rows else None

    def doc_rows(self, doc_id: str) -> tuple[list[dict], np.ndarray]:
        """All chunks of one document in reading order (for summaries)."""
        t = self._table()
        if t is None:
            return [], np.zeros((0, 0), dtype=np.float32)
        safe = doc_id.replace("'", "")
        tbl = t.search().where(f"doc_id = '{safe}'").limit(100_000).to_arrow()
        rows = tbl.drop(["vector"]).to_pylist()
        vecs = np.asarray(tbl.column("vector").to_pylist(), dtype=np.float32)
        order = np.argsort([r["ord"] for r in rows])
        return [rows[i] for i in order], vecs[order]

    def all_vectors(self) -> tuple[list[dict], np.ndarray]:
        t = self._table()
        if t is None:
            return [], np.zeros((0, 0), dtype=np.float32)
        tbl = t.to_arrow()
        cols = ["id", "doc_id", "title", "source", "page", "heading", "text", "kind"]
        meta = tbl.select(cols).to_pylist()
        vecs = np.asarray(tbl.column("vector").to_pylist(), dtype=np.float32)
        return meta, vecs

    def docs(self) -> list[dict]:
        t = self._table()
        if t is None:
            return []
        rows = t.to_arrow().select(["doc_id", "source", "title", "kind", "page"]).to_pylist()
        agg: dict[str, dict] = {}
        for r in rows:
            d = agg.setdefault(r["doc_id"], {"doc_id": r["doc_id"], "source": r["source"], "title": r["title"],
                                             "kind": r["kind"], "chunks": 0, "pages": 0})
            d["chunks"] += 1
            d["pages"] = max(d["pages"], r["page"])
        return sorted(agg.values(), key=lambda d: d["title"].lower())


store = Store()
