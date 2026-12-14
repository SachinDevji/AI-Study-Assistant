import os, json, re, pymupdf
import numpy as np
import faiss
from pptx import Presentation
from langchain_text_splitters import RecursiveCharacterTextSplitter
from sentence_transformers import SentenceTransformer, CrossEncoder
from rank_bm25 import BM25Okapi

INDEX_PATH = "data/vector_index/docs.faiss"
CHUNKS_PATH = "data/vector_index/chunks.json"

def tokenize(text: str):
    return re.findall(r"\w+", text.lower())

_ROMAN_VALUES = {"i": 1, "v": 5, "x": 10, "l": 50}
_SECTION_KINDS = r"(unit|chapter|module|part|lesson|section|week)"
_SECTION_NUM = r"(i{1,3}|iv|vi{0,3}|ix|x|xi{0,3}|xiv|xv|\d+)"
SECTION_QUERY_RE = re.compile(
    rf"\b{_SECTION_KINDS}\s*[-:]?\s*{_SECTION_NUM}\b",
    re.IGNORECASE,
)
HEADING_LINE_RE = re.compile(
    rf"(?im)^\s*{_SECTION_KINDS}\s*[-:]?\s*{_SECTION_NUM}\b(?=\s|$|:|-|–|\()"
)
_SECTION_STOPWORDS = re.compile(
    r"\b(summarize|summary|overview|notes|mcqs?|quiz|questions?|flashcards?|cards?|for|of|from|in|on|about|the|all|please|give|me|generate|create|make|explain|what|is|are)\b",
    re.IGNORECASE,
)


def _roman_to_int(token: str) -> int | None:
    t = token.strip().lower()
    if t.isdigit():
        val = int(t)
        return val if 1 <= val <= 50 else None
    total = 0
    prev = 0
    for ch in reversed(t):
        val = _ROMAN_VALUES.get(ch)
        if val is None:
            return None
        total = total - val if val < prev else total + val
        prev = val
    return total if 1 <= total <= 50 else None


def _parse_section_request(text: str) -> tuple[str, int, str] | None:
    match = SECTION_QUERY_RE.search(text or "")
    if not match:
        return None
    kind = match.group(1).lower()
    num = _roman_to_int(match.group(2))
    if num is None:
        return None
    remainder = (text[:match.start()] + " " + text[match.end():]).strip()
    remainder = _SECTION_STOPWORDS.sub(" ", remainder)
    remainder = re.sub(r"[^\w\s]", " ", remainder)
    remainder = " ".join(remainder.split())
    return (kind, num, remainder)

def _extract_shape_text(shape) -> list[str]:
    """Extract text from a PPTX shape, including tables and grouped shapes."""
    parts = []
    if hasattr(shape, "text") and shape.text.strip():
        parts.append(shape.text.strip())
    if getattr(shape, "has_table", False):
        for row in shape.table.rows:
            row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
            if row_text:
                parts.append(row_text)
    if hasattr(shape, "shapes"):
        for sub in shape.shapes:
            parts.extend(_extract_shape_text(sub))
    return parts

def _load_cached_first(model_cls, model_name: str):
    """Load a cached Hugging Face model offline first, falling back to download if missing."""
    try:
        return model_cls(model_name, local_files_only=True)
    except Exception:
        return model_cls(model_name)


class RAGEngine:
    def __init__(self, index_path=INDEX_PATH, chunks_path=CHUNKS_PATH):
        self.index_path = index_path
        self.chunks_path = chunks_path
        self.embedder = _load_cached_first(SentenceTransformer, "all-MiniLM-L6-v2")
        self.reranker = _load_cached_first(CrossEncoder, "cross-encoder/ms-marco-MiniLM-L-6-v2")
        self.dim = 384  # Output dimension of all-MiniLM-L6-v2
        self.splitter = RecursiveCharacterTextSplitter(chunk_size=750, chunk_overlap=120)
        self.chunks = []
        self.index = faiss.IndexFlatIP(self.dim)
        self.bm25 = None
        self._load()

    def _load(self):
        if os.path.exists(self.index_path) and os.path.exists(self.chunks_path):
            self.index = faiss.read_index(self.index_path)
            with open(self.chunks_path, "r", encoding="utf-8") as f:
                self.chunks = json.load(f)
            self._rebuild_bm25()

    def _save(self):
        os.makedirs(os.path.dirname(self.index_path), exist_ok=True)
        faiss.write_index(self.index, self.index_path)
        with open(self.chunks_path, "w", encoding="utf-8") as f:
            json.dump(self.chunks, f, ensure_ascii=False, indent=2)

    def _rebuild_bm25(self):
        if self.chunks:
            tokenized_corpus = [tokenize(c["text"]) for c in self.chunks]
            self.bm25 = BM25Okapi(tokenized_corpus)

    def _remove_source(self, filename: str):
        """Remove existing chunks and vectors for a source before re-indexing."""
        keep_indices = [i for i, c in enumerate(self.chunks) if c["source"] != filename]
        if len(keep_indices) == len(self.chunks):
            return

        new_index = faiss.IndexFlatIP(self.dim)
        kept_chunks = [self.chunks[i] for i in keep_indices]
        if kept_chunks:
            if self.index.ntotal == len(self.chunks):
                vectors = np.array([self.index.reconstruct(i) for i in keep_indices], dtype="float32")
            else:
                vectors = np.array(
                    self.embedder.encode([c["text"] for c in kept_chunks], normalize_embeddings=True),
                    dtype="float32",
                )
            new_index.add(vectors)

        self.index = new_index
        self.chunks = kept_chunks
        self.bm25 = None
        self._rebuild_bm25()

    def ingest_file(self, file_path: str, filename: str):
        ext = os.path.splitext(filename)[1].lower()
        new_chunks = []

        if ext == ".pdf":
            with pymupdf.open(file_path) as doc:
                for page_num, page in enumerate(doc, start=1):
                    text = page.get_text("text").strip()
                    if not text:
                        continue
                    for piece in self.splitter.split_text(text):
                        new_chunks.append({"text": piece, "source": filename, "page": page_num})

        elif ext == ".pptx":
            prs = Presentation(file_path)
            for slide_num, slide in enumerate(prs.slides, start=1):
                parts = []
                for shape in slide.shapes:
                    parts.extend(_extract_shape_text(shape))
                slide_text = "\n".join(parts)
                if slide_text:
                    for piece in self.splitter.split_text(slide_text):
                        new_chunks.append({"text": piece, "source": filename, "page": slide_num})

        if not new_chunks:
            return 0

        self._remove_source(filename)
        vectors = self.embedder.encode([c["text"] for c in new_chunks], normalize_embeddings=True)
        self.index.add(np.array(vectors, dtype="float32"))
        self.chunks.extend(new_chunks)
        self._rebuild_bm25()
        self._save()
        return len(new_chunks)

    def ingest_pdf(self, file_path: str, filename: str):
        return self.ingest_file(file_path, filename)

    def _expand_context(self, idx: int, max_chars: int = 1400) -> str:
        """Stitch current chunk with the next same-page chunk, capped for fast LLM inference."""
        target = self.chunks[idx]
        pieces = []
        for offset in (0, 1):
            neighbor_idx = idx + offset
            if 0 <= neighbor_idx < len(self.chunks):
                neighbor = self.chunks[neighbor_idx]
                if (
                    neighbor["source"] == target["source"]
                    and neighbor["page"] == target["page"]
                ):
                    pieces.append(neighbor["text"])
        merged = pieces[0]
        for nxt in pieces[1:]:
            max_overlap = min(len(merged), len(nxt), 200)
            overlap_len = 0
            for k in range(max_overlap, 15, -1):
                if merged.endswith(nxt[:k]):
                    overlap_len = k
                    break
            merged = (merged + nxt[overlap_len:]) if overlap_len else (merged + "\n" + nxt)
        return merged[:max_chars]

    def delete_source(self, filename: str) -> bool:
        """Delete all indexed chunks and vectors for a source file and persist."""
        if not any(c["source"] == filename for c in self.chunks):
            return False
        self._remove_source(filename)
        self._save()
        return True

    def _extract_headings(self, allowed_sources: set[str] | None = None) -> dict[str, list[tuple[int, str, int, int]]]:
        """Detect section headings (chunk_idx, kind, num, page) per document, filtering TOC pages."""
        per_source_raw: dict[str, list[tuple[int, str, int, int]]] = {}
        page_counts: dict[tuple[str, int], set[tuple[str, int]]] = {}

        for idx, chunk in enumerate(self.chunks):
            src = chunk["source"]
            if allowed_sources and src not in allowed_sources:
                continue
            for match in HEADING_LINE_RE.finditer(chunk["text"]):
                kind = match.group(1).lower()
                num = _roman_to_int(match.group(2))
                if num is None:
                    continue
                per_source_raw.setdefault(src, []).append((idx, kind, num, chunk["page"]))
                page_counts.setdefault((src, chunk["page"]), set()).add((kind, num))

        filtered: dict[str, list[tuple[int, str, int, int]]] = {}
        for src, items in per_source_raw.items():
            non_toc = [item for item in items if len(page_counts.get((src, item[3]), set())) < 3]
            filtered[src] = non_toc if non_toc else items
        return filtered

    def list_sections(self, source: str | None = None) -> list[str]:
        """Return detected section labels (e.g. 'Unit 1', 'Unit 2') for a source or all sources."""
        allowed = {source} if source else None
        headings = self._extract_headings(allowed)
        by_kind: dict[str, set[int]] = {}
        for items in headings.values():
            for _, kind, num, _ in items:
                by_kind.setdefault(kind, set()).add(num)

        has_multi = any(len(nums) >= 2 for nums in by_kind.values())
        seen: list[tuple[str, int]] = []
        for kind, nums in sorted(by_kind.items()):
            if has_multi and len(nums) < 2:
                continue
            for num in sorted(nums):
                seen.append((kind, num))
        return [f"{kind.capitalize()} {num}" for kind, num in seen]

    def _resolve_section_indices(
        self,
        kind: str,
        target_num: int,
        allowed_sources: set[str] | None = None,
    ) -> list[int]:
        """Return chunk indices strictly within the requested section across matching documents."""
        headings_by_src = self._extract_headings(allowed_sources)
        source_ranges: dict[str, tuple[int, int]] = {}
        for idx, chunk in enumerate(self.chunks):
            src = chunk["source"]
            if allowed_sources and src not in allowed_sources:
                continue
            if src not in source_ranges:
                source_ranges[src] = (idx, idx + 1)
            else:
                source_ranges[src] = (source_ranges[src][0], idx + 1)

        matched_indices: list[int] = []
        for src, items in headings_by_src.items():
            kind_items = [item for item in items if item[1] == kind]
            if not kind_items:
                continue
            _, src_end = source_ranges[src]
            for pos, (start_idx, _, num, _) in enumerate(kind_items):
                if num != target_num:
                    continue
                end_idx = src_end
                for nxt_idx, _, nxt_num, _ in kind_items[pos + 1:]:
                    if nxt_num != target_num:
                        end_idx = nxt_idx
                        break
                for idx in range(start_idx, end_idx):
                    if self.chunks[idx]["source"] == src:
                        matched_indices.append(idx)

        return sorted(set(matched_indices))

    def _sample_indices(self, chunk_indices: list[int], max_chunks: int) -> list[dict]:
        """Evenly sample unique-page chunks from an ordered list of chunk indices."""
        if not chunk_indices or max_chunks <= 0:
            return []
        seen_pages = set()
        page_indices = []
        for idx in chunk_indices:
            chunk = self.chunks[idx]
            page_key = (chunk["source"], chunk["page"])
            if page_key not in seen_pages:
                seen_pages.add(page_key)
                page_indices.append(idx)
        if not page_indices:
            return []
        sample_positions = np.linspace(
            0, len(page_indices) - 1, min(max_chunks, len(page_indices)), dtype=int
        )
        return [
            {
                **self.chunks[page_indices[pos]],
                "text": self._expand_context(page_indices[pos]),
            }
            for pos in sample_positions
        ]

    def retrieve(
        self,
        query: str,
        top_k: int = 4,
        source: str | None = None,
        diversify_sources: bool = False,
        sources: list[str] | None = None,
    ):
        if not self.chunks or not query.strip() or top_k <= 0:
            return []

        allowed_sources = set(sources) if sources else ({source} if source else None)
        section_req = _parse_section_request(query)
        section_indices: set[int] | None = None
        effective_query = query
        if section_req:
            resolved = self._resolve_section_indices(section_req[0], section_req[1], allowed_sources)
            if resolved:
                if not section_req[2]:
                    return self._sample_indices(resolved, top_k)
                section_indices = set(resolved)
                effective_query = section_req[2]

        pool_size = max(60, top_k * 15) if (allowed_sources or section_indices) else max(20, top_k * 5)
        candidate_k = min(pool_size, len(self.chunks))

        def matches_source(idx: int) -> bool:
            if not (0 <= idx < len(self.chunks)):
                return False
            if allowed_sources and self.chunks[idx]["source"] not in allowed_sources:
                return False
            if section_indices is not None and idx not in section_indices:
                return False
            return True

        # 1. Dense Semantic Search (FAISS)
        dense_ranks = {}
        if self.index.ntotal > 0:
            q_vec = self.embedder.encode([effective_query], normalize_embeddings=True)
            _, faiss_indices = self.index.search(np.array(q_vec, dtype="float32"), candidate_k)
            dense_ranks = {
                int(idx): rank
                for rank, idx in enumerate(int(i) for i in faiss_indices[0])
                if matches_source(idx)
            }

        # 2. Keyword Search (BM25)
        sparse_ranks = {}
        if self.bm25 is not None:
            bm25_scores = self.bm25.get_scores(tokenize(effective_query))
            bm25_top = [
                int(idx)
                for idx in np.argsort(bm25_scores)[::-1][:candidate_k]
                if matches_source(int(idx)) and bm25_scores[int(idx)] > 0
            ]
            sparse_ranks = {idx: rank for rank, idx in enumerate(bm25_top)}

        # 3. Reciprocal Rank Fusion (RRF)
        rrf_scores = {}
        all_candidates = set(dense_ranks.keys()) | set(sparse_ranks.keys())
        for idx in all_candidates:
            score = 0.0
            if idx in dense_ranks:
                score += 1.0 / (60 + dense_ranks[idx])
            if idx in sparse_ranks:
                score += 1.0 / (60 + sparse_ranks[idx])
            rrf_scores[idx] = score

        rerank_limit = max(8, top_k * 2)
        merged_indices = sorted(rrf_scores.keys(), key=lambda x: rrf_scores[x], reverse=True)[:rerank_limit]
        if not merged_indices:
            if section_indices:
                return self._sample_indices(sorted(section_indices), top_k)
            return []

        # 4. Cross-Encoder Reranking
        pairs = [(effective_query, self.chunks[idx]["text"]) for idx in merged_indices]
        ce_scores = self.reranker.predict(pairs)
        reranked = sorted(
            zip(merged_indices, ce_scores),
            key=lambda x: float(x[1]),
            reverse=True
        )

        # 5. Page Diversity Filtering (+ optional Multi-Source Balancing) + Context Expansion
        results = []
        seen_pages = set()
        selected_indices = []

        if diversify_sources and (not allowed_sources or len(allowed_sources) > 1):
            seen_sources = set()
            for idx, score in reranked:
                chunk = self.chunks[idx]
                src = chunk["source"]
                page_key = (src, chunk["page"])
                if src in seen_sources or page_key in seen_pages:
                    continue
                seen_sources.add(src)
                seen_pages.add(page_key)
                selected_indices.append((idx, score))
                if len(selected_indices) >= top_k:
                    break

        for idx, score in reranked:
            if len(selected_indices) >= top_k:
                break
            chunk = self.chunks[idx]
            page_key = (chunk["source"], chunk["page"])
            if page_key in seen_pages:
                continue
            seen_pages.add(page_key)
            selected_indices.append((idx, score))

        selected_indices.sort(key=lambda x: float(x[1]), reverse=True)
        for idx, score in selected_indices[:top_k]:
            chunk = self.chunks[idx]
            results.append({
                **chunk,
                "text": self._expand_context(idx),
                "score": float(score),
            })

        return results

    def get_study_context(
        self,
        topic: str = "",
        source: str | None = None,
        max_chunks: int = 6,
        sources: list[str] | None = None,
    ):
        """Return topic-focused, section-scoped, or evenly sampled page chunks for summaries/quizzes."""
        if not self.chunks or max_chunks <= 0:
            return []

        allowed_sources = set(sources) if sources else ({source} if source else None)
        if topic.strip():
            return self.retrieve(
                topic.strip(),
                top_k=max_chunks,
                source=source,
                diversify_sources=True,
                sources=sources,
            )

        matching_indices = [
            idx for idx, chunk in enumerate(self.chunks)
            if not allowed_sources or chunk["source"] in allowed_sources
        ]
        return self._sample_indices(matching_indices, max_chunks)
