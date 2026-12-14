import json
import unittest
import secrets
from unittest.mock import AsyncMock, patch
import numpy as np
import faiss
from fastapi.testclient import TestClient

import main
from modules.citations import verify_citations, verify_item_citations
from modules.rag_engine import RAGEngine, _parse_section_request


class CitationVerifierTests(unittest.TestCase):
    def test_verify_citations_statuses(self):
        sources = [
            {"source": "BDAnotes5units.pdf", "page": 2, "text": "5Vs"},
            {"source": "Hadoop.pptx", "page": 4, "text": "HDFS"},
        ]

        full = verify_citations("See [BDAnotes5units.pdf, Page 2] and [Hadoop.pptx, Slide 4].", sources)
        self.assertEqual(full["status"], "verified")
        self.assertEqual(full["total"], 2)
        self.assertEqual(len(full["unverified"]), 0)

        partial = verify_citations("See [BDAnotes5units.pdf, Page 2] and [BDAnotes5units.pdf, Page 99].", sources)
        self.assertEqual(partial["status"], "partial")
        self.assertEqual(len(partial["verified"]), 1)
        self.assertEqual(len(partial["unverified"]), 1)

        bad = verify_citations("See [Unknown.pdf, Page 1].", sources)
        self.assertEqual(bad["status"], "unverified")

        none = verify_citations("Answer without inline citations.", sources)
        self.assertEqual(none["status"], "none")

    def test_verify_item_citations(self):
        sources = [{"source": "notes.pdf", "page": 1, "text": "test"}]
        items = [{"front": "Q", "back": "A", "citation": "[notes.pdf, Page 1]"}]
        res = verify_item_citations(items, sources)
        self.assertEqual(res["status"], "verified")


class JsonNormalizationTests(unittest.TestCase):
    def test_extract_and_normalize_mcqs(self):
        raw = """```json
        {"items": [{"question": "What is Volume?", "options": ["Scale", "Speed", "Variety", "Value"], "answer": "A", "explanation": "Data scale", "citation": "[notes.pdf, Page 2]"}]}
        ```"""
        items = main._normalize_mcqs(main._extract_json_items(raw))
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["answer_index"], 0)

    def test_extract_and_normalize_flashcards(self):
        raw = '{"items": [{"front": "HDFS", "back": "Hadoop Distributed File System", "citation": "[notes.pdf, Page 38]"}]}'
        cards = main._normalize_flashcards(main._extract_json_items(raw))
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["front"], "HDFS")


class MultiDocRetrievalTests(unittest.TestCase):
    def test_diversify_sources_includes_multiple_documents(self):
        rag = RAGEngine.__new__(RAGEngine)
        rag.dim = 4
        rag.chunks = [
            {"source": "docA.pdf", "page": 1, "text": "Big data volume scale"},
            {"source": "docA.pdf", "page": 2, "text": "Big data velocity speed"},
            {"source": "docB.pptx", "page": 1, "text": "Big data variety formats"},
        ]
        vecs = np.array(
            [
                [1.0, 0.0, 0.0, 0.0],
                [0.95, 0.05, 0.0, 0.0],
                [0.9, 0.1, 0.0, 0.0],
            ],
            dtype="float32",
        )
        rag.index = faiss.IndexFlatIP(4)
        rag.index.add(vecs)
        rag.bm25 = None

        class StubEmbedder:
            def encode(self, texts, normalize_embeddings=True):
                return np.array([[1.0, 0.0, 0.0, 0.0]], dtype="float32")

        class StubReranker:
            def predict(self, pairs):
                return [0.95, 0.90, 0.85][: len(pairs)]

        rag.embedder = StubEmbedder()
        rag.reranker = StubReranker()

        results = rag.retrieve("big data", top_k=2, diversify_sources=True)
        sources = {r["source"] for r in results}
        self.assertEqual(sources, {"docA.pdf", "docB.pptx"})

        scoped = rag.retrieve("big data", top_k=2, source="docB.pptx")
        self.assertEqual(len(scoped), 1)
        self.assertEqual(scoped[0]["source"], "docB.pptx")

        multi_scoped = rag.retrieve("big data", top_k=2, diversify_sources=True, sources=["docA.pdf", "docB.pptx"])
        self.assertEqual({r["source"] for r in multi_scoped}, {"docA.pdf", "docB.pptx"})

    def test_needs_rewrite_heuristic(self):
        self.assertFalse(main._needs_rewrite("What are the 5Vs of Big Data in analytics?"))
        self.assertTrue(main._needs_rewrite("Explain point 2"))
        self.assertTrue(main._needs_rewrite("Can you elaborate on that concept?"))

    def test_section_parsing_and_boundary_resolution(self):
        self.assertEqual(_parse_section_request("unit 1"), ("unit", 1, ""))
        self.assertEqual(_parse_section_request("Summary of Unit IV"), ("unit", 4, ""))
        self.assertEqual(_parse_section_request("5Vs in chapter 2"), ("chapter", 2, "5Vs"))

        rag = RAGEngine.__new__(RAGEngine)
        rag.dim = 4
        rag.index = faiss.IndexFlatIP(4)
        rag.bm25 = None
        rag.chunks = [
            {"source": "notes.pdf", "page": 1, "text": "Unit I\nBig Data intro"},
            {"source": "notes.pdf", "page": 2, "text": "5Vs of Big Data"},
            {"source": "notes.pdf", "page": 3, "text": "Unit II\nHadoop HDFS"},
            {"source": "notes.pdf", "page": 4, "text": "MapReduce details\nQuestions for Unit I review"},
            {"source": "notes.pdf", "page": 5, "text": "Unit III\nSpark"},
        ]

        self.assertEqual(rag.list_sections("notes.pdf"), ["Unit 1", "Unit 2", "Unit 3"])
        u1 = rag.get_study_context("unit 1", source="notes.pdf", max_chunks=5)
        self.assertEqual([c["page"] for c in u1], [1, 2])
        u2 = rag.get_study_context("unit 2", source="notes.pdf", max_chunks=5)
        self.assertEqual([c["page"] for c in u2], [3, 4])
        u3 = rag.get_study_context("summary of unit iii", source="notes.pdf", max_chunks=5)
        self.assertEqual([c["page"] for c in u3], [5])


class ApiEndpointTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)
        username = "test" + secrets.token_hex(5) + "@example.com"
        response = self.client.post("/api/auth/register", json={"username": username, "password": "test-password-123"})
        self.assertEqual(response.status_code, 200)
        self.client.headers.update({"Authorization": "Bearer " + response.json()["token"]})
        self.rag = main.user_rag(response.json()["user"])

    def test_auth_required_and_sessions(self):
        unauthenticated = TestClient(main.app)
        self.assertEqual(unauthenticated.get("/api/documents").status_code, 401)
        self.assertEqual(unauthenticated.post("/api/chat", json={"question": "Hi"}).status_code, 401)
        self.assertEqual(self.client.post("/api/auth/logout").status_code, 200)
        self.assertEqual(self.client.get("/api/documents").status_code, 401)

    def test_recovery_code_resets_password_once(self):
        username = "recover" + secrets.token_hex(5) + "@example.com"
        created = self.client.post("/api/auth/register", json={"username": username, "password": "old-password-123"}).json()
        old_headers = {"Authorization": "Bearer " + created["token"]}
        reset = self.client.post("/api/auth/reset-password", json={"username": username, "recovery_code": created["recovery_code"], "new_password": "new-password-123"})
        self.assertEqual(reset.status_code, 200)
        self.assertNotEqual(reset.json()["recovery_code"], created["recovery_code"])
        self.assertEqual(self.client.get("/api/documents", headers=old_headers).status_code, 401)
        self.assertEqual(self.client.post("/api/auth/login", json={"username": username, "password": "old-password-123"}).status_code, 401)
        self.assertEqual(self.client.post("/api/auth/login", json={"username": username, "password": "new-password-123"}).status_code, 200)
        self.assertEqual(self.client.post("/api/auth/reset-password", json={"username": username, "recovery_code": created["recovery_code"], "new_password": "another-password"}).status_code, 400)

    def test_documents_and_validation(self):
        res = self.client.get("/api/documents")
        self.assertEqual(res.status_code, 200)
        self.assertIn("documents", res.json())

        bad_upload = self.client.post("/api/upload", files={"file": ("bad.txt", b"hi", "text/plain")})
        self.assertEqual(bad_upload.status_code, 400)

        bad_chat = self.client.post("/api/chat", json={"question": "   "})
        self.assertEqual(bad_chat.status_code, 400)

        missing_del = self.client.delete("/api/documents/does_not_exist_12345.pdf")
        self.assertEqual(missing_del.status_code, 404)

        with patch("main.MAX_UPLOAD_BYTES", 2):
            oversized = self.client.post("/api/upload", files={"file": ("large.pdf", b"more than two bytes", "application/pdf")})
        self.assertEqual(oversized.status_code, 413)

    def test_study_endpoint_with_verification(self):
        mcq_json = json.dumps({
            "items": [{
                "question": "What is Volume?",
                "options": ["Scale", "Speed", "Format", "Quality"],
                "answer": "A",
                "explanation": "Scale of data.",
                "citation": "[BDAnotes5units.pdf, Page 2]",
            }]
        })
        fake_sources = [{"source": "BDAnotes5units.pdf", "page": 2, "text": "Volume is scale"}]

        with patch.object(self.rag, "get_study_context", return_value=fake_sources), patch(
            "main._call_ollama",
            new=AsyncMock(return_value="## Summary\n- Volume [BDAnotes5units.pdf, Page 2]"),
        ):
            r_sum = self.client.post("/api/study", json={"feature": "summary", "topic": "5Vs"})
            self.assertEqual(r_sum.status_code, 200)
            self.assertEqual(r_sum.json()["verification"]["status"], "verified")

        with patch.object(self.rag, "get_study_context", return_value=fake_sources), patch(
            "main._call_ollama", new=AsyncMock(return_value=mcq_json)
        ):
            r_mcq = self.client.post("/api/study", json={"feature": "mcqs", "topic": "5Vs", "count": 5})
            self.assertEqual(r_mcq.status_code, 200)
            self.assertEqual(r_mcq.json()["items"][0]["answer_index"], 0)
            self.assertEqual(r_mcq.json()["verification"]["status"], "verified")

    def test_chat_handoff_endpoint(self):
        history = [
            {"role": "user", "content": "What are the 5Vs of Big Data?"},
            {"role": "assistant", "content": "Volume, Velocity, Variety, Veracity, Value."},
        ]
        with patch("main._call_ollama", new=AsyncMock(return_value="- Covered 5Vs of Big Data")):
            r = self.client.post("/api/chat/handoff", json={"history": history})
            self.assertEqual(r.status_code, 200)
            self.assertIn("5Vs", r.json()["summary"])

        # Fallback when Ollama fails
        from fastapi import HTTPException
        with patch("main._call_ollama", new=AsyncMock(side_effect=HTTPException(status_code=502, detail="down"))):
            r_fb = self.client.post("/api/chat/handoff", json={"history": history})
            self.assertEqual(r_fb.status_code, 200)
            self.assertIn("5Vs", r_fb.json()["summary"])


if __name__ == "__main__":
    unittest.main()
