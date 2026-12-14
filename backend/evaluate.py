"""Retrieval and citation accuracy evaluation script for Local AI Study Assistant."""

import argparse
import asyncio
import json
import httpx
from modules.rag_engine import RAGEngine
from modules.citations import verify_citations

DEFAULT_BENCHMARK = [
    {
        "question": "What are the 5Vs of Big Data?",
        "expected_pages": [1, 2],
        "expected_keywords": ["volume", "velocity", "variety", "veracity", "value"],
    },
    {
        "question": "Why did the NoSQL movement emerge?",
        "expected_pages": [5],
        "expected_keywords": ["nosql", "key-value"],
    },
    {
        "question": "How does HDFS store data across DataNodes and use heartbeats?",
        "expected_pages": [38, 39],
        "expected_keywords": ["hdfs", "datanode", "heartbeat"],
    },
    {
        "question": "What is MapReduce in Hadoop?",
        "expected_pages": [40, 43],
        "expected_keywords": ["mapreduce", "processing"],
    },
]


def evaluate_retrieval(rag: RAGEngine, cases: list[dict], top_k: int = 5) -> dict:
    hits = 0
    rr_sum = 0.0
    kw_recalls = []

    for case in cases:
        results = rag.retrieve(case["question"], top_k=top_k)
        expected_pages = set(case["expected_pages"])

        rank_found = None
        for rank, res in enumerate(results, start=1):
            if res["page"] in expected_pages:
                rank_found = rank
                break

        if rank_found is not None:
            hits += 1
            rr_sum += 1.0 / rank_found

        combined_text = " ".join(r["text"].lower() for r in results)
        expected_kws = case["expected_keywords"]
        matched_kws = sum(1 for kw in expected_kws if kw.lower() in combined_text)
        kw_recall = matched_kws / len(expected_kws) if expected_kws else 1.0
        kw_recalls.append(kw_recall)

        print(
            f"[Retrieval] Q: {case['question']}\n"
            f"  Pages retrieved: {[r['page'] for r in results]} | "
            f"Hit: {rank_found is not None} (rank={rank_found}) | "
            f"Keyword recall: {kw_recall:.0%}"
        )

    total = len(cases)
    return {
        "total_cases": total,
        "hit_rate_at_k": hits / total if total else 0.0,
        "mrr": rr_sum / total if total else 0.0,
        "avg_keyword_recall": sum(kw_recalls) / total if total else 0.0,
    }


async def evaluate_live_citations(cases: list[dict], api_base: str) -> dict:
    verified_count = 0
    total_with_citations = 0

    async with httpx.AsyncClient(timeout=120.0) as client:
        for case in cases:
            resp = await client.post(
                f"{api_base}/chat",
                json={"question": case["question"], "mode": "5-mark", "history": []},
            )
            resp.raise_for_status()
            sources = []
            tokens = []
            verification = None

            for line in resp.text.splitlines():
                if not line.startswith("data: "):
                    continue
                event = json.loads(line[6:])
                if event["type"] == "sources":
                    sources = event["sources"]
                elif event["type"] == "token":
                    tokens.append(event["content"])
                elif event["type"] == "verification":
                    verification = event["verification"]

            answer = "".join(tokens)
            verification = verification or verify_citations(answer, sources)
            if verification["total"] > 0:
                total_with_citations += 1
                if verification["status"] == "verified":
                    verified_count += 1
            print(
                f"[Live Citations] Q: {case['question']} -> "
                f"status={verification['status']} ({len(verification['verified'])}/{verification['total']})"
            )

    return {
        "answered_with_citations": total_with_citations,
        "fully_verified_answers": verified_count,
    }


def main():
    parser = argparse.ArgumentParser(description="Evaluate RAG retrieval and citation accuracy.")
    parser.add_argument("--top-k", type=int, default=5, help="Number of chunks to retrieve")
    parser.add_argument("--live", action="store_true", help="Also test live backend + Ollama citations")
    parser.add_argument("--api-base", default="http://localhost:8000/api", help="Backend API base URL")
    args = parser.parse_args()

    rag = RAGEngine()
    if not rag.chunks:
        print("No indexed chunks found. Upload a study document first.")
        return

    metrics = evaluate_retrieval(rag, DEFAULT_BENCHMARK, top_k=args.top_k)
    print("\n=== Retrieval Summary ===")
    print(json.dumps(metrics, indent=2))

    if args.live:
        live_metrics = asyncio.run(evaluate_live_citations(DEFAULT_BENCHMARK, args.api_base))
        print("\n=== Live Citation Summary ===")
        print(json.dumps(live_metrics, indent=2))


if __name__ == "__main__":
    main()
