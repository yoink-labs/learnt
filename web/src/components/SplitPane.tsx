import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const MIN_PX = 300;

/**
 * Horizontal resizable split. The left pane's share is kept per `storageKey`.
 * Pass `value`/`onChange` to also follow and report a saved share (per-client view state).
 */
export function SplitPane({
  left,
  right,
  storageKey,
  initial = 0.34,
  compactChat = false,
  value,
  onChange,
}: {
  left: ReactNode;
  right: ReactNode;
  storageKey: string;
  initial?: number;
  compactChat?: boolean;
  value?: number | null;
  onChange?: (fraction: number) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [fraction, setFraction] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem(storageKey));
    return saved > 0 && saved < 1 ? saved : null;
  });
  const [dragging, setDragging] = useState(false);

  useEffect(() => { if (fraction !== null) localStorage.setItem(storageKey, fraction.toFixed(4)); }, [fraction, storageKey]);

  // Follow a restored value; report the learner's own adjustments.
  useEffect(() => {
    if (value && value > 0 && value < 1) setFraction(value);
  }, [value]);
  const changed = useRef(false);
  useEffect(() => {
    if (changed.current && fraction !== null) onChange?.(Number(fraction.toFixed(4)));
  }, [fraction, onChange]);
  const visibleFraction = !changed.current && value && value > 0 && value < 1 ? value : fraction ?? initial;
  const adjust = (f: number | ((prev: number) => number)) => {
    changed.current = true;
    setFraction((previous) => typeof f === "number" ? f : f(previous ?? initial));
  };

  const clamp = useCallback((f: number) => {
    const width = container.current?.clientWidth ?? 1000;
    const min = Math.min(0.45, MIN_PX / width);
    return Math.min(1 - min, Math.max(min, f));
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      const rect = container.current?.getBoundingClientRect();
      if (rect) {
        changed.current = true;
        setFraction(clamp((e.clientX - rect.left) / rect.width));
      }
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
      <div className="split__pane" style={compactChat ? undefined : { flexBasis: `${visibleFraction * 100}%` }}>
        {left}
      </div>
      <div
        className="split__handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize chat and canvas"
        aria-valuenow={Math.round(visibleFraction * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") adjust((f) => clamp(f - 0.02));
          if (e.key === "ArrowRight") adjust((f) => clamp(f + 0.02));
        }}
      />
      <div className="split__pane split__pane--fill">{right}</div>
    </div>
  );
}
