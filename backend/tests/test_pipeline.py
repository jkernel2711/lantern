import time

import pytest
from fastapi.testclient import TestClient

from app.store import rrf


def wait_idle(timeout=30):
    from app.indexer import indexer
    t = time.time()
    while time.time() - t < timeout:
        if indexer.q.empty() and not indexer.state["busy"]:
            return
        time.sleep(0.05)
    raise TimeoutError("indexer did not finish")


# ------------------------------------------------------------------------- fusion
def test_rrf_rewards_agreement():
    fused = dict(rrf({"dense": ["a", "b", "c"], "bm25": ["b", "d"]}, k=60))
    assert max(fused, key=fused.get) == "b"           # in both lists -> wins
    assert fused["a"] == pytest.approx(1 / 61)
    assert fused["b"] == pytest.approx(1 / 62 + 1 / 61)


# ------------------------------------------------------------------------- end to end
@pytest.fixture(scope="module")
def client():
    from app.config import settings
    from app.main import app
    settings.ensure_dirs()
    (settings.library_dir / "fusion.md").write_text(
        "# Fusion\n\n## RRF\n\nReciprocal rank fusion merges dense and keyword rankings using k equal to sixty.\n",
        encoding="utf-8")
    (settings.library_dir / "stars.md").write_text(
        "# Stars\n\n## Jupiter\n\nJupiter shows four Galilean moons through a small telescope.\n", encoding="utf-8")
    with TestClient(app) as c:  # lifespan runs the initial scan
        wait_idle()
        yield c


def test_library_indexed(client):
    docs = client.get("/api/docs").json()
    assert {d["title"] for d in docs} == {"Fusion", "Stars"}
    assert all(d["status"] == "ok" and d["chunks"] >= 1 for d in docs)


def test_hybrid_search_finds_the_right_doc(client):
    r = client.post("/api/search", json={"query": "galilean moons telescope", "rerank": False}).json()
    assert r["sources"][0]["title"] == "Stars"
    top = r["candidates"][0]
    assert top["dense_rank"] == 1 and top["bm25_rank"] == 1


def test_chat_streams_events_with_citations(client):
    with client.stream("POST", "/api/chat", json={"question": "what is reciprocal rank fusion", "rerank": False}) as r:
        events = [__import__("json").loads(line) for line in r.iter_lines() if line]
    kinds = [e["type"] for e in events]
    assert kinds[0] == "stage" and "retrieval" in kinds and kinds[-1] == "done"
    retrieval = next(e for e in events if e["type"] == "retrieval")
    assert retrieval["sources"][0]["title"] == "Fusion" and retrieval["sources"][0]["n"] == 1
    answer = "".join(e["t"] for e in events if e["type"] == "token")
    assert "[1]" in answer
    assert "total" in events[-1]["timings"]


def test_follow_up_is_rewritten(client):
    body = {"question": "and what k?", "rerank": False,
            "history": [{"role": "user", "content": "explain RRF"}, {"role": "assistant", "content": "RRF merges rankings [1]."}]}
    with client.stream("POST", "/api/chat", json=body) as r:
        events = [__import__("json").loads(line) for line in r.iter_lines() if line]
    q = next(e for e in events if e["type"] == "query")
    assert q["rewritten"] and q["query"] == "standalone query about fusion"


def test_chunk_detail_and_map(client):
    cid = client.post("/api/search", json={"query": "jupiter", "rerank": False}).json()["sources"][0]["id"]
    c = client.get(f"/api/chunk/{cid}").json()
    assert c["kind"] == "md" and c["doc_lines"] and len(c["loc"]) == 2
    m = client.get("/api/map").json()
    assert m["count"] >= 2 and len(m["points"]) == m["count"]
    assert all(0 <= p["x"] <= 1 and 0 <= p["y"] <= 1 for p in m["points"])


def test_upload_pdf_preview_and_remove(client):
    import pymupdf
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 72), "Lanterns glow amber in the dark night of the archive.", fontsize=12)
    pdf_bytes = doc.tobytes()

    r = client.post("/api/upload", files=[("files", ("glow.pdf", pdf_bytes, "application/pdf"))])
    assert r.status_code == 200
    wait_idle()
    d = next(d for d in client.get("/api/docs").json() if d["source"].endswith("glow.pdf"))
    assert d["kind"] == "pdf" and d["status"] == "ok"

    cid = client.post("/api/search", json={"query": "lanterns amber archive", "rerank": False}).json()["sources"][0]["id"]
    png = client.get(f"/api/preview/{cid}")
    assert png.status_code == 200 and png.content[:8] == b"\x89PNG\r\n\x1a\n"

    assert client.delete(f"/api/docs/{d['doc_id']}").json()["ok"]
    wait_idle()
    assert not any(x["source"].endswith("glow.pdf") for x in client.get("/api/docs").json())
    from app.config import settings
    assert any(p.name.endswith("glow.pdf") for p in (settings.library_dir / ".trash").iterdir())  # never hard-deleted


def test_rejects_unsupported_upload(client):
    r = client.post("/api/upload", files=[("files", ("evil.exe", b"MZ", "application/octet-stream"))])
    assert r.status_code == 400


def test_path_traversal_blocked(client):
    from fastapi import HTTPException
    from app.main import _lib_path
    with pytest.raises(HTTPException):
        _lib_path("../../windows/system32/drivers/etc/hosts")


# ------------------------------------------------------------------------- routing
@pytest.mark.parametrize("q,mode", [
    ("hi", "chat"), ("Thanks!", "chat"), ("who are you?", "chat"),
    ("what documents do I have?", "library"), ("what's in my library", "library"),
    ("what is reciprocal rank fusion", "rag"), ("hi, how does RRF pick k?", "rag"),
])
def test_router(client, q, mode):
    from app.rag import route
    assert route(q, [])[0] == mode


def test_summary_routes_to_matching_doc(client):
    from app.rag import route
    mode, doc = route("summarize the stars notes", [])
    assert mode == "summary" and doc["title"] == "Stars"


def test_library_answer_is_instant_and_lists_docs(client):
    with client.stream("POST", "/api/chat", json={"question": "what documents do I have?"}) as r:
        events = [__import__("json").loads(line) for line in r.iter_lines() if line]
    assert events[0] == {"type": "mode", "mode": "library"}
    text = "".join(e["t"] for e in events if e["type"] == "token")
    assert "Fusion" in text and "Stars" in text


def test_followups_detected():
    from app.rag import needs_rewrite
    h = [{"role": "user", "content": "x"}]
    assert needs_rewrite("why is it better?", h)
    assert needs_rewrite("give an example of the second way", h)
    assert not needs_rewrite("how do I deploy the app to kubernetes in the labs?", h)
    assert not needs_rewrite("why is it better?", [])


def test_compression_respects_budget(monkeypatch):
    from app import rag, rerank
    monkeypatch.setattr(rerank, "available", lambda: True)
    monkeypatch.setattr(rerank, "score", lambda q, texts: [1.0 if "fusion" in t.lower() else 0.0 for t in texts])
    filler = " ".join(f"Sentence number {i} is about nothing in particular." for i in range(60))
    srcs = [{"text": filler + " Rank fusion merges rankings with k equal to sixty."}, {"text": filler}]
    rag.compress("rank fusion", srcs, budget=60)
    assert "fusion" in srcs[0]["context"].lower()
    assert sum(len(s["context"].split()) for s in srcs) <= 60 + 20  # budget + guaranteed best sentence per source
