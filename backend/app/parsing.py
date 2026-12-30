"""Parse PDFs / Markdown into retrieval chunks that remember *where* they came from.

PDF chunks keep the bounding boxes of every line they contain, so the UI can render the
page with the exact passage highlighted. Markdown chunks keep their heading path and
line range.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pymupdf as fitz

# Bump when chunking/cleaning changes: the indexer re-indexes files built by an older parser.
PARSER_VERSION = 2


@dataclass
class Chunk:
    doc_id: str
    source: str        # path relative to the library
    title: str
    kind: str          # "pdf" | "md"
    page: int          # 1-based for PDFs, 0 for markdown
    heading: str       # heading breadcrumb ("Setup > Install") or ""
    text: str
    ord: int
    loc: list[Any] = field(default_factory=list)  # pdf: [[x0,y0,x1,y1], ...]; md: [start_line, end_line]

    @property
    def id(self) -> str:
        return f"{self.doc_id}:{self.ord}"

    @property
    def embed_text(self) -> str:
        """Text sent to the embedder: title + heading give the vector document context."""
        ctx = " > ".join(p for p in (self.title, self.heading) if p)
        return f"{ctx}\n{self.text}" if ctx else self.text

    def row(self) -> dict:
        return {"id": self.id, "doc_id": self.doc_id, "source": self.source, "title": self.title,
                "kind": self.kind, "page": self.page, "heading": self.heading, "text": self.text,
                "ord": self.ord, "loc": json.dumps(self.loc)}


def doc_id_for(rel_path: str) -> str:
    return hashlib.sha1(rel_path.replace("\\", "/").lower().encode()).hexdigest()[:12]


# --------------------------------------------------------------------------- packing

Unit = tuple[str, Any]  # (text, meta)


def _split_long(units: list[Unit], max_words: int) -> list[Unit]:
    out: list[Unit] = []
    for text, meta in units:
        words = text.split()
        if len(words) <= max_words:
            out.append((text, meta))
        else:
            for i in range(0, len(words), max_words):
                out.append((" ".join(words[i : i + max_words]), meta))
    return out


def pack(units: list[Unit], max_words: int, overlap: int) -> list[tuple[str, list[Any]]]:
    """Greedily pack small text units into ~max_words chunks with ~overlap words carried over."""
    units = _split_long([(t, m) for t, m in units if t.strip()], max_words)
    chunks: list[tuple[str, list[Any]]] = []
    cur: list[Unit] = []
    count = 0
    for unit in units:
        n = len(unit[0].split())
        if cur and count + n > max_words:
            chunks.append(_join(cur))
            # carry trailing units as overlap
            carry: list[Unit] = []
            c = 0
            for u in reversed(cur):
                w = len(u[0].split())
                if c + w > overlap:
                    break
                carry.insert(0, u)
                c += w
            cur, count = carry, c
        cur.append(unit)
        count += n
    if cur:  # always holds at least one new (non-overlap) unit
        chunks.append(_join(cur))
    return chunks


def _join(units: list[Unit]) -> tuple[str, list[Any]]:
    text = re.sub(r"[ \t]+", " ", "\n".join(u[0] for u in units)).strip()
    return text, [u[1] for u in units]


# --------------------------------------------------------------------------- PDF

def _norm_line(t: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"\d+", "#", t.lower())).strip()


def _fix_glyphs(t: str) -> str:
    """PDFs with broken font maps yield U+FFFD. Recover the common cases (apostrophes, dashes)."""
    t = re.sub(r"(\w)�(s|t|ll|re|ve|d|m)\b", r"\1'\2", t)
    return t.replace("�", " - ")


def _clean_title(title: str, path: Path) -> str:
    title = _fix_glyphs(title or "").strip()
    if len(title) < 3 or title.lower().startswith(("microsoft word", "untitled")) or " - " in title and len(title) > 80:
        title = path.stem
    return re.sub(r"\s+_\s+", " - ", title).strip()


def parse_pdf(path: Path, rel: str, max_words: int, overlap: int) -> list[Chunk]:
    did = doc_id_for(rel)
    chunks: list[Chunk] = []
    with fitz.open(path) as doc:
        title = _clean_title((doc.metadata or {}).get("title") or path.stem, path)

        # pass 1: lines per page
        pages: list[list[Unit]] = []
        for page in doc:
            units: list[Unit] = []
            for block in page.get_text("dict", sort=True)["blocks"]:
                for line in block.get("lines", []):
                    text = _fix_glyphs("".join(s["text"] for s in line["spans"]).strip())
                    if text:
                        units.append((text, [round(v, 1) for v in line["bbox"]]))
            pages.append(units)

        # pass 2: drop running headers/footers - lines at a page edge that repeat on many pages
        edge: dict[str, int] = {}
        for units in pages:
            for t, _ in {_norm_line(u[0]): u for u in units[:2] + units[-2:]}.items():
                edge[t] = edge.get(t, 0) + 1
        threshold = max(3, int(len(pages) * 0.3))
        boiler = {t for t, n in edge.items() if n >= threshold} if len(pages) >= 4 else set()

        for pno, units in enumerate(pages, start=1):
            keep = [u for i, u in enumerate(units)
                    if not ((i < 2 or i >= len(units) - 2) and _norm_line(u[0]) in boiler)]
            for text, rects in pack(keep, max_words, overlap):
                chunks.append(Chunk(did, rel, title, "pdf", pno, "", _dehyphen(text), len(chunks), rects))
    return chunks


def _dehyphen(text: str) -> str:
    return re.sub(r"(\w)-\n(\w)", r"\1\2", text).replace("\n", " ")


# --------------------------------------------------------------------------- Markdown

HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")


def parse_markdown(path: Path, rel: str, max_words: int, overlap: int) -> list[Chunk]:
    did = doc_id_for(rel)
    raw = path.read_text(encoding="utf-8", errors="replace")
    lines = raw.splitlines()

    # strip YAML front matter but keep line numbers aligned
    start = 0
    if lines and lines[0].strip() == "---":
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                start = i + 1
                break

    title = path.stem.replace("-", " ").replace("_", " ")
    stack: list[tuple[int, str]] = []
    sections: list[tuple[str, list[Unit]]] = []
    cur: list[Unit] = []
    in_fence = False
    first_h1 = True

    def flush():
        if cur:
            sections.append((" > ".join(h for _, h in stack), list(cur)))
            cur.clear()

    for i in range(start, len(lines)):
        line = lines[i]
        if line.strip().startswith("```"):
            in_fence = not in_fence
        m = None if in_fence else HEADING.match(line)
        if m:
            flush()
            level, text = len(m.group(1)), m.group(2).strip()
            if level == 1 and first_h1:
                title, first_h1 = text, False
                stack = []
                continue
            stack = [(lvl, h) for lvl, h in stack if lvl < level] + [(level, text)]
            continue
        if line.strip():
            cur.append((line.rstrip(), i + 1))
    flush()

    chunks: list[Chunk] = []
    for heading, units in sections:
        for text, line_nos in pack(units, max_words, overlap):
            chunks.append(Chunk(did, rel, title, "md", 0, heading, text, len(chunks),
                                [min(line_nos), max(line_nos)]))
    return chunks


def parse_file(path: Path, rel: str, max_words: int = 180, overlap: int = 30) -> list[Chunk]:
    ext = path.suffix.lower()
    if ext == ".pdf":
        return parse_pdf(path, rel, max_words, overlap)
    return parse_markdown(path, rel, max_words, overlap)
