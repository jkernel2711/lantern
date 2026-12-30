"""Incremental indexer: scans the library, re-indexes only changed files, reports live progress."""
from __future__ import annotations

import hashlib
import json
import queue
import threading
import time
from pathlib import Path

from . import llm
from .config import SUPPORTED_EXTS, settings
from .parsing import PARSER_VERSION, doc_id_for, parse_file
from .store import store


def _sha1(path: Path) -> str:
    h = hashlib.sha1()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


class Indexer:
    def __init__(self) -> None:
        self.q: queue.Queue[str] = queue.Queue()
        self.lock = threading.Lock()
        self.manifest: dict[str, dict] = self._load()
        self.state = {"busy": False, "current": None, "stage": None, "done": 0, "total": 0,
                      "last_error": None, "last_run": None, "events": []}
        self._thread = threading.Thread(target=self._worker, daemon=True, name="indexer")
        self._thread.start()

    # ------------------------------------------------------------------ manifest
    def _load(self) -> dict:
        try:
            return json.loads(settings.manifest_path.read_text("utf-8"))
        except Exception:  # noqa: BLE001
            return {}

    def _save(self) -> None:
        settings.manifest_path.write_text(json.dumps(self.manifest, indent=1), "utf-8")

    def rel(self, path: Path) -> str:
        return path.resolve().relative_to(settings.library_dir.resolve()).as_posix()

    def _log(self, msg: str) -> None:
        ev = self.state["events"]
        ev.append({"t": time.time(), "msg": msg})
        del ev[:-40]

    # ------------------------------------------------------------------ scanning
    def library_files(self) -> list[Path]:
        root = settings.library_dir
        return sorted(p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in SUPPORTED_EXTS
                      and not any(part.startswith(".") for part in p.relative_to(root).parts))

    def scan(self) -> int:
        """Queue new/changed files, drop deleted ones. Returns number of files queued."""
        files = {self.rel(p): p for p in self.library_files()}
        queued = 0
        with self.lock:
            for rel in list(self.manifest):
                if rel not in files:
                    store.delete_doc(self.manifest[rel]["doc_id"])
                    del self.manifest[rel]
                    self._log(f"Removed {rel}")
            self._save()
            for rel, p in files.items():
                st = p.stat()
                m = self.manifest.get(rel)
                if m and m.get("mtime") == st.st_mtime and m.get("size") == st.st_size and m.get("status") in ("ok", "empty") \
                        and m.get("parser") == PARSER_VERSION:
                    continue
                self.q.put(rel)
                queued += 1
        if queued:
            with self.lock:
                self.state["total"] += queued
        return queued

    def reindex_all(self) -> int:
        with self.lock:
            store.reset()
            self.manifest = {}
            self._save()
        return self.scan()

    # ------------------------------------------------------------------ worker
    def _worker(self) -> None:
        while True:
            rel = self.q.get()
            self.state["busy"] = True
            try:
                self._index(rel)
            except Exception as e:  # noqa: BLE001
                self.state["last_error"] = f"{rel}: {e}"
                self.manifest[rel] = {**self.manifest.get(rel, {}), "status": "error", "error": str(e),
                                      "doc_id": doc_id_for(rel)}
                self._log(f"Failed {rel}: {e}")
                self._save()
            finally:
                self.state["done"] += 1
                if self.q.empty():
                    store.refresh_fts()
                    from . import kmap  # precompute the knowledge map off the request path
                    threading.Thread(target=kmap.build, daemon=True).start()
                    self.state.update(busy=False, current=None, stage=None, done=0, total=0,
                                      last_run=time.time())

    def _index(self, rel: str) -> None:
        path = settings.library_dir / rel
        if not path.exists():
            return
        self.state.update(current=rel, stage="parsing")
        t0 = time.perf_counter()
        st = path.stat()
        digest = _sha1(path)
        old = self.manifest.get(rel)
        if old and old.get("sha1") == digest and old.get("status") == "ok" and old.get("parser") == PARSER_VERSION:
            old.update(mtime=st.st_mtime, size=st.st_size)
            self._save()
            return

        chunks = parse_file(path, rel, settings.chunk_words, settings.chunk_overlap)
        did = doc_id_for(rel)
        if not chunks:
            store.delete_doc(did)
            self.manifest[rel] = {"doc_id": did, "sha1": digest, "mtime": st.st_mtime, "size": st.st_size,
                                  "status": "empty", "chunks": 0, "parser": PARSER_VERSION,
                                  "error": "No extractable text (scanned PDF?)"}
            self._log(f"No text found in {rel}")
            self._save()
            return

        self.state["stage"] = f"embedding {len(chunks)} chunks"
        vectors = llm.embed([c.embed_text for c in chunks])
        rows = []
        for c, v in zip(chunks, vectors):
            row = c.row()
            row["fts"] = c.embed_text
            row["vector"] = v
            rows.append(row)
        self.state["stage"] = "writing"
        store.replace_doc(did, rows)
        dt = time.perf_counter() - t0
        self.manifest[rel] = {"doc_id": did, "sha1": digest, "mtime": st.st_mtime, "size": st.st_size,
                              "status": "ok", "chunks": len(chunks), "indexed_at": time.time(), "parser": PARSER_VERSION,
                              "seconds": round(dt, 2)}
        self._save()
        self._log(f"Indexed {rel} - {len(chunks)} chunks in {dt:.1f}s")

    def status(self) -> dict:
        return {**self.state, "queued": self.q.qsize(), "files": len(self.manifest), "chunks": store.count()}


indexer = Indexer()
