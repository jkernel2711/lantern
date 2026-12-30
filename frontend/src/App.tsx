import { useCallback, useEffect, useRef, useState } from "react";
import { api, streamChat, type Doc, type Health, type IndexStatus, type Message } from "./lib/api";
import { useTheme } from "./lib/theme";
import TopBar from "./components/TopBar";
import Chat from "./components/Chat";
import KnowledgeMap from "./components/KnowledgeMap";
import Drawer from "./components/Drawer";
import SourcePanel from "./components/SourcePanel";
import Library from "./components/Library";
import Chats from "./components/Chats";
import DropOverlay from "./components/DropOverlay";

export interface Conversation { id: string; title: string; messages: Message[]; updated: number }
export type View = "chat" | "map";

const KEY = "lantern.chats.v1";
const uid = () => Math.random().toString(36).slice(2, 10);

function loadChats(): Conversation[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      return (JSON.parse(raw) as Conversation[]).map((c) => ({
        ...c, messages: c.messages.map((m) => ({ ...m, streaming: false, stage: null })),
      }));
    }
    const old = localStorage.getItem("lantern.thread.v2"); // migrate the single v2 thread
    if (old) {
      const messages = JSON.parse(old) as Message[];
      if (messages.length) return [{ id: uid(), title: messages[0].content.slice(0, 80), messages, updated: Date.now() }];
    }
  } catch { /* storage blocked or corrupt */ }
  return [];
}

export default function App() {
  const { theme, toggle } = useTheme();
  const [view, setView] = useState<View>("chat");
  const [chats, setChats] = useState<Conversation[]>(loadChats);
  const [activeId, setActiveId] = useState<string | null>(null); // null = fresh, unsaved chat
  const [health, setHealth] = useState<Health | null>(null);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [chunk, setChunk] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<"library" | "chats" | null>(null);
  const [opts, setOpts] = useState({ rerank: true, rewrite: true });
  const [toast, setToast] = useState<string | null>(null);
  const aborts = useRef(new Map<string, AbortController>());
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const active = chats.find((c) => c.id === activeId) ?? null;
  const messages = active?.messages ?? [];

  const notify = useCallback((msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);

  // ------------------------------------------------------------ persistence
  useEffect(() => {
    try {
      const keep = chats.filter((c) => c.messages.length).sort((a, b) => b.updated - a.updated).slice(0, 50);
      localStorage.setItem(KEY, JSON.stringify(keep.map((c) => ({ ...c, messages: c.messages.slice(-80) }))));
    } catch { /* blocked */ }
  }, [chats]);

  // ------------------------------------------------------------ polling
  const refreshDocs = useCallback(() => api.docs().then(setDocs).catch(() => {}), []);
  useEffect(() => {
    const h = () => api.health().then(setHealth).catch(() => setHealth(null));
    h();
    const t = setInterval(h, 8000);
    return () => clearInterval(t);
  }, []);
  const sig = useRef("");
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const s = await api.status();
        if (!alive) return;
        setStatus(s);
        const next = `${s.busy}|${s.files}|${s.chunks}|${s.done}`;
        if (next !== sig.current) { sig.current = next; refreshDocs(); }
        timer = setTimeout(tick, s.busy ? 700 : 3000);
      } catch {
        timer = setTimeout(tick, 4000);
      }
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
  }, [refreshDocs]);

  // ------------------------------------------------------------ chat plumbing
  const updateChat = (chatId: string, fn: (ms: Message[]) => Message[]) =>
    setChats((cs) => cs.map((c) => (c.id === chatId ? { ...c, messages: fn(c.messages), updated: Date.now() } : c)));
  const patch = (chatId: string, msgId: string, fn: (m: Message) => Message) =>
    updateChat(chatId, (ms) => ms.map((m) => (m.id === msgId ? fn(m) : m)));

  const ask = useCallback(async (question: string, base?: Message[]) => {
    let chatId = activeId;
    const prior = base ?? messages;
    if (!chatId) {
      chatId = uid();
      const fresh: Conversation = { id: chatId, title: question.slice(0, 80), messages: [], updated: Date.now() };
      setChats((cs) => [fresh, ...cs]);
      setActiveId(chatId);
    }
    const id = chatId;
    // a chat that opened with "hi" gets renamed after its first real question
    if (question.split(/\s+/).length > 3) {
      setChats((cs) => cs.map((c) => (c.id === id && c.title.split(/\s+/).length <= 3 ? { ...c, title: question.slice(0, 80) } : c)));
    }
    const history = prior.filter((m) => !m.error && m.content).slice(-6).map((m) => ({ role: m.role, content: m.content }));
    const user: Message = { id: uid(), role: "user", content: question };
    const bot: Message = { id: uid(), role: "assistant", content: "", streaming: true, stage: "retrieve", startedAt: Date.now() };
    updateChat(id, () => [...prior, user, bot]);

    const ctrl = new AbortController();
    aborts.current.set(id, ctrl);
    try {
      await streamChat({ question, history, ...opts }, (e) => {
        if (e.type === "stage") patch(id, bot.id, (m) => ({ ...m, stage: e.stage }));
        else if (e.type === "mode") patch(id, bot.id, (m) => ({ ...m, mode: e.mode, modeTitle: e.title }));
        else if (e.type === "query" && e.rewritten) patch(id, bot.id, (m) => ({ ...m, rewritten: e.query }));
        else if (e.type === "retrieval") {
          const { type: _t, timings, ...retrieval } = e;
          patch(id, bot.id, (m) => ({ ...m, retrieval, timings }));
        } else if (e.type === "token") patch(id, bot.id, (m) => ({ ...m, content: m.content + e.t }));
        else if (e.type === "done") patch(id, bot.id, (m) => ({ ...m, timings: { ...m.timings, ...e.timings }, stats: e.stats, streaming: false, stage: null }));
        else if (e.type === "error") patch(id, bot.id, (m) => ({ ...m, error: e.message, streaming: false, stage: null }));
      }, ctrl.signal);
    } catch (err) {
      const aborted = (err as Error).name === "AbortError";
      patch(id, bot.id, (m) => ({ ...m, error: aborted ? (m.content ? undefined : "Stopped.") : (err as Error).message }));
    } finally {
      patch(id, bot.id, (m) => (m.streaming ? { ...m, streaming: false, stage: null } : m));
      aborts.current.delete(id);
    }
  }, [activeId, messages, opts]);

  const regenerate = useCallback((botId: string) => {
    const i = messages.findIndex((m) => m.id === botId);
    if (i < 1 || messages[i - 1].role !== "user") return;
    ask(messages[i - 1].content, messages.slice(0, i - 1));
  }, [messages, ask]);

  const stop = () => { if (activeId) aborts.current.get(activeId)?.abort(); };
  const newChat = () => { setActiveId(null); setChunk(null); setView("chat"); };
  const openChat = (id: string) => { setActiveId(id); setDrawer(null); setView("chat"); };
  const deleteChat = (id: string) => {
    aborts.current.get(id)?.abort();
    setChats((cs) => cs.filter((c) => c.id !== id));
    if (id === activeId) setActiveId(null);
  };

  const upload = useCallback(async (files: File[]) => {
    const ok = files.filter((f) => /\.(pdf|md|markdown|txt)$/i.test(f.name));
    if (!ok.length) return notify("Only PDF, .md and .txt files are supported");
    notify(`Adding ${ok.length} file${ok.length > 1 ? "s" : ""}…`);
    try {
      const r = await api.upload(ok);
      notify(`Indexing ${r.saved.join(", ")}`);
      refreshDocs();
    } catch (e) {
      notify((e as Error).message);
    }
  }, [notify, refreshDocs]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setChunk(null); setDrawer(null); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); newChat(); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const readyDocs = docs.filter((d) => d.status === "ok");

  return (
    <div className="relative h-full">
      <TopBar
        view={view} setView={setView} theme={theme} toggleTheme={toggle} health={health} status={status}
        docCount={readyDocs.length} chatCount={chats.filter((c) => c.messages.length).length}
        solid={view === "chat" && messages.length > 0}
        onLibrary={() => setDrawer("library")} onChats={() => setDrawer("chats")}
        onNew={messages.length ? newChat : undefined}
      />

      <main className="relative h-full">
        {view === "chat" ? (
          <Chat key={activeId ?? "new"} messages={messages} busy={messages.some((m) => m.streaming)} opts={opts} setOpts={setOpts}
            onAsk={ask} onStop={stop} onCite={setChunk} onRegenerate={regenerate} onCopy={() => notify("Copied")}
            onLibrary={() => setDrawer("library")} docs={readyDocs} health={health} />
        ) : (
          <KnowledgeMap onOpen={setChunk} version={status?.chunks ?? 0} />
        )}
      </main>

      {chunk && (
        <Drawer side="right" onClose={() => setChunk(null)} wide>
          <SourcePanel chunkId={chunk} onClose={() => setChunk(null)} />
        </Drawer>
      )}
      {drawer === "library" && (
        <Drawer side="left" onClose={() => setDrawer(null)}>
          <Library docs={docs} status={status} health={health} onUpload={upload} onChange={refreshDocs} onClose={() => setDrawer(null)} />
        </Drawer>
      )}
      {drawer === "chats" && (
        <Drawer side="left" onClose={() => setDrawer(null)}>
          <Chats chats={chats.filter((c) => c.messages.length)} activeId={activeId} onOpen={openChat}
            onNew={() => { newChat(); setDrawer(null); }} onDelete={deleteChat} onClose={() => setDrawer(null)} />
        </Drawer>
      )}

      <DropOverlay onFiles={upload} />

      {toast && (
        <div className="fade-in fixed bottom-28 left-1/2 z-50 -translate-x-1/2 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
