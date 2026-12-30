"""Lantern API - FastAPI app serving the RAG pipeline, library management and the built UI."""
from __future__ import annotations

import json
import re
import shutil
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import pymupdf as fitz
from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import kmap, llm, rag, rerank, watcher
from .config import ROOT, SUPPORTED_EXTS, settings
from .indexer import indexer
from .store import store

DIST = ROOT / "frontend" / "dist"


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings.ensure_dirs()
    indexer.scan()
    if settings.watch:
        watcher.start()

    def warm():
        llm.warmup()
        rerank.available()
        kmap.build()  # first UMAP call JIT-compiles (~20s); do it now, not when the user clicks
    threading.Thread(target=warm, daemon=True).start()
    yield
    watcher.stop()


app = FastAPI(title="Lantern", version="1.0.0", lifespan=lifespan,
              description="Offline RAG over your PDFs and Markdown notes, powered by Ollama.")


# ----------------------------------------------------------------------------- models
class Msg(BaseModel):
    role: str
    content: str


class ChatIn(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    history: list[Msg] = []
    rerank: bool = True
    rewrite: bool = True


class SearchIn(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    rerank: bool = True
    top_k: int = 8


# ----------------------------------------------------------------------------- helpers
def _lib_path(source: str) -> Path:
    p = (settings.library_dir / source).resolve()
    if settings.library_dir.resolve() not in p.parents:
        raise HTTPException(400, "Invalid path")
    return p


def _doc_source(doc_id: str) -> str:
    for rel, m in indexer.manifest.items():
        if m.get("doc_id") == doc_id:
            return rel
    raise HTTPException(404, "Document not found")


def _chunk(chunk_id: str) -> dict:
    c = store.get(chunk_id)
    if not c:
        raise HTTPException(404, "Chunk not found")
    c.pop("vector", None)
    c["loc"] = json.loads(c.get("loc") or "[]")
    return c


# ----------------------------------------------------------------------------- status
@app.get("/api/health")
def health():
    return {"ollama": llm.health(), "reranker": rerank.status(), "index": indexer.status(),
            "config": {"chunk_words": settings.chunk_words, "top_k": settings.top_k,
                       "candidates": settings.candidates, "library": str(settings.library_dir),
                       "watch": settings.watch}}


@app.get("/api/status")
def status():
    return indexer.status()


# ----------------------------------------------------------------------------- library
@app.get("/api/docs")
def docs():
    indexed = {d["doc_id"]: d for d in store.docs()}
    out = []
    for rel, m in sorted(indexer.manifest.items()):
        d = indexed.get(m.get("doc_id"), {})
        out.append({"doc_id": m.get("doc_id"), "source": rel, "title": d.get("title") or Path(rel).stem,
                    "kind": "pdf" if rel.lower().endswith(".pdf") else "md", "chunks": d.get("chunks", 0),
                    "pages": d.get("pages", 0), "status": m.get("status"), "error": m.get("error"),
                    "size": m.get("size"), "indexed_at": m.get("indexed_at")})
    return out


@app.post("/api/upload")
async def upload(files: list[UploadFile]):
    saved = []
    dest_dir = settings.library_dir / "uploads"
    dest_dir.mkdir(parents=True, exist_ok=True)
    for f in files:
        name = re.sub(r"[^\w.\- ()]+", "_", Path(f.filename or "file").name).strip() or "file"
        if Path(name).suffix.lower() not in SUPPORTED_EXTS:
            continue
        with (dest_dir / name).open("wb") as out:
            shutil.copyfileobj(f.file, out)
        saved.append(name)
    if not saved:
        raise HTTPException(400, "No supported files (PDF, .md, .txt)")
    indexer.scan()
    return {"saved": saved}


@app.delete("/api/docs/{doc_id}")
def remove(doc_id: str):
    """Moves the file to library/.trash (never hard-deletes your files)."""
    src = _lib_path(_doc_source(doc_id))
    trash = settings.library_dir / ".trash"
    trash.mkdir(exist_ok=True)
    if src.exists():
        shutil.move(str(src), str(trash / f"{int(time.time())}_{src.name}"))
    indexer.scan()
    return {"ok": True}


@app.post("/api/scan")
def scan():
    return {"queued": indexer.scan()}


@app.post("/api/reindex")
def reindex():
    return {"queued": indexer.reindex_all()}


# ----------------------------------------------------------------------------- RAG
@app.post("/api/chat")
def chat(body: ChatIn):
    def gen():
        try:
            for ev in rag.answer(body.question, [m.model_dump() for m in body.history],
                                 use_rerank=body.rerank, rewrite=body.rewrite):
                yield json.dumps(ev) + "\n"
        except Exception as e:  # noqa: BLE001
            yield json.dumps({"type": "error", "message": f"{type(e).__name__}: {e}"}) + "\n"
    return StreamingResponse(gen(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/search")
def search(body: SearchIn):
    r = rag.retrieve(body.query, use_rerank=body.rerank, top_k=body.top_k)
    return {**r, "sources": [rag._public(x) | {"n": x["n"]} for x in r["sources"]],
            "candidates": [rag._public(x) for x in r["candidates"]]}


@app.get("/api/map")
def knowledge_map():
    return kmap.build()


# ----------------------------------------------------------------------------- sources
@app.get("/api/chunk/{chunk_id}")
def chunk(chunk_id: str):
    c = _chunk(chunk_id)
    if c["kind"] == "pdf":
        with fitz.open(_lib_path(c["source"])) as doc:
            page = doc[c["page"] - 1]
            w, h = page.rect.width, page.rect.height
            c["page_count"] = len(doc)
        ys = [r[1] for r in c["loc"]] or [0]
        c["focus"] = {"top": min(ys) / h, "aspect": h / w}
    else:
        lines = _lib_path(c["source"]).read_text("utf-8", errors="replace").splitlines()
        c["doc_lines"] = lines
    return c


@app.get("/api/preview/{chunk_id}")
def preview(chunk_id: str, zoom: float = 1.7):
    c = _chunk(chunk_id)
    if c["kind"] != "pdf":
        raise HTTPException(400, "Not a PDF chunk")
    with fitz.open(_lib_path(c["source"])) as doc:
        page = doc[c["page"] - 1]
        for r in c["loc"]:
            rect = fitz.Rect(r)
            rect.x0 -= 1.5
            rect.x1 += 1.5
            page.draw_rect(rect, color=None, fill=(1.0, 0.76, 0.18), fill_opacity=0.33, overlay=True)
        png = page.get_pixmap(matrix=fitz.Matrix(min(zoom, 3), min(zoom, 3)), alpha=False).tobytes("png")
    return Response(png, media_type="image/png", headers={"Cache-Control": "max-age=300"})


@app.get("/api/file/{doc_id}")
def raw_file(doc_id: str):
    p = _lib_path(_doc_source(doc_id))
    media = "application/pdf" if p.suffix.lower() == ".pdf" else "text/plain; charset=utf-8"
    return FileResponse(p, media_type=media, content_disposition_type="inline", filename=p.name)


# ----------------------------------------------------------------------------- UI
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        f = (DIST / path).resolve()
        if path and f.is_file() and DIST.resolve() in f.parents:
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
