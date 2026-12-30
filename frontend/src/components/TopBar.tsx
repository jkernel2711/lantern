import { History, Library as LibraryIcon, Moon, SquarePen, Sun } from "lucide-react";
import type { Health, IndexStatus } from "../lib/api";
import type { Theme } from "../lib/theme";
import type { View } from "../App";
import { LanternMark } from "./Hero";

interface Props {
  view: View;
  setView: (v: View) => void;
  theme: Theme;
  toggleTheme: () => void;
  health: Health | null;
  status: IndexStatus | null;
  docCount: number;
  chatCount: number;
  /** true over the working views, where content scrolls underneath the bar */
  solid: boolean;
  onLibrary: () => void;
  onChats: () => void;
  onNew?: () => void;
}

const iconBtn = "flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-full px-2.5 text-muted transition hover:bg-sunken hover:text-ink";

export default function TopBar({ view, setView, theme, toggleTheme, health, status, docCount, chatCount, solid, onLibrary, onChats, onNew }: Props) {
  const o = health?.ollama;
  const ok = !!(o?.ok && o.chat_ready && o.embed_ready);
  // Only speak up when something is wrong; a healthy engine needs no badge.
  const problem = !health ? null : !o?.ok ? "Ollama is offline" : ok ? null : "Models missing";

  return (
    <header className={`absolute inset-x-0 top-0 z-30 ${solid ? "topbar-solid" : ""}`}>
      <div className="relative flex h-16 items-center gap-1 px-4 sm:px-6">
        <button onClick={onNew ?? (() => setView("chat"))} className="flex items-center gap-2 rounded-lg pr-2 text-ink" aria-label="Lantern home">
          <LanternMark size={24} />
          <span className="hidden font-display text-[21px] font-medium tracking-tight sm:inline">Lantern</span>
        </button>

        <nav className="absolute left-1/2 flex -translate-x-1/2 rounded-full border border-line bg-surface/70 p-[3px] text-[13px] backdrop-blur-md">
          {(["chat", "map"] as const).map((v) => (
            <button key={v} onClick={() => setView(v)}
              className={`rounded-full px-4 py-1.5 font-medium transition ${view === v ? "bg-ink text-bg" : "text-muted hover:text-ink"}`}>
              {v === "chat" ? "Ask" : "Map"}
            </button>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-0.5">
          {problem && (
            <span className="mr-2 hidden items-center gap-2 rounded-full bg-bad/10 px-3 py-1 text-[12px] font-medium text-bad md:flex">
              <span className="dot-live h-1.5 w-1.5 rounded-full bg-bad" /> {problem}
            </span>
          )}
          {onNew && view === "chat" && (
            <button onClick={onNew} title="New question (Ctrl K)" aria-label="New question" className={iconBtn}><SquarePen size={17} /></button>
          )}
          <button onClick={onChats} title="Past conversations" aria-label="Past conversations" className={iconBtn}>
            <History size={17} />
            {chatCount > 0 && <span className="text-[12.5px] font-medium tabular-nums">{chatCount}</span>}
          </button>
          <button onClick={onLibrary} title="Library" aria-label="Library" className={`relative ${iconBtn}`}>
            <LibraryIcon size={17} />
            <span className="text-[12.5px] font-medium tabular-nums">{docCount}</span>
            {status?.busy && <span className="dot-live absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-accent" />}
          </button>
          <button onClick={toggleTheme} title={theme === "dark" ? "Day mode" : "Night mode"} aria-label="Toggle theme" className={iconBtn}>
            {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
      </div>

      {/* indexing progress line */}
      {status?.busy && (
        <div className="absolute inset-x-0 bottom-0 h-[2px]">
          {status.total > 0 ? (
            <div className="h-full bg-accent transition-all duration-500" style={{ width: `${Math.max(8, (status.done / status.total) * 100)}%` }} />
          ) : (
            <div className="progress-indeterminate h-full" />
          )}
        </div>
      )}
    </header>
  );
}
