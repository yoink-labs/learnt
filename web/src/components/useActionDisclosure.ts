import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";

/** A disclosure containing ordinary buttons in the page's Tab order. */
export function useActionDisclosure(openRequest?: number) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  const close = () => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
  };

  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  return {
    open, setOpen, close,
    rootProps: {
      ref: root,
      onBlur: (event: FocusEvent<HTMLDivElement>) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      },
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (!open || event.key !== "Escape") return;
        event.stopPropagation();
        close();
      },
    },
    triggerProps: { ref: trigger, "aria-expanded": open, "aria-controls": open ? id : undefined },
    panelProps: { id },
  };
}
