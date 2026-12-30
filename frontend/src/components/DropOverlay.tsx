import { useEffect, useRef, useState } from "react";
import { FileUp } from "lucide-react";

/** Drag files anywhere on the window to add them to the library. */
export default function DropOverlay({ onFiles }: { onFiles: (files: File[]) => void }) {
  const [active, setActive] = useState(false);
  const depth = useRef(0);

  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth.current++; setActive(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth.current <= 0) { depth.current = 0; setActive(false); } };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setActive(false);
      onFiles(Array.from(e.dataTransfer!.files));
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [onFiles]);

  if (!active) return null;
  return (
    <div className="fade-in pointer-events-none fixed inset-0 z-50 grid place-items-center bg-bg/80 p-6 backdrop-blur-sm">
      <div className="grid h-full max-h-[480px] w-full max-w-2xl place-items-center rounded-[28px] border-2 border-dashed border-accent bg-surface/60 text-center">
        <div>
          <FileUp size={40} className="mx-auto text-accent" strokeWidth={1.5} />
          <div className="mt-4 font-display text-3xl font-semibold">Drop to add to your library</div>
          <div className="mt-2 text-sm text-muted">PDFs, Markdown and text files are indexed automatically</div>
        </div>
      </div>
    </div>
  );
}
