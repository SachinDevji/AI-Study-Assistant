import remarkGfm from "remark-gfm";
import { useState, useRef, useEffect, useCallback } from "react";
import ReactMarkdown from "react-markdown";
import {
  Upload,
  Send,
  BookOpen,
  FileText,
  Sparkles,
  CheckCircle2,
  Loader2,
  X,
  MessageSquare,
  ListChecks,
  Layers,
  BookMarked,
  Trash2,
  RotateCcw,
  Plus,
  Paperclip,
  ArrowDown,
  Square,
  AlertTriangle,
  ArrowRight,
} from "lucide-react";
import StudyStudio from "./StudyStudio";
import CitationBadge from "./CitationBadge";
import { API_BASE } from "./api";

const storageKey = (userId) => `ai_study_assistant_chats_v2_${userId}`;
const MAX_CONTEXT_TOKENS = 4096;
const CONTEXT_FULL_THRESHOLD = 0.85;

const INITIAL_MESSAGE = {
  role: "assistant",
  content:
    "Upload PDF or PPTX documents below to chat specifically with them, or ask any question across your indexed study materials.",
  sources: [],
  isWelcome: true,
};

function createNewChat(overrides = {}) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: "New Chat",
    attachedDocs: [],
    continuationContext: "",
    continuedFromTitle: "",
    lastPromptTokens: 0,
    lastTurnTokens: 0,
    contextPopupDismissed: false,
    messages: [INITIAL_MESSAGE],
    updatedAt: Date.now(),
    ...overrides,
  };
}

function estimateChatTokens(chat) {
  if (!chat) return 0;
  const msgChars = (chat.messages || [])
    .filter((m) => !m.isWelcome && m.content)
    .reduce((acc, m) => acc + m.content.length, 0);
  const contChars = (chat.continuationContext || "").length;
  const transcriptTokens = Math.ceil((msgChars + contChars) / 4);
  const promptTokens = chat.lastPromptTokens || 0;
  const turnTokens = chat.lastTurnTokens || 0;
  return Math.max(turnTokens, transcriptTokens + promptTokens);
}

function loadSavedChats(userId) {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch {
    // Ignore corrupted storage
  }
  return null;
}

const markdownComponents = {
  h1: ({ node: _node, ...props }) => (
    <h1 className="text-base font-bold text-slate-100 mt-3 mb-2 first:mt-0" {...props} />
  ),
  h2: ({ node: _node, ...props }) => (
    <h2 className="text-sm font-semibold text-indigo-300 mt-3 mb-1.5 first:mt-0" {...props} />
  ),
  h3: ({ node: _node, ...props }) => (
    <h3 className="text-sm font-medium text-slate-200 mt-2 mb-1 first:mt-0" {...props} />
  ),
  p: ({ node: _node, ...props }) => (
    <p className="text-sm leading-relaxed mb-2 last:mb-0" {...props} />
  ),
  ul: ({ node: _node, ...props }) => (
    <ul className="list-disc pl-5 space-y-1 mb-2 text-sm" {...props} />
  ),
  ol: ({ node: _node, ...props }) => (
    <ol className="list-decimal pl-5 space-y-1 mb-2 text-sm" {...props} />
  ),
  li: ({ node: _node, ...props }) => <li className="leading-relaxed" {...props} />,
  strong: ({ node: _node, ...props }) => (
    <strong className="font-semibold text-white" {...props} />
  ),
  blockquote: ({ node: _node, ...props }) => (
    <blockquote
      className="border-l-2 border-indigo-500 pl-3 italic text-slate-300 my-2 text-sm"
      {...props}
    />
  ),
  code: ({ node: _node, inline, className, children, ...props }) =>
    inline ? (
      <code
        className="bg-slate-800 text-indigo-300 px-1.5 py-0.5 rounded text-xs font-mono"
        {...props}
      >
        {children}
      </code>
    ) : (
      <code
        className={`block bg-slate-950 border border-slate-800 rounded-lg p-3 my-2 text-xs font-mono overflow-x-auto ${className || ""}`}
        {...props}
      >
        {children}
      </code>
    ),
  table: ({ node: _node, ...props }) => (
    <table className="w-full border-collapse border border-slate-700 my-3 text-xs" {...props} />
  ),
  th: ({ node: _node, ...props }) => (
    <th
      className="border border-slate-700 bg-slate-800 px-3 py-2 text-left font-semibold text-indigo-300"
      {...props}
    />
  ),
  td: ({ node: _node, ...props }) => (
    <td className="border border-slate-700 px-3 py-2 align-top text-slate-200" {...props} />
  ),
};

export default function App({ session, onSignOut, onGenerateRecoveryCode }) {
  const authHeaders = { Authorization: `Bearer ${session.token}` };
  const [chats, setChats] = useState(() => loadSavedChats(session.user.id) || [createNewChat()]);
  const [activeChatId, setActiveChatId] = useState(() => {
    const saved = loadSavedChats(session.user.id);
    return saved ? saved[0].id : null;
  });
  const [input, setInput] = useState("");
  const [mode, setMode] = useState("normal");
  const [isStreaming, setIsStreaming] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadedFiles, setUploadedFiles] = useState([]);
  const [documentsStatus, setDocumentsStatus] = useState("loading");
  const [activeSource, setActiveSource] = useState(null);
  const [activeTab, setActiveTab] = useState("chat");
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [contextModalOpen, setContextModalOpen] = useState(false);
  const [continuingChat, setContinuingChat] = useState(false);
  const chatEndRef = useRef(null);
  const chatContainerRef = useRef(null);
  const shouldAutoScrollRef = useRef(true);
  const abortControllerRef = useRef(null);

  const activeChat = chats.find((c) => c.id === activeChatId) || chats[0];
  const messages = activeChat.messages;
  const attachedDocs = activeChat.attachedDocs || [];
  const usedTokens = estimateChatTokens(activeChat);
  const contextRatio = Math.min(1, usedTokens / MAX_CONTEXT_TOKENS);
  const contextPercent = Math.round(contextRatio * 100);

  useEffect(() => {
    if (!activeChatId || !chats.some((c) => c.id === activeChatId)) {
      setActiveChatId(chats[0].id);
    }
  }, [chats, activeChatId]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey(session.user.id), JSON.stringify(chats));
    } catch {
      // Ignore storage quota errors
    }
  }, [chats, session.user.id]);

  const updateChat = useCallback((chatId, updater) => {
    setChats((prev) =>
      prev.map((c) => (c.id === chatId ? { ...updater(c), updatedAt: Date.now() } : c))
    );
  }, []);

  const loadDocuments = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/documents`, { headers: { Authorization: `Bearer ${session.token}` } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data.documents)) {
        setUploadedFiles(data.documents);
        setDocumentsStatus("ready");
      } else {
        throw new Error("Invalid document list");
      }
    } catch {
      setDocumentsStatus("error");
    }
  }, [session.token]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  useEffect(() => {
    if (shouldAutoScrollRef.current) {
      chatEndRef.current?.scrollIntoView({ behavior: isStreaming ? "auto" : "smooth" });
    }
  }, [messages, isStreaming]);

  useEffect(() => {
    shouldAutoScrollRef.current = true;
    setShowScrollBottom(false);
    setContextModalOpen(false);
    chatEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [activeChat.id]);

  const handleChatScroll = () => {
    const el = chatContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 80;
    shouldAutoScrollRef.current = nearBottom;
    setShowScrollBottom(!nearBottom);
  };

  const scrollToBottom = () => {
    shouldAutoScrollRef.current = true;
    setShowScrollBottom(false);
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const handleNewChat = () => {
    if (isStreaming) return;
    const fresh = createNewChat();
    setChats((prev) => [fresh, ...prev]);
    setActiveChatId(fresh.id);
    setActiveSource(null);
    setActiveTab("chat");
  };

  const handleContinueInNewChat = async () => {
    if (isStreaming || continuingChat) return;
    setContinuingChat(true);

    const historyPayload = (activeChat.messages || [])
      .filter((m) => !m.isWelcome && !m.isError && m.content?.trim())
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    let summary = "";
    try {
      const res = await fetch(`${API_BASE}/chat/handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        body: JSON.stringify({ history: historyPayload }),
      });
      if (res.ok) {
        const data = await res.json();
        summary = data.summary || "";
      }
    } catch {
      // Fallback below if backend/Ollama is unreachable
    }

    if (!summary.trim()) {
      summary = historyPayload
        .slice(-4)
        .map((m) => `- **${m.role === "user" ? "User" : "Tutor"}:** ${m.content.slice(0, 140)}`)
        .join("\n");
    }

    const baseTitle = activeChat.title.replace(/^Cont:\s*/i, "");
    const nextTitle = `Cont: ${baseTitle}`.slice(0, 42);
    const docsCopy = [...(activeChat.attachedDocs || [])];
    const continuationNotice = {
      role: "assistant",
      isWelcome: true,
      sources: [],
      content:
        `Continued from **${activeChat.title}**` +
        (docsCopy.length > 0
          ? ` (carrying over ${docsCopy.length} attached ${docsCopy.length === 1 ? "document" : "documents"}).`
          : ".") +
        (summary ? `\n\n**Carried-over summary:**\n${summary}` : ""),
    };

    const continuedChat = createNewChat({
      title: nextTitle,
      attachedDocs: docsCopy,
      continuationContext: summary,
      continuedFromTitle: activeChat.title,
      messages: [continuationNotice],
    });

    setChats((prev) => [continuedChat, ...prev]);
    setActiveChatId(continuedChat.id);
    setContextModalOpen(false);
    setActiveSource(null);
    setActiveTab("chat");
    setContinuingChat(false);
  };

  const handleDeleteChat = (chatId) => {
    if (isStreaming) return;
    setChats((prev) => {
      const remaining = prev.filter((c) => c.id !== chatId);
      if (remaining.length === 0) {
        const fresh = createNewChat();
        setActiveChatId(fresh.id);
        return [fresh];
      }
      if (chatId === activeChat.id) {
        setActiveChatId(remaining[0].id);
      }
      return remaining;
    });
    setActiveSource(null);
  };

  const uploadFilesList = async (files, attachToActiveChat) => {
    const fileList = Array.from(files || []);
    if (fileList.length === 0) return;
    setUploading(true);
    setUploadError("");

    const uploadedNames = [];
    try {
      for (const file of fileList) {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch(`${API_BASE}/upload`, { method: "POST", headers: authHeaders, body: formData });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.detail || `Upload failed for ${file.name} (HTTP ${res.status})`);
        }
        uploadedNames.push(data.filename);
      }
      await loadDocuments();

      if (attachToActiveChat && uploadedNames.length > 0) {
        updateChat(activeChat.id, (chat) => {
          const merged = Array.from(new Set([...(chat.attachedDocs || []), ...uploadedNames]));
          return { ...chat, attachedDocs: merged };
        });
      }
    } catch (err) {
      setUploadError(
        err.message || "Upload failed. Check if FastAPI is running on port 8000."
      );
    } finally {
      setUploading(false);
    }
  };

  const handleSidebarUpload = async (e) => {
    await uploadFilesList(e.target.files, false);
    e.target.value = "";
  };

  const handleChatAttachUpload = async (e) => {
    await uploadFilesList(e.target.files, true);
    e.target.value = "";
  };

  const toggleAttachDoc = (filename) => {
    updateChat(activeChat.id, (chat) => {
      const current = chat.attachedDocs || [];
      const exists = current.includes(filename);
      return {
        ...chat,
        attachedDocs: exists
          ? current.filter((d) => d !== filename)
          : [...current, filename],
      };
    });
  };

  const handleDeleteDocument = async (filename) => {
    setUploadError("");
    try {
      const res = await fetch(`${API_BASE}/documents/${encodeURIComponent(filename)}`, {
        method: "DELETE",
        headers: authHeaders,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Delete failed (HTTP ${res.status})`);
      }
      setChats((prev) =>
        prev.map((c) => ({
          ...c,
          attachedDocs: (c.attachedDocs || []).filter((d) => d !== filename),
        }))
      );
      if (activeSource?.source === filename) setActiveSource(null);
      await loadDocuments();
    } catch (err) {
      setUploadError(err.message || "Failed to delete document.");
    }
  };

  const handleSend = async (e) => {
    e.preventDefault();
    if (!input.trim() || isStreaming) return;

    const targetChatId = activeChat.id;
    const targetSources = attachedDocs.length > 0 ? attachedDocs : null;
    const question = input.trim();
    const recentHistory = messages
      .filter((m) => !m.isWelcome && !m.isError && m.content?.trim())
      .slice(-4)
      .map((m) => ({ role: m.role, content: m.content }));

    setInput("");
    setIsStreaming(true);
    shouldAutoScrollRef.current = true;
    setShowScrollBottom(false);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    updateChat(targetChatId, (chat) => {
      const isFirstQuestion = !chat.messages.some((m) => m.role === "user");
      const nextTitle = isFirstQuestion
        ? question.slice(0, 42) + (question.length > 42 ? "..." : "")
        : chat.title;
      return {
        ...chat,
        title: nextTitle,
        messages: [
          ...chat.messages,
          { role: "user", content: question },
          { role: "assistant", content: "", sources: [] },
        ],
      };
    });

    const updateLastAssistant = (updater) => {
      updateChat(targetChatId, (chat) => {
        const updated = [...chat.messages];
        const last = updated[updated.length - 1];
        if (last && last.role === "assistant") {
          updated[updated.length - 1] = updater(last);
        }
        return { ...chat, messages: updated };
      });
    };

    try {
      const response = await fetch(`${API_BASE}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders },
        signal: controller.signal,
        body: JSON.stringify({
          question,
          mode,
          history: recentHistory,
          sources: targetSources,
          continuation_context: activeChat.continuationContext || "",
        }),
      });

      if (!response.ok || !response.body) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.detail || `Backend returned HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let fullText = "";

      let latestPromptTokens = activeChat.lastPromptTokens || 0;
      let latestTurnTokens = 0;
      let latestDoneReason = null;

      const processBlock = (block) => {
        const lines = block.split("\n");
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          let event;
          try {
            event = JSON.parse(line.slice(6));
          } catch {
            continue;
          }

          if (event.type === "sources") {
            updateLastAssistant((last) => ({ ...last, sources: event.sources || [] }));
          } else if (event.type === "token") {
            fullText += event.content;
            updateLastAssistant((last) => ({ ...last, content: fullText }));
          } else if (event.type === "usage" && event.usage) {
            latestPromptTokens = event.usage.prompt_tokens || 0;
            latestTurnTokens = event.usage.total_tokens || 0;
            latestDoneReason = event.usage.done_reason || null;
            updateChat(targetChatId, (chat) => ({
              ...chat,
              lastPromptTokens: latestPromptTokens,
              lastTurnTokens: latestTurnTokens,
            }));
          } else if (event.type === "verification") {
            updateLastAssistant((last) => ({ ...last, verification: event.verification }));
          } else if (event.type === "error") {
            fullText += (fullText ? "\n\n" : "") + `Error: ${event.content}`;
            updateLastAssistant((last) => ({
              ...last,
              content: fullText,
              isError: true,
            }));
          }
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";

        for (const block of blocks) {
          processBlock(block);
        }
      }

      if (buffer.trim()) {
        processBlock(buffer);
      }

      const estimatedAfter = estimateChatTokens({
        ...activeChat,
        lastPromptTokens: latestPromptTokens,
        lastTurnTokens: latestTurnTokens,
        messages: [
          ...activeChat.messages,
          { role: "user", content: question },
          { role: "assistant", content: fullText },
        ],
      });
      if (
        !activeChat.contextPopupDismissed &&
        (estimatedAfter >= MAX_CONTEXT_TOKENS * CONTEXT_FULL_THRESHOLD ||
          latestDoneReason === "length")
      ) {
        setContextModalOpen(true);
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        updateLastAssistant((last) => ({
          ...last,
          content: err.message || "Error connecting to FastAPI backend.",
          isError: true,
        }));
      }
    } finally {
      abortControllerRef.current = null;
      setIsStreaming(false);
    }
  };

  return (
    <div className="flex h-screen bg-slate-950 text-slate-100 font-sans overflow-hidden">
      {/* Left Sidebar */}
      <aside className="w-72 shrink-0 bg-slate-900 border-r border-slate-800 p-4 flex flex-col gap-4 min-h-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5 text-indigo-400 font-semibold text-lg">
            <BookOpen className="w-6 h-6" />
            <span>Local AI Tutor</span>
          </div>
        </div>
        <div className="flex items-center justify-between text-xs text-slate-400 px-2"><span className="truncate">{session.user.username}</span><button type="button" onClick={onSignOut} className="text-indigo-300 hover:text-white">Sign out</button></div>
        <button type="button" onClick={onGenerateRecoveryCode} className="text-left px-2 text-xs text-slate-400 hover:text-indigo-300">Generate a new recovery code</button>

        {/* New Chat Button */}
        <button
          type="button"
          disabled={isStreaming}
          onClick={handleNewChat}
          className="w-full flex items-center gap-3 hover:bg-slate-800 disabled:opacity-50 text-slate-200 py-2.5 px-3 rounded-xl text-sm font-medium transition"
        >
          <Plus className="w-4 h-4" />
          <span>New Chat</span>
        </button>

        {/* Chat History */}
        <div className="flex flex-col flex-1 min-h-0">
          <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5">
            Chats
          </p>
          <div className="overflow-y-auto space-y-1 pr-1 min-h-0">
            {chats.map((chat) => {
              const isActive = chat.id === activeChat.id;
              return (
                <div
                  key={chat.id}
                  className={`group flex items-center justify-between gap-1.5 rounded-lg px-2.5 py-2 text-xs transition cursor-pointer ${
                    isActive
                      ? "bg-slate-800 text-white border border-slate-700"
                      : "text-slate-300 hover:bg-slate-800/50 border border-transparent"
                  }`}
                  onClick={() => {
                    if (!isStreaming) {
                      setActiveChatId(chat.id);
                      setActiveTab("chat");
                    }
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <MessageSquare className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    <span className="truncate">{chat.title}</span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {chat.attachedDocs?.length > 0 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800/60">
                        {chat.attachedDocs.length}
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={isStreaming}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteChat(chat.id);
                      }}
                      title="Delete chat"
                      aria-label={`Delete ${chat.title}`}
                      className="p-0.5 rounded text-slate-500 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Upload Box */}
        <div>
          <label
            className={`flex flex-col items-center justify-center border-2 border-dashed rounded-xl p-3 transition bg-slate-900/50 ${
              uploading
                ? "border-indigo-500/50 cursor-wait opacity-80"
                : "border-slate-700 hover:border-indigo-500 cursor-pointer"
            }`}
          >
            {uploading ? (
              <Loader2 className="w-5 h-5 text-indigo-400 animate-spin mb-1" />
            ) : (
              <Upload className="w-5 h-5 text-slate-400 mb-1" />
            )}
            <span className="text-xs text-slate-300 font-medium">
              {uploading ? "Indexing Files..." : "Upload Study PDF / PPTX"}
            </span>
            <input
              type="file"
              accept=".pdf,.pptx"
              multiple
              disabled={uploading}
              onChange={handleSidebarUpload}
              className="hidden"
            />
          </label>
          {uploadError && (
            <p className="mt-1.5 text-xs text-rose-400 break-words">{uploadError}</p>
          )}
        </div>

        {/* Answer Mode Selector */}
        <div>
          <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold mb-1.5">
            Exam Answer Mode
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {[
              { id: "normal", label: "Standard" },
              { id: "2-mark", label: "2-Mark" },
              { id: "5-mark", label: "5-Mark" },
              { id: "10-mark", label: "10-Mark" },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setMode(item.id)}
                className={`py-1.5 px-2.5 rounded-lg text-xs font-medium border transition ${
                  mode === item.id
                    ? "bg-indigo-600 border-indigo-500 text-white"
                    : "bg-slate-800/60 border-slate-700 text-slate-300 hover:bg-slate-800"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {/* Indexed Materials */}
        <div className="max-h-48 overflow-y-auto min-h-0 border-t border-slate-800 pt-3">
          <div className="flex items-center justify-between mb-1.5">
            <p className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">Indexed Notes</p>
            <button type="button" onClick={loadDocuments} title="Refresh indexed notes" aria-label="Refresh indexed notes" className="p-1 text-slate-400 hover:text-indigo-300 rounded hover:bg-slate-800"><RotateCcw className="w-3.5 h-3.5" /></button>
          </div>
          {documentsStatus === "error" ? (
            <p className="text-xs text-amber-300">Cannot reach the backend. Start FastAPI and refresh notes.</p>
          ) : documentsStatus === "loading" ? (
            <p className="text-xs text-slate-500">Loading indexed notes...</p>
          ) : uploadedFiles.length === 0 ? (
            <p className="text-xs text-slate-500">No documents indexed yet.</p>
          ) : (
            <div className="space-y-1.5">
              {uploadedFiles.map((doc) => {
                const isAttached = attachedDocs.includes(doc.filename);
                return (
                  <div
                    key={doc.filename}
                    className="flex items-start justify-between gap-1.5 text-xs bg-slate-800/50 p-2 rounded-lg border border-slate-800"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      <span className="text-slate-300 break-all">
                        {doc.filename} ({doc.chunks_indexed})
                      </span>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleAttachDoc(doc.filename)}
                        title={
                          isAttached
                            ? `Detach ${doc.filename} from this chat`
                            : `Attach ${doc.filename} to this chat`
                        }
                        className={`p-1 rounded transition ${
                          isAttached
                            ? "text-indigo-300 bg-indigo-950"
                            : "text-slate-500 hover:text-indigo-300 hover:bg-slate-800"
                        }`}
                      >
                        <Paperclip className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={uploading || isStreaming}
                        onClick={() => handleDeleteDocument(doc.filename)}
                        title={`Delete ${doc.filename} from index`}
                        aria-label={`Remove ${doc.filename}`}
                        className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800 disabled:opacity-40 transition"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* Main Chat / Study Area */}
      <main className="flex-1 flex flex-col min-w-0">
        {/* Top Feature Tabs */}
        <header className="border-b border-slate-800 bg-slate-900/60 px-6 py-2.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-1 overflow-x-auto">
            {[
              { id: "chat", label: "Tutor Chat", icon: MessageSquare },
              { id: "summary", label: "Summary", icon: BookMarked },
              { id: "mcqs", label: "MCQs", icon: ListChecks },
              { id: "flashcards", label: "Flashcards", icon: Layers },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                    activeTab === tab.id
                      ? "bg-indigo-600 text-white"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {activeTab === "chat" && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setContextModalOpen(true)}
                title="View context window usage or continue in a new chat"
                className={`text-xs px-2.5 py-1 rounded-lg border transition ${
                  contextRatio >= CONTEXT_FULL_THRESHOLD
                    ? "bg-rose-950/70 border-rose-700/60 text-rose-300"
                    : contextRatio >= 0.7
                    ? "bg-amber-950/70 border-amber-700/60 text-amber-300"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                Context: {usedTokens.toLocaleString()} / {MAX_CONTEXT_TOKENS.toLocaleString()} ({contextPercent}%)
              </button>
              <span className="text-xs text-slate-400 hidden lg:inline">
                {attachedDocs.length > 0
                  ? `Scoped to ${attachedDocs.length} attached ${attachedDocs.length === 1 ? "doc" : "docs"}`
                  : "Scope: All Indexed Notes"}
              </span>
              <button
                type="button"
                disabled={isStreaming}
                onClick={() => {
                  updateChat(activeChat.id, (chat) => ({
                    ...chat,
                    title: "New Chat",
                    continuationContext: "",
                    continuedFromTitle: "",
                    lastPromptTokens: 0,
                    lastTurnTokens: 0,
                    contextPopupDismissed: false,
                    messages: [INITIAL_MESSAGE],
                  }));
                  setActiveSource(null);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-slate-800 border border-slate-800 disabled:opacity-40 transition"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            </div>
          )}
        </header>

        {activeTab === "chat" ? (
          <>
            <div className="relative flex-1 min-h-0 flex flex-col">
              <div
                ref={chatContainerRef}
                onScroll={handleChatScroll}
                className="flex-1 overflow-y-auto px-4 py-8 md:px-8"
              >
                <div className="max-w-3xl mx-auto space-y-8">
                {messages.map((msg, idx) => (
                <div
                  key={idx}
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`${msg.role === "user" ? "max-w-[85%] rounded-2xl px-4 py-3" : "w-full px-1 py-1"} ${
                      msg.role === "user"
                        ? "bg-indigo-600 text-white"
                        : "text-slate-200"
                    }`}
                  >
                    {msg.role === "assistant" && (
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-indigo-400">
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>AI Tutor</span>
                        </div>
                        <CitationBadge verification={msg.verification} />
                      </div>
                    )}

                    <div className="max-w-none overflow-x-auto">
                      {msg.role === "assistant" && !msg.content && isStreaming ? (
                        <div className="flex items-center gap-2 text-xs text-slate-400">
                          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                          <span>Searching notes and generating answer...</span>
                        </div>
                      ) : (
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                          {msg.content}
                        </ReactMarkdown>
                      )}
                    </div>

                    {msg.role === "assistant" && msg.sources?.length > 0 && (
                      <div className="mt-4 flex flex-wrap gap-2">
                        {msg.sources.map((src, sIdx) => (
                          <button
                            key={`${src.source}-${src.page}-${sIdx}`}
                            type="button"
                            onClick={() => setActiveSource(src)}
                            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 transition"
                          >
                            <FileText className="w-3 h-3 text-indigo-400" />
                            <span>
                              {src.source} · Page {src.page}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
                <div ref={chatEndRef} />
                </div>
              </div>

              {showScrollBottom && (
                <button
                  type="button"
                  onClick={scrollToBottom}
                  aria-label="Jump to latest message"
                  className="absolute bottom-4 left-1/2 -translate-x-1/2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-800/95 hover:bg-slate-700 border border-slate-600 text-xs font-medium text-slate-100 shadow-lg transition"
                >
                  <ArrowDown className="w-3.5 h-3.5 text-indigo-400" />
                  <span>{isStreaming ? "Jump to generating answer" : "Jump to latest"}</span>
                </button>
              )}
            </div>

            {/* ChatGPT-Style Composer with Per-Chat Document Attachments */}
            <div className="bg-slate-950 px-4 pb-5 pt-2 md:px-8">
              <div className="max-w-3xl mx-auto space-y-2.5">
              {attachedDocs.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-400 mr-1">
                    Answering from:
                  </span>
                  {attachedDocs.map((docName) => (
                    <span
                      key={docName}
                      className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-indigo-950/70 border border-indigo-700/60 text-indigo-200"
                    >
                      <FileText className="w-3 h-3 text-indigo-400" />
                      <span className="max-w-48 truncate">{docName}</span>
                      <button
                        type="button"
                        onClick={() => toggleAttachDoc(docName)}
                        aria-label={`Detach ${docName}`}
                        className="hover:text-white"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <form onSubmit={handleSend} className="flex items-center gap-2.5 bg-slate-900 border border-slate-700 rounded-3xl p-2 shadow-lg">
                <label
                  title="Upload PDF/PPTX to this chat"
                  className={`inline-flex items-center justify-center p-3 rounded-full text-slate-300 hover:bg-slate-800 hover:text-indigo-300 transition ${
                    uploading || isStreaming ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                  }`}
                >
                  {uploading ? (
                    <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                  ) : (
                    <Paperclip className="w-4 h-4" />
                  )}
                  <input
                    type="file"
                    accept=".pdf,.pptx"
                    multiple
                    disabled={uploading || isStreaming}
                    onChange={handleChatAttachUpload}
                    className="hidden"
                  />
                </label>

                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={
                    attachedDocs.length > 0
                      ? `Ask about ${attachedDocs.join(", ")}...`
                      : "Attach documents with the paperclip or ask across all notes..."
                  }
                  disabled={isStreaming}
                  className="flex-1 min-w-0 bg-transparent focus:outline-none px-2 py-3 text-sm text-slate-100 placeholder-slate-500 disabled:opacity-60"
                />
                {isStreaming ? (
                  <button
                    type="button"
                    onClick={() => abortControllerRef.current?.abort()}
                    className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-500 text-white px-4 py-3 rounded-xl text-sm font-medium transition"
                  >
                    <Square className="w-4 h-4 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!input.trim()}
                    className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white px-4 py-3 rounded-full text-sm font-medium transition"
                  >
                    <Send className="w-4 h-4" />
                    <span>Send</span>
                  </button>
                )}
              </form>
              </div>
            </div>
          </>
        ) : (
          <StudyStudio
            apiBase={API_BASE}
            authHeaders={authHeaders}
            activeTab={activeTab}
            uploadedFiles={uploadedFiles}
            onSelectSource={setActiveSource}
            markdownComponents={markdownComponents}
          />
        )}
      </main>

      {/* Right Source Context Drawer */}
      {activeSource && (
        <aside className="w-80 shrink-0 bg-slate-900 border-l border-slate-800 p-4 flex flex-col">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-800">
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-wider text-indigo-400 font-semibold">
                Source Excerpt
              </p>
              <p className="text-sm font-medium text-slate-200 truncate">
                {activeSource.source} · Page {activeSource.page}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveSource(null)}
              aria-label="Close source preview"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {typeof activeSource.score === "number" && (
            <p className="text-xs text-slate-400 mt-3">
              Reranker score: <span className="text-slate-200">{activeSource.score.toFixed(2)}</span>
            </p>
          )}

          <div className="mt-3 flex-1 overflow-y-auto text-xs leading-relaxed text-slate-300 whitespace-pre-wrap bg-slate-950/70 border border-slate-800 rounded-xl p-3">
            {activeSource.text}
          </div>
        </aside>
      )}
      {/* Context Window Full / Continue in New Chat Modal */}
      {contextModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div
                  className={`p-2 rounded-xl border ${
                    contextRatio >= CONTEXT_FULL_THRESHOLD
                      ? "bg-rose-950/70 border-rose-700/60 text-rose-400"
                      : "bg-indigo-950/70 border-indigo-700/60 text-indigo-400"
                  }`}
                >
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    {contextRatio >= CONTEXT_FULL_THRESHOLD
                      ? "Chat Context Window Nearly Full"
                      : "Chat Context Usage"}
                  </h2>
                  <p className="text-xs text-slate-400">
                    {usedTokens.toLocaleString()} / {MAX_CONTEXT_TOKENS.toLocaleString()} tokens ({contextPercent}%)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  updateChat(activeChat.id, (c) => ({ ...c, contextPopupDismissed: true }));
                  setContextModalOpen(false);
                }}
                aria-label="Close context modal"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full transition-all ${
                  contextRatio >= CONTEXT_FULL_THRESHOLD
                    ? "bg-rose-500"
                    : contextRatio >= 0.7
                    ? "bg-amber-500"
                    : "bg-indigo-500"
                }`}
                style={{ width: `${contextPercent}%` }}
              />
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              {contextRatio >= CONTEXT_FULL_THRESHOLD
                ? "This chat is approaching the 4,096-token limit. Starting a new chat keeps answers fast and complete while carrying over a summary of this conversation and your attached documents."
                : "You can continue this conversation in a fresh chat anytime—your attached documents and a summary of what you studied so far will be carried over automatically."}
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={continuingChat}
                onClick={() => {
                  updateChat(activeChat.id, (c) => ({ ...c, contextPopupDismissed: true }));
                  setContextModalOpen(false);
                }}
                className="px-3.5 py-2 rounded-xl text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 transition"
              >
                Stay Here
              </button>
              <button
                type="button"
                disabled={continuingChat || isStreaming}
                onClick={handleContinueInNewChat}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white transition"
              >
                {continuingChat ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Preparing New Chat...</span>
                  </>
                ) : (
                  <>
                    <span>Continue in New Chat</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
