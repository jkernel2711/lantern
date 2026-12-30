import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type Doc } from "../lib/api";

/** Shown behind the hero until the library has passages of its own. */
const FALLBACK = [
  "Everything you have ever saved is still in there somewhere: the page you underlined, the note you meant to come back to, the answer you already found once.",
  "A library is only as good as the question you can put to it. Most of what we keep, we keep in the dark.",
  "Drop a PDF or a note onto this window. Lantern reads it once, remembers where every sentence lives, and never sends a word of it anywhere.",
  "Ask in plain language. The answer comes back with the page it came from, so you can check it against the source.",
  "Meaning finds the passage that says the same thing in other words; keywords find the one that uses your exact term. Lantern looks both ways.",
  "No account, no cloud, no upload. The model runs on this machine and the documents stay on this disk.",
];

/** Small lantern glyph used as the brand mark. */
export function LanternMark({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path d="M9.2 4.6a2.8 2.8 0 0 1 5.6 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="8" y="5.4" width="8" height="2.1" rx="1.05" fill="currentColor" />
      <path d="M7.6 8.6h8.8l.9 9.2H6.7z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <rect x="6.2" y="18.6" width="11.6" height="2.1" rx="1.05" fill="currentColor" />
      <path d="M12 10.6c1.5 1.5 2.1 2.6 2.1 3.6a2.1 2.1 0 0 1-4.2 0c0-1 .6-2.1 2.1-3.6z" fill="var(--accent)" />
    </svg>
  );
}

function shuffle<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * The landing view: the user's own passages set like a manuscript in the dark, and a pool of
 * lantern light that follows the pointer (and wanders on its own when the pointer rests).
 */
export default function Hero({ docs, children }: { docs: Doc[]; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const [snips, setSnips] = useState<string[]>([]);

  const hasDocs = docs.length > 0;
  useEffect(() => {
    if (!hasDocs) { setSnips([]); return; }
    let alive = true;
    api.map().then((m) => {
      if (!alive) return;
      const clean = m.points.map((p) => p.snippet.replace(/\s+/g, " ").trim()).filter((s) => s.length > 60);
      setSnips(shuffle(clean, 7).slice(0, 70));
    }).catch(() => {});
    return () => { alive = false; };
  }, [hasDocs]);

  const wall = useMemo(() => {
    const base = snips.length >= 8 ? snips : FALLBACK;
    const out: string[] = [];
    let chars = 0;
    for (let i = 0; chars < 16000 && i < 400; i++) { // enough to fill a large screen
      const s = base[i % base.length];
      out.push(s);
      chars += s.length;
    }
    return out;
  }, [snips]);

  useEffect(() => {
    const el = root.current, sh = shade.current;
    if (!el || !sh) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let x = 0.5, y = 0.4, tx = x, ty = y, lastMove = -1e9, raf = 0;
    const t0 = performance.now();
    const place = () => {
      const r = el.getBoundingClientRect();
      sh.style.transform = `translate3d(${(x * r.width).toFixed(1)}px, ${(y * r.height).toFixed(1)}px, 0)`;
    };
    place();
    if (still) {
      window.addEventListener("resize", place);
      return () => window.removeEventListener("resize", place);
    }
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      tx = (e.clientX - r.left) / r.width;
      ty = (e.clientY - r.top) / r.height;
      lastMove = performance.now();
    };
    const frame = (now: number) => {
      const idle = now - lastMove > 3200;
      if (idle) { // wander slowly so the page is alive before anyone touches it
        const t = (now - t0) / 1000;
        tx = 0.5 + 0.31 * Math.sin(t * 0.33 + 0.6);
        ty = 0.42 + 0.2 * Math.sin(t * 0.47 + 2.1);
      }
      const k = idle ? 0.025 : 0.13;
      x += (tx - x) * k;
      y += (ty - y) * k;
      place();
      raf = requestAnimationFrame(frame);
    };
    window.addEventListener("pointermove", onMove);
    raf = requestAnimationFrame(frame);
    return () => { window.removeEventListener("pointermove", onMove); cancelAnimationFrame(raf); };
  }, []);

  return (
    <div ref={root} className="hero h-full">
      <div className="hero-wall" aria-hidden="true" key={snips.length >= 8 ? "library" : "fallback"}>
        {wall.map((s, i) => <Fragment key={i}>{s}<i>¶</i></Fragment>)}
      </div>
      <div ref={shade} className="hero-shade" aria-hidden="true" />
      <div className="hero-vignette" aria-hidden="true" />
      <div className="flex h-full flex-col items-center overflow-y-auto px-5">{children}</div>
    </div>
  );
}
