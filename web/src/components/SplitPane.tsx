import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

const MIN_PX = 300;
const TUTOR_CHAT_SHARE = 0.26;

/**
 * Horizontal resizable split. The learner's share is kept per storage key
 * and can also be restored from and reported to per-client view state.
 */
export function SplitPane({
  left,
  right,
  storageKey,
  initial = 0.34,
  compactChat = false,
  value,
  onChange,
  widerCanvasRequest,
  canvasActive,
  isCanvasInteracting,
}: {
  left: ReactNode;
  right: ReactNode;
  storageKey: string;
  initial?: number;
  compactChat?: boolean;
  value?: number | null;
  onChange?: (fraction: number) => void;
  widerCanvasRequest?: number;
  canvasActive: boolean;
  isCanvasInteracting: () => boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const [fraction, setFraction] = useState<number | null>(() => {
    const saved = Number(localStorage.getItem(storageKey));
    return saved > 0 && saved < 1 ? saved : null;
  });
  const [width, setWidth] = useState(0);
  const [widened, setWidened] = useState(false);
  const handledRequest = useRef(0);
  const pointer = useRef<number | null>(null);
  const lastResize = useRef(-Infinity);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!widerCanvasRequest || widerCanvasRequest <= handledRequest.current) return;
    // Consume requests during an interaction or a hidden split so they never
    // take effect later, after the learner releases the pointer or changes pane.
    handledRequest.current = widerCanvasRequest;
    const resizing = pointer.current !== null || performance.now() - lastResize.current < 200;
    if (canvasActive && handle.current?.offsetWidth && !resizing && !isCanvasInteracting()) {
      setWidened(true);
    }
  }, [widerCanvasRequest, canvasActive, isCanvasInteracting]);

  const clamp = (f: number, available: number) => {
    const min = Math.min(0.45, MIN_PX / available);
    return Math.min(1 - min, Math.max(min, f));
  };
  const preferred = value && value > 0 && value < 1 ? value : fraction ?? initial;
  const visibleFraction = widened && canvasActive && width
    ? Math.min(preferred, clamp(TUTOR_CHAT_SHARE, width))
    : preferred;

  const adjust = (next: number) => {
    lastResize.current = performance.now();
    const saved = Number(clamp(next, container.current?.clientWidth || 1000).toFixed(4));
    setWidened(false);
    setFraction(saved);
    localStorage.setItem(storageKey, saved.toFixed(4));
    onChange?.(saved);
  };

  const release = (pointerId: number) => {
    if (pointer.current !== pointerId) return;
    pointer.current = null;
    setDragging(false);
  };

  return (
    <div className={`split${dragging ? " split--dragging" : ""}`} ref={container}>
      <div className="split__pane" style={compactChat ? undefined : { flexBasis: `${visibleFraction * 100}%` }}>
        {left}
      </div>
      <div
        className="split__handle"
        ref={handle}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize chat and canvas"
        aria-valuenow={Math.round(visibleFraction * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        onPointerDown={(e) => {
          if (e.button !== 0 || pointer.current !== null) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          pointer.current = e.pointerId;
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (pointer.current !== e.pointerId) return;
          const rect = container.current?.getBoundingClientRect();
          if (rect?.width) adjust((e.clientX - rect.left) / rect.width);
        }}
        onPointerUp={(e) => release(e.pointerId)}
        onPointerCancel={(e) => release(e.pointerId)}
        onLostPointerCapture={(e) => release(e.pointerId)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          adjust(visibleFraction + (e.key === "ArrowLeft" ? -0.02 : 0.02));
        }}
      />
      <div className="split__pane split__pane--fill">{right}</div>
    </div>
  );
}
