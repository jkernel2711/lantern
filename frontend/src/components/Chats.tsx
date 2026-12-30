import { useMemo, useState } from "react";
import { MessageSquare, Plus, Search, Trash2, X } from "lucide-react";
import type { Conversation } from "../App";

function group(ts: number) {
  const d = new Date(ts), now = new Date();
  const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "This week" : "Earlier";
}

interface Props {
  chats: Conversation[];
  activeId: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export default function Chats({ chats, activeId, onOpen, onNew, onDelete, onClose }: Props) {
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = [...chats]
      .sort((a, b) => b.updated - a.updated)
      .filter((c) => !needle || c.title.toLowerCase().includes(needle) || c.messages.some((m) => m.content.toLowerCase().includes(needle)));
    const out = new Map<string, Conversation[]>();
    list.forEach((c) => { const g = group(c.updated); out.set(g, [...(out.get(g) ?? []), c]); });
    return [...out.entries()];
  }, [chats, q]);

  return (
    <>
      <div className="flex items-start justify-between px-6 pt-6">
        <div>
          <h2 className="font-display text-2xl font-semibold">Chats</h2>
          <p className="mt-1 text-[13px] text-muted">{chats.length} conversation{chats.length === 1 ? "" : "s"} · saved in this browser</p>
        </div>
        <button onClick={onClose} aria-label="Close" className="-mr-2 grid h-9 w-9 place-items-center rounded-full text-muted hover:bg-sunken hover:text-ink">
          <X size={18} />
        </button>
      </div>

      <div className="space-y-2 px-6 pt-5">
        <button onClick={onNew} className="flex w-full items-center justify-center gap-2 rounded-xl bg-ink px-4 py-2.5 text-[13.5px] font-medium text-bg transition hover:opacity-90">
          <Plus size={16} /> New chat <span className="ml-1 rounded bg-bg/15 px-1.5 font-mono text-[10.5px]">Ctrl K</span>
        </button>
        {chats.length > 4 && (
          <label className="flex items-center gap-2 rounded-xl border border-line px-3 py-2">
            <Search size={14} className="text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-faint" />
          </label>
        )}
      </div>

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        {groups.map(([label, list]) => (
          <div key={label} className="mt-3">
            <div className="px-3 pb-1 text-[11px] font-semibold tracking-[0.12em] text-faint uppercase">{label}</div>
            {list.map((c) => {
              const answers = c.messages.filter((m) => m.role === "assistant").length;
              const live = c.messages.some((m) => m.streaming);
              return (
                <div key={c.id} className={`group flex items-center gap-1 rounded-xl transition ${c.id === activeId ? "bg-sunken" : "hover:bg-sunken"}`}>
                  <button onClick={() => onOpen(c.id)} className="flex min-w-0 flex-1 items-start gap-3 px-3 py-2.5 text-left">
                    <MessageSquare size={15} className={`mt-0.5 shrink-0 ${live ? "dot-live text-accent" : "text-faint"}`} />
                    <span className="min-w-0">
                      <span className="block truncate text-[14px] text-ink">{c.title}</span>
                      <span className="block text-[11.5px] text-muted">{answers} answer{answers === 1 ? "" : "s"}</span>
                    </span>
                  </button>
                  <button onClick={() => onDelete(c.id)} title="Delete chat"
                    className="mr-2 rounded-lg p-1.5 text-faint opacity-0 transition group-hover:opacity-100 hover:text-bad focus:opacity-100">
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            })}
          </div>
        ))}
        {!chats.length && <p className="px-3 py-10 text-center text-sm text-muted">No conversations yet. Ask something!</p>}
      </div>
    </>
  );
}
