import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const MIN_PX = 300;

/** Horizontal resizable split. The left pane's share is kept per `storageKey`. */
export function SplitPane({ left, right, storageKey, initial = 0.34 }: { left: ReactNode; right: ReactNode; storageKey: string; initial?: number }) {
  const container = useRef<HTMLDivElement>(null);
  const [fraction, setFraction] = useState(() => {
    const saved = Number(localStorage.getItem(storageKey));
    return saved > 0 && saved < 1 ? saved : initial;
  });
  const [dragging, setDragging] = useState(false);

  useEffect(() => localStorage.setItem(storageKey, fraction.toFixed(4)), [fraction, storageKey]);

  const clamp = useCallback((f: number) => {
    const width = container.current?.clientWidth ?? 1000;
    const min = Math.min(0.45, MIN_PX / width);
    return Math.min(1 - min, Math.max(min, f));
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const rect = container.current?.getBoundingClientRect();
      if (rect) setFraction(clamp((e.clientX - rect.left) / rect.width));
    };
    const up = () => setDragging(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [dragging, clamp]);

  return (
    <div className={`split${dragging ? " split--dragging" : ""}`} ref={container}>
      <div className="split__pane" style={{ flexBasis: `${fraction * 100}%` }}>
        {left}
      </div>
      <div
        className="split__handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize chat and canvas"
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setFraction((f) => clamp(f - 0.02));
          if (e.key === "ArrowRight") setFraction((f) => clamp(f + 0.02));
        }}
      />
      <div className="split__pane split__pane--fill">{right}</div>
    </div>
  );
}
