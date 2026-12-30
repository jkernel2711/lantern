import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type WheelEvent } from "react";
import { Loader2, Map as MapIcon, Maximize2, Search, Table2, X } from "lucide-react";
import { api, sourceLabel, type MapData } from "../lib/api";

// Fixed categorical order from the validated palette (theme-aware CSS vars).
// Topic identity is never color-alone: every topic is direct-labelled and listed.
const color = (i: number) => `var(--s${(i % 8) + 1})`;
const PAD = 70;
type Pt = MapData["points"][number];

export default function KnowledgeMap({ onOpen, version }: { onOpen: (id: string) => void; version: number }) {
  const [data, setData] = useState<MapData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const [hover, setHover] = useState<{ p: Pt; sx: number; sy: number } | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ q: string; ranks: Map<string, number> } | null>(null);
  const [searching, setSearching] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const dragged = useRef(false);

  useEffect(() => {
    setErr(null);
    api.map().then(setData).catch((e) => setErr(String(e.message)));
  }, [version]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [table, data]);

  // extra room at the top for the floating header and search
  const px = (p: { x: number; y: number }) => ({ x: PAD + p.x * (size.w - 2 * PAD), y: PAD + 90 + (1 - p.y) * (size.h - 2 * PAD - 120) });

  const queryPos = useMemo(() => {
    if (!hits || !data) return null;
    let wx = 0, wy = 0, w = 0;
    for (const p of data.points) {
      const r = hits.ranks.get(p.id);
      if (r) { wx += p.x / r; wy += p.y / r; w += 1 / r; }
    }
    return w ? { x: wx / w, y: wy / w } : null;
  }, [hits, data]);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    try {
      const r = await api.search(q.trim());
      const ranks = new Map<string, number>();
      r.candidates.slice(0, 6).forEach((s, i) => ranks.set(s.id, i + 1));
      setHits({ q: q.trim(), ranks });
      setFocus(null);
    } catch (e2) {
      setErr((e2 as Error).message);
    }
    setSearching(false);
  };

  const onWheel = (e: WheelEvent) => {
    const rect = box.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const k = Math.min(8, Math.max(0.6, view.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    setView({ k, x: mx - ((mx - view.x) * k) / view.k, y: my - ((my - view.y) * k) / view.k });
  };

  if (err) return <div className="grid h-full place-items-center text-sm text-bad">{err}</div>;

  return (
    <div className="relative h-full">
      {/* floating search */}
      <div className="absolute inset-x-0 top-[76px] z-10 flex justify-center px-4">
        <form onSubmit={ask} className="card flex w-full max-w-md items-center gap-2 rounded-full py-1 pr-1 pl-4">
          {searching ? <Loader2 size={16} className="animate-spin text-accent" /> : <Search size={16} className="text-muted" />}
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Where does a question land?"
            className="min-w-0 flex-1 bg-transparent py-1.5 text-[14px] outline-none placeholder:text-faint" />
          {hits ? (
            <button type="button" onClick={() => { setHits(null); setQ(""); }} aria-label="Clear" className="grid h-8 w-8 place-items-center rounded-full text-muted hover:bg-sunken"><X size={15} /></button>
          ) : (
            <button type="submit" disabled={!q.trim()} className="rounded-full bg-ink px-3.5 py-1.5 text-[12.5px] font-medium text-bg disabled:opacity-30">Drop pin</button>
          )}
        </form>
      </div>

      {/* floating tools */}
      <div className="absolute top-[76px] right-5 z-10 hidden gap-1.5 sm:flex">
        <button onClick={() => setTable((t) => !t)} title="Table view" className={`card grid h-10 w-10 place-items-center rounded-full ${table ? "text-accent" : "text-muted hover:text-ink"}`}><Table2 size={16} /></button>
        {!table && <button onClick={() => setView({ k: 1, x: 0, y: 0 })} title="Reset view" className="card grid h-10 w-10 place-items-center rounded-full text-muted hover:text-ink"><Maximize2 size={15} /></button>}
      </div>

      {!data && (
        <div className="grid h-full place-items-center text-center">
          <div>
            <Loader2 className="mx-auto animate-spin text-accent" />
            <div className="mt-3 text-[14px] text-ink-2">Mapping your knowledge…</div>
            <div className="mt-1 text-[12px] text-faint">The first map after startup takes a few seconds.</div>
          </div>
        </div>
      )}
      {data && data.count === 0 && (
        <div className="grid h-full place-items-center text-center text-muted">
          <div><MapIcon className="mx-auto mb-3 text-faint" /> Add documents to see the map.</div>
        </div>
      )}

      {data && data.count > 0 && table && (
        <div className="h-full overflow-y-auto px-5 pt-36 pb-10">
          <div className="mx-auto max-w-3xl">
            {data.clusters.map((c) => (
              <section key={c.id} className="mb-10">
                <h3 className="flex items-center gap-2.5 font-display text-xl font-semibold">
                  <span className="h-3 w-3 rounded-full" style={{ background: color(c.id) }} /> {c.label}
                  <span className="font-sans text-[13px] font-normal text-faint">{c.size}</span>
                </h3>
                <ul className="mt-3 divide-y divide-line">
                  {data.points.filter((p) => p.cluster === c.id).map((p) => (
                    <li key={p.id}>
                      <button onClick={() => onOpen(p.id)} className="flex w-full gap-4 py-2.5 text-left text-[13.5px] hover:text-accent">
                        <span className="w-48 shrink-0 truncate text-ink">{p.title} <span className="text-faint">· {sourceLabel(p)}</span></span>
                        <span className="truncate text-muted">{p.snippet}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      )}

      {data && data.count > 0 && !table && (
        <div ref={box} className="absolute inset-0 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
          onWheel={onWheel}
          onPointerDown={(e) => { dragged.current = false; drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const dx = e.clientX - d.x, dy = e.clientY - d.y;
            if (Math.abs(dx) + Math.abs(dy) > 3) dragged.current = true;
            if (dragged.current) setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
          }}
          onPointerUp={() => { drag.current = null; }}
          onPointerLeave={() => { drag.current = null; }}>
          <svg width={size.w} height={size.h} className="block">
            <defs>
              <radialGradient id="qglow"><stop offset="0" stopColor="#ffb44a" stopOpacity="0.5" /><stop offset="1" stopColor="#ffb44a" stopOpacity="0" /></radialGradient>
              <pattern id="dots" width="28" height="28" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" style={{ fill: "var(--line-strong)" }} /></pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#dots)" opacity="0.6" />
            <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
              {queryPos && data.points.filter((p) => hits!.ranks.has(p.id)).map((p) => {
                const a = px(queryPos), b = px(p);
                return <line key={p.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} style={{ stroke: "var(--accent)" }} strokeOpacity={0.55} strokeWidth={1.4 / view.k} strokeDasharray={`${4 / view.k} ${4 / view.k}`} />;
              })}
              {data.points.map((p) => {
                const { x, y } = px(p);
                const hit = hits?.ranks.get(p.id);
                const dim = (focus != null && p.cluster !== focus) || (hits && !hit);
                const r = (hit ? 8 : 6) / Math.sqrt(view.k);
                const st = { fill: color(p.cluster), stroke: hit ? "var(--accent)" : "var(--bg)", strokeWidth: (hit ? 2.5 : 2) / view.k, opacity: dim ? 0.15 : 1, transition: "opacity .3s" };
                return (
                  <g key={p.id} className="cursor-pointer"
                    onPointerEnter={(e) => { const rc = box.current!.getBoundingClientRect(); setHover({ p, sx: e.clientX - rc.left, sy: e.clientY - rc.top }); }}
                    onPointerLeave={() => setHover(null)}
                    onClick={() => { if (!dragged.current) onOpen(p.id); }}>
                    <circle cx={x} cy={y} r={14 / view.k} fill="transparent" />
                    {p.kind === "pdf"
                      ? <rect x={x - r} y={y - r} width={2 * r} height={2 * r} rx={2 / view.k} style={st} />
                      : <circle cx={x} cy={y} r={r} style={st} />}
                  </g>
                );
              })}
              {!hits && data.clusters.map((c) => {
                const w = c.label.length * 7 + 30;
                const raw = px(c);
                const sx = Math.min(Math.max(raw.x * view.k + view.x, w / 2 + 12), size.w - w / 2 - 12);
                const sy = Math.min(Math.max(raw.y * view.k + view.y - 26, 140), size.h - 24);
                return (
                  <g key={c.id} transform={`translate(${(sx - view.x) / view.k},${(sy - view.y) / view.k}) scale(${1 / view.k})`}
                    opacity={focus != null && focus !== c.id ? 0.2 : 1} pointerEvents="none">
                    <rect x={-w / 2} y={-14} width={w} height={28} rx={14} style={{ fill: "var(--surface)", stroke: "var(--line)" }} />
                    <circle cx={-w / 2 + 14} cy={0} r={4} style={{ fill: color(c.id) }} />
                    <text x={-w / 2 + 24} y={4.5} fontSize={12.5} fontWeight={600} style={{ fill: "var(--ink)" }}>{c.label}</text>
                  </g>
                );
              })}
              {queryPos && (() => {
                const { x, y } = px(queryPos);
                return (
                  <g transform={`translate(${x},${y}) scale(${1 / view.k})`} pointerEvents="none">
                    <circle r={44} fill="url(#qglow)" />
                    <circle r={9} style={{ fill: "var(--accent)", stroke: "var(--bg)" }} strokeWidth={3} />
                    <text y={-20} textAnchor="middle" fontSize={12.5} fontWeight={700} style={{ fill: "var(--ink)" }}>your question</text>
                  </g>
                );
              })()}
            </g>
          </svg>

          {hover && (
            <div className="card pointer-events-none absolute z-10 w-72 rounded-2xl p-3.5"
              style={{ left: Math.min(hover.sx + 16, size.w - 300), top: Math.min(hover.sy + 16, size.h - 170) }}>
              <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color(hover.p.cluster) }} />
                <span className="truncate">{hover.p.title}</span>
              </div>
              <div className="mt-0.5 text-[11.5px] text-muted">
                {sourceLabel(hover.p)}
                {hits?.ranks.get(hover.p.id) && <span className="text-accent"> · match #{hits.ranks.get(hover.p.id)}</span>}
              </div>
              <p className="mt-2 line-clamp-4 text-[12.5px] leading-relaxed text-ink-2">{hover.p.snippet}</p>
            </div>
          )}

          {/* legend */}
          <div className="card absolute bottom-4 left-4 w-60 rounded-2xl p-2">
            <div className="px-2 pt-1 pb-1.5 text-[11px] text-muted">
              {data.count} chunks · {data.clusters.length} topics · {data.method.toUpperCase()}
            </div>
            {data.clusters.map((c) => (
              <button key={c.id} onClick={() => setFocus(focus === c.id ? null : c.id)}
                className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left text-[13px] transition hover:bg-sunken ${focus === c.id ? "bg-sunken" : ""} ${focus != null && focus !== c.id ? "opacity-40" : ""}`}>
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color(c.id) }} />
                <span className="flex-1 truncate text-ink-2">{c.label}</span>
                <span className="font-mono text-[11px] text-faint">{c.size}</span>
              </button>
            ))}
            <div className="mt-1 flex gap-3 border-t border-line px-2 pt-2 pb-1 text-[11px] text-muted">
              <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-[2px] bg-muted" /> PDF</span>
              <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-muted" /> Note</span>
              <span className="ml-auto text-faint">scroll · drag</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
