import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  FileText,
  Loader2,
  Sparkles,
  RotateCw,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  XCircle,
  RefreshCw,
} from "lucide-react";
import CitationBadge from "./CitationBadge";

const OPTION_LABELS = ["A", "B", "C", "D"];

export default function StudyStudio({
  apiBase,
  authHeaders,
  activeTab,
  uploadedFiles,
  onSelectSource,
  markdownComponents,
}) {
  const [selectedDoc, setSelectedDoc] = useState("");
  const [topic, setTopic] = useState("");
  const [count, setCount] = useState(5);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState({
    summary: null,
    mcqs: null,
    flashcards: null,
  });

  // MCQ state
  const [selectedAnswers, setSelectedAnswers] = useState({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);

  // Flashcard state
  const [cardIndex, setCardIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);

  const handleGenerate = async (e) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError("");

    try {
      const res = await fetch(`${apiBase}/study`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({
          feature: activeTab,
          topic: topic.trim(),
          source: selectedDoc || null,
          count,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Request failed (HTTP ${res.status})`);
      }

      setResults((prev) => ({ ...prev, [activeTab]: data }));
      if (activeTab === "mcqs") {
        setSelectedAnswers({});
        setQuizSubmitted(false);
      } else if (activeTab === "flashcards") {
        setCardIndex(0);
        setFlipped(false);
      }
    } catch (err) {
      setError(err.message || "Failed to generate study material.");
    } finally {
      setLoading(false);
    }
  };

  const currentData = results[activeTab];
  const mcqItems = currentData?.items || [];
  const score = mcqItems.reduce(
    (acc, item, idx) => acc + (selectedAnswers[idx] === item.answer_index ? 1 : 0),
    0
  );

  const flashcards = currentData?.items || [];
  const activeCard = flashcards[cardIndex];

  const renderSources = (sources) => {
    if (!sources?.length) return null;
    return (
      <div className="mt-4 pt-3 border-t border-slate-800 flex flex-wrap gap-2">
        {sources.map((src, idx) => (
          <button
            key={`${src.source}-${src.page}-${idx}`}
            type="button"
            onClick={() => onSelectSource(src)}
            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition"
          >
            <FileText className="w-3 h-3 text-indigo-400" />
            <span>
              {src.source} · Page {src.page}
            </span>
          </button>
        ))}
      </div>
    );
  };

  const availableSections = Array.from(
    new Set(
      uploadedFiles
        .filter((d) => !selectedDoc || d.filename === selectedDoc)
        .flatMap((d) => d.sections || [])
    )
  );

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Controls Bar */}
      <form
        onSubmit={handleGenerate}
        className="border-b border-slate-800 bg-slate-900/40 px-6 py-4 space-y-3"
      >
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1 min-w-44">
            <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Document Scope
            </label>
            <select
              value={selectedDoc}
              onChange={(e) => setSelectedDoc(e.target.value)}
              className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
            >
              <option value="">All Indexed Notes</option>
              {uploadedFiles.map((doc) => (
                <option key={doc.filename} value={doc.filename}>
                  {doc.filename}
                </option>
              ))}
            </select>
          </div>

          <div className="flex-1 min-w-52 flex flex-col gap-1">
            <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Topic / Unit Focus (optional)
            </label>
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g., Unit 1, Unit 2, 5Vs of Big Data, or leave blank"
              className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {activeTab !== "summary" && (
            <div className="flex flex-col gap-1 w-24">
              <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                Count
              </label>
              <select
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
                className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              >
                {[3, 5, 8, 10].map((n) => (
                  <option key={n} value={n}>
                    {n} items
                  </option>
                ))}
              </select>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white px-4 py-2 rounded-lg text-xs font-medium transition"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>
              {loading
                ? "Generating..."
                : activeTab === "summary"
                ? "Generate Summary"
                : activeTab === "mcqs"
                ? "Generate MCQs"
                : "Generate Flashcards"}
            </span>
          </button>
        </div>

        {availableSections.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400 mr-1">Quick units:</span>
            <button
              type="button"
              onClick={() => setTopic("")}
              className={`text-[11px] px-2.5 py-1 rounded-md border transition ${
                !topic.trim()
                  ? "bg-indigo-600 border-indigo-500 text-white"
                  : "bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-800"
              }`}
            >
              All
            </button>
            {availableSections.map((sec) => {
              const active = topic.trim().toLowerCase() === sec.toLowerCase();
              return (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setTopic(sec)}
                  className={`text-[11px] px-2.5 py-1 rounded-md border transition ${
                    active
                      ? "bg-indigo-600 border-indigo-500 text-white"
                      : "bg-slate-950 border-slate-800 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  {sec}
                </button>
              );
            })}
          </div>
        )}
      </form>

      {/* Content Area */}
      <div className="flex-1 overflow-y-auto p-6">
        {error && (
          <div className="mb-4 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-300">
            {error}
          </div>
        )}

        {!currentData && !loading && (
          <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 max-w-md mx-auto">
            <Sparkles className="w-8 h-8 text-indigo-400 mb-3" />
            <p className="text-sm font-medium text-slate-200 mb-1">
              {activeTab === "summary" && "Generate a Grounded Study Summary"}
              {activeTab === "mcqs" && "Practice with Grounded MCQs"}
              {activeTab === "flashcards" && "Active Recall Flashcards"}
            </p>
            <p className="text-xs text-slate-400">
              Choose a document or enter a topic above and click Generate to create{" "}
              {activeTab === "summary"
                ? "structured revision notes"
                : activeTab === "mcqs"
                ? "an interactive quiz"
                : "flip flashcards"}{" "}
              from your indexed materials.
            </p>
          </div>
        )}

        {loading && (
          <div className="flex items-center justify-center py-16 gap-2 text-sm text-slate-400">
            <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
            <span>Synthesizing from your study notes...</span>
          </div>
        )}

        {/* Summary View */}
        {!loading && activeTab === "summary" && currentData?.summary && (
          <div className="max-w-3xl mx-auto bg-slate-900 border border-slate-800 rounded-2xl p-6 text-slate-200">
            <div className="flex items-center justify-between mb-4">
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-400">
                Study Summary
              </span>
              <CitationBadge verification={currentData.verification} />
            </div>
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
              {currentData.summary}
            </ReactMarkdown>
            {renderSources(currentData.sources)}
          </div>
        )}

        {/* MCQs View */}
        {!loading && activeTab === "mcqs" && mcqItems.length > 0 && (
          <div className="max-w-3xl mx-auto space-y-5">
            <div className="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-xl px-4 py-3">
              <div className="text-xs text-slate-300">
                {quizSubmitted ? (
                  <span className="font-semibold text-emerald-400">
                    Score: {score} / {mcqItems.length}
                  </span>
                ) : (
                  <span>
                    Answered {Object.keys(selectedAnswers).length} of {mcqItems.length}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {quizSubmitted ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAnswers({});
                      setQuizSubmitted(false);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Reset Quiz</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setQuizSubmitted(true)}
                    className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium transition"
                  >
                    Check Answers
                  </button>
                )}
              </div>
            </div>

            {mcqItems.map((item, qIdx) => {
              const picked = selectedAnswers[qIdx];
              return (
                <div
                  key={qIdx}
                  className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3"
                >
                  <p className="text-sm font-medium text-slate-100">
                    {qIdx + 1}. {item.question}
                  </p>
                  <div className="space-y-2">
                    {item.options.map((opt, oIdx) => {
                      const isSelected = picked === oIdx;
                      const isCorrect = item.answer_index === oIdx;
                      let style =
                        "bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-600";

                      if (quizSubmitted) {
                        if (isCorrect) {
                          style = "bg-emerald-950/60 border-emerald-500 text-emerald-200";
                        } else if (isSelected) {
                          style = "bg-rose-950/60 border-rose-500 text-rose-200";
                        }
                      } else if (isSelected) {
                        style = "bg-indigo-600/20 border-indigo-500 text-indigo-200";
                      }

                      return (
                        <button
                          key={oIdx}
                          type="button"
                          disabled={quizSubmitted}
                          onClick={() =>
                            setSelectedAnswers((prev) => ({ ...prev, [qIdx]: oIdx }))
                          }
                          className={`w-full text-left flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border text-xs transition ${style}`}
                        >
                          <span>
                            <strong className="mr-2">{OPTION_LABELS[oIdx]}.</strong>
                            {opt}
                          </span>
                          {quizSubmitted && isCorrect && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                          )}
                          {quizSubmitted && isSelected && !isCorrect && (
                            <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {quizSubmitted && (item.explanation || item.citation) && (
                    <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-3.5 py-2.5 text-xs text-slate-300 space-y-1">
                      {item.explanation && <p>{item.explanation}</p>}
                      {item.citation && (
                        <p className="text-indigo-400 font-medium">{item.citation}</p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-slate-400">Retrieved Sources</p>
                <CitationBadge verification={currentData.verification} />
              </div>
              {renderSources(currentData.sources)}
            </div>
          </div>
        )}

        {/* Flashcards View */}
        {!loading && activeTab === "flashcards" && activeCard && (
          <div className="max-w-2xl mx-auto space-y-5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>
                Card {cardIndex + 1} of {flashcards.length}
              </span>
              <span>Click card to flip</span>
            </div>

            <button
              type="button"
              onClick={() => setFlipped((prev) => !prev)}
              className="w-full min-h-64 bg-slate-900 hover:bg-slate-900/80 border border-slate-700 rounded-2xl p-8 flex flex-col items-center justify-center text-center transition cursor-pointer"
            >
              <span className="text-[11px] uppercase tracking-wider font-semibold text-indigo-400 mb-3">
                {flipped ? "Answer" : "Question / Concept"}
              </span>
              <p className="text-base text-slate-100 leading-relaxed max-w-lg">
                {flipped ? activeCard.back : activeCard.front}
              </p>
              {flipped && activeCard.citation && (
                <span className="mt-4 text-xs text-indigo-300">{activeCard.citation}</span>
              )}
            </button>

            <div className="flex items-center justify-between">
              <button
                type="button"
                disabled={cardIndex === 0}
                onClick={() => {
                  setCardIndex((i) => Math.max(0, i - 1));
                  setFlipped(false);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs text-slate-200 transition"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous</span>
              </button>

              <button
                type="button"
                onClick={() => setFlipped((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white transition"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>Flip Card</span>
              </button>

              <button
                type="button"
                disabled={cardIndex === flashcards.length - 1}
                onClick={() => {
                  setCardIndex((i) => Math.min(flashcards.length - 1, i + 1));
                  setFlipped(false);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-xs text-slate-200 transition"
              >
                <span>Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-slate-400">Retrieved Sources</p>
                <CitationBadge verification={currentData.verification} />
              </div>
              {renderSources(currentData.sources)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
