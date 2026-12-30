"""Knowledge map: project every chunk embedding to 2D (UMAP, cosine) and auto-label topic clusters."""
from __future__ import annotations

import re
import threading
from collections import Counter

import numpy as np

from .store import store

_cache: dict = {"version": -1, "data": None}
_lock = threading.Lock()

STOP = set("""a about above after again against all also am an and any are as at be because been before being
below between both but by can could did do does doing down during each few for from further had has have having
he her here hers him his how i if in into is it its itself just me more most my no nor not now of off on once only
or other our out over own same she should so some such than that the their them then there these they this those
through to too under until up very was we were what when where which while who whom why will with would you your
yours one two use used using may also however thus can't via per within without get gets got like make made many
much must shall upon page figure table et al eg ie fig vs""".split())


def _normalize(xy: np.ndarray) -> np.ndarray:
    lo, hi = xy.min(0), xy.max(0)
    span = np.where(hi - lo == 0, 1, hi - lo)
    return (xy - lo) / span


def _project(vecs: np.ndarray) -> tuple[np.ndarray, str]:
    n = len(vecs)
    if n >= 15:
        try:
            import umap
            red = umap.UMAP(n_neighbors=min(15, n - 1), min_dist=0.08, metric="cosine", random_state=42)
            return _normalize(red.fit_transform(vecs)), "umap"
        except Exception:  # noqa: BLE001
            pass
    if n < 3:
        return np.full((n, 2), 0.5), "none"
    centered = vecs - vecs.mean(0)
    _, _, vt = np.linalg.svd(centered, full_matrices=False)
    return _normalize(centered @ vt[:2].T), "pca"


def _kmeans(x: np.ndarray, k: int, iters: int = 40, seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    # k-means++ init
    centers = [x[rng.integers(len(x))]]
    for _ in range(1, k):
        d = np.min(((x[:, None] - np.array(centers)[None]) ** 2).sum(-1), axis=1)
        centers.append(x[rng.choice(len(x), p=d / d.sum())] if d.sum() > 0 else x[rng.integers(len(x))])
    c = np.array(centers)
    labels = np.zeros(len(x), dtype=int)
    for _ in range(iters):
        labels = ((x[:, None] - c[None]) ** 2).sum(-1).argmin(1)
        new = np.array([x[labels == j].mean(0) if (labels == j).any() else c[j] for j in range(k)])
        if np.allclose(new, c):
            break
        c = new
    return labels


def _silhouette(x: np.ndarray, labels: np.ndarray, sample: int = 1200, seed: int = 0) -> float:
    if len(x) > sample:
        idx = np.random.default_rng(seed).choice(len(x), sample, replace=False)
        x, labels = x[idx], labels[idx]
    d = np.sqrt(((x[:, None] - x[None]) ** 2).sum(-1))
    ks = np.unique(labels)
    if len(ks) < 2:
        return -1.0
    s = np.zeros(len(x))
    for i in range(len(x)):
        same = labels == labels[i]
        n_same = same.sum() - 1
        if n_same == 0:
            continue
        a = d[i, same].sum() / n_same
        b = min(d[i, labels == k].mean() for k in ks if k != labels[i])
        s[i] = (b - a) / max(a, b, 1e-9)
    return float(s.mean())


def _best_clusters(xy: np.ndarray) -> np.ndarray:
    """Cluster in the 2D UMAP space (as BERTopic does) so topics match what the eye sees;
    choose k by silhouette score."""
    n = len(xy)
    if n < 6:
        return np.zeros(n, dtype=int)
    best, best_s = np.zeros(n, dtype=int), -1.0
    for k in range(2, min(8, n // 3) + 1):
        labels = _kmeans(xy, k, seed=k)
        s = _silhouette(xy, labels)
        if s > best_s + 0.01:  # prefer fewer topics unless more is clearly better
            best, best_s = labels, s
    # relabel so the biggest topic gets slot 0 (stable, size-ordered colors)
    order = np.argsort(-np.bincount(best))
    remap = np.empty_like(order)
    remap[order] = np.arange(len(order))
    return remap[best]


def _tokens(text: str) -> list[str]:
    return [w for w in re.findall(r"[a-zA-Z][a-zA-Z\-]{2,}", text.lower()) if w not in STOP]


def _label_clusters(texts: list[str], labels: np.ndarray, k: int) -> list[list[str]]:
    df = Counter()
    per = [Counter() for _ in range(k)]
    for t, lab in zip(texts, labels):
        toks = _tokens(t)
        per[lab].update(toks)
        df.update(set(toks))
    n = len(texts)
    out = []
    for j in range(k):
        scored = {w: c * np.log(1 + n / df[w]) for w, c in per[j].items() if c >= 2 or n < 30}
        out.append([w for w, _ in sorted(scored.items(), key=lambda kv: kv[1], reverse=True)[:3]])
    return out


def build() -> dict:
    with _lock:
        if _cache["version"] == store.version and _cache["data"] is not None:
            return _cache["data"]
        meta, vecs = store.all_vectors()
        n = len(meta)
        if n == 0:
            data = {"points": [], "clusters": [], "method": "none", "count": 0}
        else:
            # cosine geometry: unit-normalise before both projection and clustering
            vecs = vecs / np.maximum(np.linalg.norm(vecs, axis=1, keepdims=True), 1e-9)
            xy, method = _project(vecs)
            labels = _best_clusters(xy)
            k = int(labels.max()) + 1
            terms = _label_clusters([m["text"] for m in meta], labels, k)
            clusters = []
            for j in range(k):
                idx = np.where(labels == j)[0]
                if len(idx) == 0:
                    continue
                cx, cy = xy[idx].mean(0)
                clusters.append({"id": int(j), "label": " · ".join(terms[j]) or f"topic {j + 1}",
                                 "size": int(len(idx)), "x": float(cx), "y": float(cy)})
            points = [{"id": m["id"], "x": float(xy[i, 0]), "y": float(xy[i, 1]), "cluster": int(labels[i]),
                       "doc_id": m["doc_id"], "title": m["title"], "kind": m["kind"], "page": m["page"],
                       "heading": m["heading"], "snippet": m["text"][:220]} for i, m in enumerate(meta)]
            data = {"points": points, "clusters": clusters, "method": method, "count": n}
        _cache.update(version=store.version, data=data)
        return data
