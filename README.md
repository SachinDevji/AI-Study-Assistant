# Local AI Study Assistant

A local-first RAG study assistant built with **FastAPI**, **FAISS + BM25 + Cross-Encoder Reranking**, **Ollama (`qwen2.5:3b`)**, and **React + Tailwind CSS**. Upload `.pdf` or `.pptx` lecture notes, ask grounded exam-style questions across one or multiple documents, generate summaries, practice with interactive MCQs and flashcards, and inspect verified page-level citations.

## Accounts and local data

The app opens on a sign-in page. Create an account with an email address (without underscores) and a password of at least eight characters (without underscores), then sign in. Existing username accounts can still sign in. User accounts and hashed passwords are stored locally in `backend/data/users.sqlite3`. Each account has its own uploads and search index under `backend/data/users/<id>/`. Chat history is stored in that browser's local storage, separated by user ID; it does not sync across browsers. Sessions last seven days and are kept in the browser's session storage, so closing the browser signs out of the frontend.

Account creation shows a recovery code once. Save it securely. The **Forgot password?** form accepts the account email or username, that code, and a new password. A successful reset invalidates all existing sessions and issues a replacement code. Signed-in users with older accounts can select **Generate a new recovery code** in the sidebar. There is no email service or email cost.

Notes indexed before accounts were added remain in the old `backend/data/uploads/` and `backend/data/vector_index/` folders. They are not automatically assigned to a user. Sign in and upload those files to place them in your account.

## Features (Milestones 1–6)

1. **Document Processing**: Uploads `.pdf` (PyMuPDF) and `.pptx` (`python-pptx`, including tables and grouped shapes) with recursive chunking (`750` chars, `120` overlap).
2. **Embeddings & Vector Index**: `sentence-transformers/all-MiniLM-L6-v2` embeddings persisted to `backend/data/vector_index/docs.faiss` and `chunks.json`.
3. **Local LLM Integration**: Streams grounded answers from Ollama (`qwen2.5:3b`) with follow-up query rewriting and exam-answer modes (`Standard`, `2-Mark`, `5-Mark`, `10-Mark`).
4. **Hybrid Retrieval**: Combines FAISS dense search + BM25 keyword search via Reciprocal Rank Fusion (RRF), cross-encoder reranking (`cross-encoder/ms-marco-MiniLM-L-6-v2`), multi-document balancing, page-diversity filtering, and adjacent-chunk context stitching.
5. **Study Studio**: Generate grounded **Summaries**, interactive **MCQs** (with answer checking, score, and explanations), and **Flashcards** scoped to all notes or a specific document/topic.
6. **Citation Verification, Evaluation & UI Polish**:
   - Automatic verification of inline `[Filename, Page X]` citations against retrieved source pages (`Verified` / `Partial` / `Unverified` badges).
   - Document deletion (`DELETE /api/documents/{filename}`), chat document scoping, and Clear Chat controls.
   - Automated unit tests (`backend/tests/test_app.py`) and retrieval/citation evaluation script (`backend/evaluate.py`).

## Prerequisites

- **Python** 3.11+ (existing virtual environment in `backend/venv`)
- **Node.js** 18+ and `npm`
- **Ollama** installed and running on `http://localhost:11434` with `qwen2.5:3b`:
  ```powershell
  ollama pull qwen2.5:3b
  ```

## Private single-server deployment

The included `compose.yaml` runs the React frontend behind Nginx, FastAPI, and Ollama. It binds the web app to `127.0.0.1:8080` on the host for a private test. Install Docker Compose on a Linux server with enough RAM and disk for Ollama and the embedding models, then run from the repository root:

```bash
docker compose up -d --build
docker compose exec ollama ollama pull qwen2.5:3b
```

Open `http://localhost:8080` on the server, or use an SSH tunnel (`ssh -L 8080:localhost:8080 user@server`) and open that address locally. The first document request downloads the embedding and reranking models into the persistent `model_cache` volume. The `study_data` volume holds accounts, uploads, and indexes; the `ollama_data` volume holds the answer model. Back up these volumes, especially `study_data`.

Before public access, put a TLS reverse proxy in front of port 8080, set `PUBLIC_ORIGIN` to the HTTPS origin, and arrange backups and monitoring. The default bind is intentionally local only. Keep the backend and Ollama ports private. One backend worker is configured because the current FAISS indexes are stored on local disk and kept in process memory.

Local development still uses the two-terminal commands below. The frontend dev server proxies `/api` to FastAPI on port 8000. Backend settings can be changed through `STUDY_DATA_DIR`, `OLLAMA_URL`, `OLLAMA_MODEL`, `ALLOWED_ORIGINS`, and `MAX_UPLOAD_MB`.

## Running the Application (Windows PowerShell)

Start the backend and frontend in two separate terminals:

**Terminal 1 — FastAPI Backend (`http://localhost:8000`):**
```powershell
cd C:\Users\sachi\AI_Study_Assistant\backend
.\venv\Scripts\uvicorn.exe main:app --reload --port 8000
```

**Terminal 2 — React + Vite Frontend (`http://localhost:5173`):**
```powershell
cd C:\Users\sachi\AI_Study_Assistant\frontend
npm run dev
```

## API Endpoints

- `GET /api/documents` — List indexed documents and chunk counts.
- `POST /api/upload` — Upload and index a `.pdf` or `.pptx` file (re-uploading replaces prior chunks for that filename).
- `DELETE /api/documents/{filename}` — Remove a document from the FAISS/BM25 index and delete its uploaded file.
- `POST /api/chat` — Stream SSE events (`sources`, `token`, `verification`, `done`, `error`). Supports `mode` and optional `source` scope.
- `POST /api/study` — Generate `summary`, `mcqs`, or `flashcards` with retrieved `sources` and `verification` metadata.

## Testing & Evaluation

**Backend Unit Tests:**
```powershell
cd C:\Users\sachi\AI_Study_Assistant\backend
.\venv\Scripts\python.exe -m unittest discover -s tests -v
```

**Retrieval & Citation Evaluation:**
```powershell
cd C:\Users\sachi\AI_Study_Assistant\backend
.\venv\Scripts\python.exe evaluate.py
# Add --live while backend + Ollama are running to also score live citation verification:
.\venv\Scripts\python.exe evaluate.py --live
```

**Frontend Lint & Build:**
```powershell
cd C:\Users\sachi\AI_Study_Assistant\frontend
npm run lint
npm run build
```
