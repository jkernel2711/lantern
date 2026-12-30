import type { ReactNode } from "react";

export default function Drawer({ side, onClose, wide, children }: { side: "left" | "right"; onClose: () => void; wide?: boolean; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40">
      <div className="fade-in absolute inset-0 bg-black/25 backdrop-blur-[2px]" onClick={onClose} />
      <aside
        className={`absolute inset-y-0 flex flex-col bg-surface shadow-2xl ${side === "right" ? "drawer-in-right right-0 border-l" : "drawer-in-left left-0 border-r"} border-line`}
        style={{ width: wide ? "min(600px, 100vw)" : "min(400px, 100vw)" }}
      >
        {children}
      </aside>
    </div>
  );
}
