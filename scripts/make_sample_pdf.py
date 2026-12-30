"""Generate library/samples/rag-field-guide.pdf - a multi-page sample PDF for demos and tests."""
from pathlib import Path
import sys

import pymupdf as fitz

SECTIONS = [
    ("1. What is Retrieval-Augmented Generation?",
     "Retrieval-augmented generation (RAG) answers questions by first searching a document collection and then "
     "giving the most relevant passages to a language model as context. The model is instructed to answer only "
     "from those passages and to cite them. RAG keeps answers grounded in your own data, reduces hallucination, "
     "and lets a small local model answer questions about documents it was never trained on."),
    ("2. Chunking",
     "Documents are split into chunks before indexing. Chunks that are too large waste prompt tokens and blur "
     "the embedding; chunks that are too small lose context. A practical default is 150 to 300 words with a "
     "small overlap of 20 to 40 words so that sentences on a boundary appear in both neighbours. Keeping the "
     "page number and heading with each chunk enables precise citations."),
    ("3. Dense retrieval",
     "An embedding model maps text to a vector so that passages with similar meaning are close together. "
     "Cosine similarity between the query vector and chunk vectors finds semantically related passages even "
     "when they share no words with the question. The nomic-embed-text model expects the prefixes "
     "search_query and search_document, which improves retrieval quality."),
    ("4. Sparse retrieval with BM25",
     "BM25 is a classic keyword ranking function. It rewards rare terms that appear often in a chunk and "
     "normalises for chunk length. BM25 excels at exact matches such as names, error codes, acronyms and "
     "numbers, which dense embeddings often miss."),
    ("5. Hybrid search and Reciprocal Rank Fusion",
     "Hybrid search runs dense and BM25 retrieval together and merges the rankings. Reciprocal Rank Fusion "
     "(RRF) scores each chunk as the sum of 1 divided by (k plus its rank) in each list, with k usually 60. "
     "RRF needs no score normalisation, which is why it is the default fusion method in many systems."),
    ("6. Reranking with a cross-encoder",
     "A cross-encoder reads the query and a candidate passage together and outputs a relevance score. It is "
     "much more accurate than comparing two independent embeddings, but too slow to run over a whole "
     "collection. The standard pattern is to retrieve 20 to 50 candidates cheaply and rerank them, then keep "
     "only the top few. On a CPU, the MiniLM cross-encoder reranks 30 passages in well under a second."),
    ("7. Why context size matters on a CPU",
     "On a laptop CPU, prompt processing (prefill) runs at only a few dozen tokens per second. Sending 2,000 "
     "tokens of context can take close to a minute before the first word appears. Reranking lets the system "
     "send four excellent chunks instead of twelve mediocre ones, which improves both answer quality and "
     "time to first token."),
    ("8. Query rewriting for follow-ups",
     "A follow-up question such as 'what about its memory cost?' is meaningless to a search engine. The "
     "system first asks the language model to rewrite the follow-up into a standalone query using the chat "
     "history, then retrieves with that query."),
    ("9. Evaluating a RAG system",
     "Measure retrieval and generation separately. Retrieval metrics include recall at k and mean reciprocal "
     "rank on a set of question and answer pairs. Generation is judged on faithfulness (every claim supported "
     "by a cited source) and answer relevance. Always inspect failures: most bad answers come from bad "
     "retrieval, not from the language model."),
]


def main(out: Path) -> None:
    doc = fitz.open()
    doc.set_metadata({"title": "RAG Field Guide", "author": "Lantern"})
    page, y = None, 0
    for i, (head, body) in enumerate(SECTIONS):
        if page is None or y > 560:
            page = doc.new_page(width=595, height=842)
            y = 60
            if i == 0:
                page.insert_text((60, y), "RAG Field Guide", fontsize=24, fontname="hebo")
                y += 40
        page.insert_text((60, y), head, fontsize=14, fontname="hebo")
        y += 12
        rect = fitz.Rect(60, y, 535, y + 200)
        rc = page.insert_textbox(rect, body, fontsize=11, fontname="helv", lineheight=1.45)
        used = 200 - rc if rc >= 0 else 200
        y += used + 30
    out.parent.mkdir(parents=True, exist_ok=True)
    doc.save(out)
    print(f"wrote {out} ({len(doc)} pages)")


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "library" / "samples" / "rag-field-guide.pdf"
    main(target)
