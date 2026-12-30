import pymupdf

from app.parsing import doc_id_for, pack, parse_file


def test_pack_respects_size_and_overlap():
    units = [(f"w{i} " * 10, i) for i in range(20)]  # 20 units x 10 words
    chunks = pack(units, max_words=50, overlap=10)
    assert all(len(t.split()) <= 50 for t, _ in chunks)
    # consecutive chunks share exactly the overlap unit
    for (_, a), (_, b) in zip(chunks, chunks[1:]):
        assert a[-1] == b[0]
    # every unit is covered
    assert {m for _, metas in chunks for m in metas} == set(range(20))


def test_pack_splits_giant_units():
    chunks = pack([("word " * 500, "x")], max_words=100, overlap=0)
    assert len(chunks) == 5


def test_markdown_headings_title_and_lines(tmp_path):
    md = tmp_path / "note.md"
    md.write_text(
        "---\ntags: [a]\n---\n# My Title\n\nintro text here\n\n## Setup\n\n### Install\n\nrun pip install\n\n"
        "```\n# not a heading\n```\n\n## Usage\n\nuse it\n",
        encoding="utf-8",
    )
    chunks = parse_file(md, "note.md")
    assert {c.title for c in chunks} == {"My Title"}
    by_heading = {c.heading: c for c in chunks}
    assert "Setup > Install" in by_heading
    assert "# not a heading" in by_heading["Setup > Install"].text  # code fence not parsed as heading
    assert "Usage" in by_heading
    start, end = by_heading["Usage"].loc
    assert md.read_text().splitlines()[start - 1] == "use it"
    assert "tags" not in " ".join(c.text for c in chunks)  # front matter stripped


def test_pdf_chunks_keep_pages_and_boxes(tmp_path):
    pdf = tmp_path / "doc.pdf"
    doc = pymupdf.open()
    for n in range(2):
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(50, 50, 550, 800), f"Page {n + 1} text about lanterns. " * 40, fontsize=10)
    doc.save(pdf)

    chunks = parse_file(pdf, "doc.pdf", max_words=120, overlap=20)
    assert {c.page for c in chunks} == {1, 2}
    for c in chunks:
        assert c.kind == "pdf" and c.loc
        x0, y0, x1, y1 = c.loc[0]
        assert 0 <= x0 < x1 and 0 <= y0 < y1
        assert c.id.startswith(doc_id_for("doc.pdf"))


def test_doc_id_is_path_stable():
    assert doc_id_for("a/B.md") == doc_id_for("a\\b.md")
