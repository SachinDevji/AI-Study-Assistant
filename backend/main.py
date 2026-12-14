import os, json, re, asyncio, httpx
from collections import Counter
from typing import Literal
from fastapi import FastAPI, UploadFile, File, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from modules.rag_engine import RAGEngine
from modules.citations import verify_citations, verify_item_citations
from auth import init_db, register, login, current_user, logout, reset_password, rotate_recovery_code
from config import DATA_DIR, OLLAMA_URL, MODEL_NAME, ALLOWED_ORIGINS, MAX_UPLOAD_BYTES

app = FastAPI(title="Local AI Study Assistant")
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)

ALLOWED_EXTENSIONS = {".pdf", ".pptx"}
init_db()
_engines = {}


def user_rag(user=Depends(current_user)):
    user_id = user["id"]
    if user_id not in _engines:
        folder = os.path.join(DATA_DIR, "users", str(user_id), "vector_index")
        _engines[user_id] = RAGEngine(os.path.join(folder, "docs.faiss"), os.path.join(folder, "chunks.json"))
    return _engines[user_id]


def user_upload_dir(user):
    folder = os.path.join(DATA_DIR, "users", str(user["id"]), "uploads")
    os.makedirs(folder, exist_ok=True)
    return folder


class Credentials(BaseModel):
    username: str
    password: str


class ResetRequest(BaseModel):
    username: str
    recovery_code: str
    new_password: str


@app.post("/api/auth/register")
def register_user(credentials: Credentials):
    return register(credentials.username, credentials.password)


@app.post("/api/auth/login")
def login_user(credentials: Credentials):
    return login(credentials.username, credentials.password)


@app.post("/api/auth/reset-password")
def reset_user_password(req: ResetRequest):
    return reset_password(req.username, req.recovery_code, req.new_password)


@app.post("/api/auth/recovery-code")
def issue_recovery_code(user=Depends(current_user)):
    return rotate_recovery_code(user["id"])


@app.get("/api/auth/me")
def get_me(user=Depends(current_user)):
    return user


@app.post("/api/auth/logout")
def logout_user(user=Depends(current_user), _=Depends(logout)):
    return {"ok": True}

CONTEXT_WINDOW_TOKENS = 4096


class ChatRequest(BaseModel):
    question: str
    mode: str = "normal"  # normal, 2-mark, 5-mark, 10-mark
    history: list[dict] = []
    source: str | None = None
    sources: list[str] | None = None
    continuation_context: str = ""


class HandoffRequest(BaseModel):
    history: list[dict] = []


class StudyRequest(BaseModel):
    feature: Literal["summary", "mcqs", "flashcards"]
    topic: str = ""
    source: str | None = None
    sources: list[str] | None = None
    count: int = Field(default=5, ge=3, le=10)


FOLLOWUP_PATTERN = re.compile(
    r"\b(it|its|they|them|their|this|that|these|those|above|previous|point|more|elaborate|example|why|how so)\b",
    re.IGNORECASE,
)


def _needs_rewrite(question: str) -> bool:
    """Only rewrite short or ambiguous follow-up questions to avoid an extra LLM call."""
    words = question.split()
    return len(words) <= 5 or bool(FOLLOWUP_PATTERN.search(question))


def _extract_json_items(raw_text: str) -> list[dict]:
    """Parse a JSON list or {'items': [...]} payload from an LLM response."""
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text.strip(), flags=re.IGNORECASE)
    candidates = [cleaned]
    obj_match = re.search(r"\{[\s\S]*\}", cleaned)
    arr_match = re.search(r"\[[\s\S]*\]", cleaned)
    if obj_match:
        candidates.append(obj_match.group(0))
    if arr_match:
        candidates.append(arr_match.group(0))

    for text in candidates:
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict) and isinstance(parsed.get("items"), list):
                return [item for item in parsed["items"] if isinstance(item, dict)]
            if isinstance(parsed, list):
                return [item for item in parsed if isinstance(item, dict)]
        except json.JSONDecodeError:
            continue
    return []


def _normalize_mcqs(raw_items: list[dict]) -> list[dict]:
    """Validate and normalize MCQ items returned by the LLM."""
    letter_map = {"A": 0, "B": 1, "C": 2, "D": 3}
    normalized = []
    for item in raw_items:
        question = str(item.get("question", "")).strip()
        options = [str(o).strip() for o in (item.get("options") or []) if str(o).strip()]
        if not question or len(options) != 4:
            continue

        ans_idx = item.get("answer_index")
        if isinstance(ans_idx, str) and ans_idx.strip().isdigit():
            ans_idx = int(ans_idx.strip())
        if not isinstance(ans_idx, int) or not (0 <= ans_idx < 4):
            ans_raw = str(item.get("answer", "")).strip()
            if ans_raw.upper() in letter_map:
                ans_idx = letter_map[ans_raw.upper()]
            elif ans_raw in options:
                ans_idx = options.index(ans_raw)
            else:
                ans_idx = 0

        normalized.append({
            "question": question,
            "options": options,
            "answer_index": ans_idx,
            "explanation": str(item.get("explanation", "")).strip(),
            "citation": str(item.get("citation", "")).strip(),
        })
    return normalized


def _normalize_flashcards(raw_items: list[dict]) -> list[dict]:
    """Validate and normalize flashcard items returned by the LLM."""
    normalized = []
    for item in raw_items:
        front = str(item.get("front", "")).strip()
        back = str(item.get("back", "")).strip()
        if not front or not back:
            continue
        normalized.append({
            "front": front,
            "back": back,
            "citation": str(item.get("citation", "")).strip(),
        })
    return normalized


async def _call_ollama(
    messages: list[dict],
    json_mode: bool = False,
    num_ctx: int = 4096,
    num_predict: int = -1,
) -> str:
    payload = {
        "model": MODEL_NAME,
        "stream": False,
        "keep_alive": "15m",
        "options": {
            "num_ctx": num_ctx,
            "num_predict": num_predict,
            "temperature": 0.2,
            "repeat_penalty": 1.1,
        },
        "messages": messages,
    }
    if json_mode:
        payload["format"] = "json"
    try:
        async with httpx.AsyncClient(timeout=120.0) as client:
            resp = await client.post(OLLAMA_URL, json=payload)
            if resp.status_code != 200:
                raise HTTPException(
                    status_code=502,
                    detail=f"Ollama returned HTTP {resp.status_code}: {resp.text}",
                )
            return resp.json().get("message", {}).get("content", "").strip()
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Failed to reach Ollama at {OLLAMA_URL}: {exc}",
        ) from exc


async def rewrite_query(
    question: str,
    history: list[dict],
    continuation_context: str = "",
) -> str:
    """Turn ambiguous follow-up questions into standalone search queries."""
    valid_history = [
        m for m in history[-4:]
        if isinstance(m.get("role"), str)
        and isinstance(m.get("content"), str)
        and m["content"].strip()
    ]
    if (not valid_history and not continuation_context.strip()) or not _needs_rewrite(question):
        return question
    parts = []
    if continuation_context.strip():
        parts.append(f"PRIOR SUMMARY: {continuation_context.strip()[:300]}")
    parts.extend(f"{m['role'].upper()}: {m['content'][:200]}" for m in valid_history)
    recent = "\n".join(parts)
    payload = {
        "model": MODEL_NAME,
        "stream": False,
        "keep_alive": "15m",
        "options": {"temperature": 0.0, "num_ctx": 768, "num_predict": 40},
        "messages": [
            {
                "role": "system",
                "content": (
                    "Rewrite the user's latest question into a standalone search query using the chat history. "
                    "Output ONLY the rewritten search query, nothing else."
                )
            },
            {"role": "user", "content": f"History:\n{recent}\n\nLatest Question: {question}"}
        ]
    }
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(OLLAMA_URL, json=payload)
            resp.raise_for_status()
            rewritten = resp.json().get("message", {}).get("content", "").strip()
            return rewritten or question
    except Exception:
        return question


@app.get("/api/documents")
def list_documents(rag=Depends(user_rag)):
    counts = Counter(c["source"] for c in rag.chunks)
    return {
        "documents": [
            {
                "filename": name,
                "chunks_indexed": count,
                "sections": rag.list_sections(name),
            }
            for name, count in counts.items()
        ]
    }


@app.delete("/api/documents/{filename}")
async def delete_document(filename: str, user=Depends(current_user), rag=Depends(user_rag)):
    clean_name = os.path.basename(filename).strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Invalid filename.")

    deleted = await asyncio.to_thread(rag.delete_source, clean_name)
    file_path = os.path.join(user_upload_dir(user), clean_name)
    file_existed = os.path.exists(file_path)
    if file_existed:
        os.remove(file_path)

    if not deleted and not file_existed:
        raise HTTPException(status_code=404, detail=f"Document '{clean_name}' not found.")

    return {"deleted": clean_name}


@app.post("/api/upload")
async def upload_document(file: UploadFile = File(...), user=Depends(current_user), rag=Depends(user_rag)):
    filename = os.path.basename(file.filename or "").strip()
    ext = os.path.splitext(filename)[1].lower()
    if not filename or ext not in ALLOWED_EXTENSIONS:
        await file.close()
        raise HTTPException(
            status_code=400,
            detail="Unsupported or empty file. Please upload a .pdf or .pptx file.",
        )

    save_path = os.path.join(user_upload_dir(user), filename)
    try:
        written = 0
        with open(save_path, "wb") as buffer:
            while chunk := await file.read(1024 * 1024):
                written += len(chunk)
                if written > MAX_UPLOAD_BYTES:
                    raise HTTPException(status_code=413, detail=f"File exceeds {MAX_UPLOAD_BYTES // (1024 * 1024)} MB upload limit.")
                buffer.write(chunk)
    except Exception:
        if os.path.exists(save_path):
            os.remove(save_path)
        raise
    finally:
        await file.close()

    count = await asyncio.to_thread(rag.ingest_file, save_path, filename)
    if count == 0:
        if os.path.exists(save_path):
            os.remove(save_path)
        raise HTTPException(
            status_code=400,
            detail="No extractable text was found in the uploaded file.",
        )
    return {"filename": filename, "chunks_indexed": count}


@app.post("/api/chat")
async def chat(req: ChatRequest, rag=Depends(user_rag)):
    question = req.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")

    target_sources = req.sources if req.sources else ([req.source] if req.source else None)
    top_k = 4 if req.mode in ("5-mark", "10-mark") else 3
    if target_sources and len(target_sources) > top_k:
        top_k = min(5, len(target_sources))

    search_query = await rewrite_query(question, req.history, req.continuation_context)
    sources = await asyncio.to_thread(
        rag.retrieve,
        search_query,
        top_k,
        req.source,
        True,
        target_sources,
    )
    context = (
        "\n\n".join(f"[{s['source']}, Page {s['page']}]: {s['text']}" for s in sources)
        if sources
        else "No relevant study notes were found in the indexed documents."
    )

    mode_rules = {
        "2-mark": "Give a crisp 2-4 sentence exam definition (under 80 words) covering only core key terms, without long bulleted lists.",
        "5-mark": "Give a well-structured answer with clear headings and concise bullet points.",
        "10-mark": "Give a comprehensive university exam answer with headings, detailed explanation, comparison table (if applicable), and concrete examples.",
        "normal": "Explain clearly and directly using structured formatting."
    }

    system_prompt = (
        "You are an expert university tutor. Answer the question using ONLY the provided Context.\n"
        "Strict Rules:\n"
        "1. NEVER repeat headings or write duplicate sections.\n"
        "2. When asked to compare and contrast, present a clean Markdown comparison table first. Use the section below the table ONLY for practical real-world examples and deeper insights—do NOT restate the table rows.\n"
        "3. Cite exact sources inline like [Filename, Page X].\n"
        "4. If specific points are missing from the Context, state only what is covered in the notes.\n"
        "5. Always finish your final sentence and citation completely.\n"
        f"Exam format instruction: {mode_rules.get(req.mode, mode_rules['normal'])}"
    )

    continuation_block = (
        f"Previous Chat Continuation Summary:\n{req.continuation_context.strip()}\n\n"
        if req.continuation_context.strip()
        else ""
    )

    payload = {
        "model": MODEL_NAME,
        "stream": True,
        "keep_alive": "15m",
        "options": {
            "num_ctx": CONTEXT_WINDOW_TOKENS,
            "num_predict": -1,
            "temperature": 0.2,
            "repeat_penalty": 1.15
        },
        "messages": [
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": f"{continuation_block}Context:\n{context}\n\nQuestion: {question}",
            }
        ]
    }

    async def event_stream():
        yield f"data: {json.dumps({'type': 'sources', 'sources': sources})}\n\n"
        done_sent = False
        full_response = []
        try:
            async with httpx.AsyncClient(timeout=120.0) as client:
                async with client.stream("POST", OLLAMA_URL, json=payload) as resp:
                    if resp.status_code != 200:
                        err_body = (await resp.aread()).decode("utf-8", errors="replace")
                        yield f"data: {json.dumps({'type': 'error', 'content': f'Ollama returned HTTP {resp.status_code}: {err_body}'})}\n\n"
                    else:
                        async for line in resp.aiter_lines():
                            if not line:
                                continue
                            data = json.loads(line)
                            token = data.get("message", {}).get("content", "")
                            if token:
                                full_response.append(token)
                                yield f"data: {json.dumps({'type': 'token', 'content': token})}\n\n"
                            if data.get("done"):
                                prompt_tokens = int(data.get("prompt_eval_count") or 0)
                                completion_tokens = int(data.get("eval_count") or 0)
                                usage = {
                                    "prompt_tokens": prompt_tokens,
                                    "completion_tokens": completion_tokens,
                                    "total_tokens": prompt_tokens + completion_tokens,
                                    "num_ctx": CONTEXT_WINDOW_TOKENS,
                                    "done_reason": data.get("done_reason"),
                                }
                                yield f"data: {json.dumps({'type': 'usage', 'usage': usage})}\n\n"
                                verification = verify_citations("".join(full_response), sources)
                                yield f"data: {json.dumps({'type': 'verification', 'verification': verification})}\n\n"
                                yield f"data: {json.dumps({'type': 'done'})}\n\n"
                                done_sent = True
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'content': f'Failed to reach Ollama at {OLLAMA_URL}: {exc}'})}\n\n"
        finally:
            if not done_sent:
                if full_response:
                    verification = verify_citations("".join(full_response), sources)
                    yield f"data: {json.dumps({'type': 'verification', 'verification': verification})}\n\n"
                yield f"data: {json.dumps({'type': 'done'})}\n\n"

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@app.post("/api/chat/handoff")
async def create_chat_handoff(req: HandoffRequest, user=Depends(current_user)):
    """Create a concise continuation summary when moving a long chat to a new chat."""
    valid_history = [
        m for m in req.history[-10:]
        if isinstance(m.get("role"), str)
        and isinstance(m.get("content"), str)
        and m["content"].strip()
    ]
    if not valid_history:
        return {"summary": ""}

    transcript = "\n".join(
        f"{m['role'].upper()}: {m['content'][:400]}" for m in valid_history
    )
    fallback = "\n".join(
        f"- {m['role'].capitalize()}: {m['content'][:160].strip()}"
        for m in valid_history[-4:]
    )
    messages = [
        {
            "role": "system",
            "content": (
                "Summarize this study chat into 3-5 concise bullet points capturing the main topics, "
                "key concepts covered, and the latest question so a new chat can seamlessly continue."
            ),
        },
        {"role": "user", "content": transcript},
    ]
    try:
        summary = await _call_ollama(messages, json_mode=False, num_ctx=2048, num_predict=220)
        return {"summary": summary or fallback}
    except HTTPException:
        return {"summary": fallback}


@app.post("/api/study")
async def generate_study_material(req: StudyRequest, rag=Depends(user_rag)):
    target_sources = req.sources if req.sources else ([req.source] if req.source else None)
    sources = await asyncio.to_thread(
        rag.get_study_context, req.topic, req.source, 6, target_sources
    )
    if not sources:
        raise HTTPException(
            status_code=400,
            detail="No matching study notes found. Upload documents or try another topic.",
        )

    context = "\n\n".join(
        f"[{s['source']}, Page {s['page']}]: {s['text']}" for s in sources
    )
    focus = (
        f"Focus specifically on: {req.topic.strip()}. "
        "All Context excerpts below were already filtered for this topic/section—cover ALL of them."
        if req.topic.strip()
        else "Cover the key concepts evenly across all provided Context excerpts."
    )

    if req.feature == "summary":
        messages = [
            {
                "role": "system",
                "content": (
                    "You are an expert university tutor. Create a clear, well-structured Markdown study summary "
                    "using ONLY the provided Context. Include concise headings, key definitions, bullet points, "
                    "and inline source citations like [Filename, Page X]."
                ),
            },
            {"role": "user", "content": f"{focus}\n\nContext:\n{context}"},
        ]
        summary_text = await _call_ollama(messages, json_mode=False)
        return {
            "feature": "summary",
            "summary": summary_text,
            "sources": sources,
            "verification": verify_citations(summary_text, sources),
        }

    if req.feature == "mcqs":
        messages = [
            {
                "role": "system",
                "content": (
                    f"You are an exam question generator. Using ONLY the provided Context, create exactly {req.count} "
                    "multiple-choice questions. Output ONLY valid JSON matching this schema:\n"
                    '{"items": [{"question": "...", "options": ["...", "...", "...", "..."], '
                    '"answer_index": 0, "explanation": "...", "citation": "[Filename, Page X]"}]}'
                ),
            },
            {"role": "user", "content": f"{focus}\n\nContext:\n{context}"},
        ]
        raw = await _call_ollama(messages, json_mode=True)
        items = _normalize_mcqs(_extract_json_items(raw))
        if not items:
            raise HTTPException(
                status_code=502,
                detail="Could not parse generated MCQs from the model output. Please try again.",
            )
        return {
            "feature": "mcqs",
            "items": items,
            "sources": sources,
            "verification": verify_item_citations(items, sources),
        }

    messages = [
        {
            "role": "system",
            "content": (
                f"You are a study flashcard generator. Using ONLY the provided Context, create exactly {req.count} "
                "concise active-recall flashcards. Output ONLY valid JSON matching this schema:\n"
                '{"items": [{"front": "Question or term", "back": "Clear grounded answer", "citation": "[Filename, Page X]"}]}'
            ),
        },
        {"role": "user", "content": f"{focus}\n\nContext:\n{context}"},
    ]
    raw = await _call_ollama(messages, json_mode=True)
    items = _normalize_flashcards(_extract_json_items(raw))
    if not items:
        raise HTTPException(
            status_code=502,
            detail="Could not parse generated flashcards from the model output. Please try again.",
        )
    return {
        "feature": "flashcards",
        "items": items,
        "sources": sources,
        "verification": verify_item_citations(items, sources),
    }
