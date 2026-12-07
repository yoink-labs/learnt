import { ANNOTATION_INKS, DEFAULT_APPEARANCE, parseDeviceAppearance, TEXT_SIZES, type DeviceAppearance } from "@learnt/protocol";
import { useEffect, useState } from "react";

export const DEFAULT_SHORTCUTS = {
  settings: "Mod+,",
  equation: "Mod+E",
  ask: "Mod+K",
  search: "Mod+Shift+F",
};
export type Shortcut = keyof typeof DEFAULT_SHORTCUTS;
export type Appearance = DeviceAppearance & { shortcuts: typeof DEFAULT_SHORTCUTS };
export const APPEARANCE_KEY = "learnt:appearance";

export function readAppearance(storage: Pick<Storage, "getItem">): Appearance {
  try {
    const parsed = JSON.parse(storage.getItem(APPEARANCE_KEY) ?? "null");
    const shortcuts = { ...DEFAULT_SHORTCUTS };
    for (const key of Object.keys(shortcuts) as Shortcut[]) {
      const value = parsed?.shortcuts?.[key];
      if (typeof value === "string" && /^Mod\+(?:Alt\+)?(?:Shift\+)?[^\s]$/u.test(value)) shortcuts[key] = value;
    }
    return { ...parseDeviceAppearance(parsed), shortcuts };
  } catch {
    return { ...DEFAULT_APPEARANCE, shortcuts: DEFAULT_SHORTCUTS };
  }
}

export function applyAppearance(value: Appearance, root: HTMLElement, prefersDark: boolean): void {
  const dark = value.theme === "dark" || (value.theme === "system" && prefersDark);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.reducedMotion = String(value.reducedMotion);
  root.style.setProperty("--text-scale", String(TEXT_SIZES[value.textSize]));
  root.style.setProperty("--tutor-ink", ANNOTATION_INKS[value.annotation][dark ? "dark" : "light"]);
  root.style.setProperty("--tutor-ink-border", `color-mix(in srgb, var(--tutor-ink) 55%, transparent)`);
}

export function shortcutFromKey(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): string | null {
  if ((!event.metaKey && !event.ctrlKey) || event.metaKey && event.ctrlKey) return null;
  const key = event.key.length === 1 && event.key !== " " ? event.key.toUpperCase() : null;
  return key ? ["Mod", ...(event.altKey ? ["Alt"] : []), ...(event.shiftKey ? ["Shift"] : []), key].join("+") : null;
}

export function shortcutLabel(value: string): string {
  return value.replace("Mod", /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl").replaceAll("+", " + ");
}

export function useShortcut(key: string | undefined, action: () => void): void {
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (!key || event.defaultPrevented || event.repeat || event.isComposing || shortcutFromKey(event) !== key) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [action, key]);
}

export const embeddedMac = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mac") === "1";
const macWindow = globalThis as typeof globalThis & { learntMacAppearance?: unknown };

export function useAppearance() {
  const [appearance, setAppearance] = useState(() => embeddedMac
    ? { ...parseDeviceAppearance(macWindow.learntMacAppearance), shortcuts: DEFAULT_SHORTCUTS }
    : readAppearance(localStorage));
  const update = (patch: Partial<Appearance>) => setAppearance((value) => ({ ...value, ...patch }));
  useEffect(() => {
    if (!embeddedMac) return;
    const receive = () => {
      if (macWindow.learntMacAppearance) update(parseDeviceAppearance(macWindow.learntMacAppearance));
    };
    receive();
    window.addEventListener("learnt:mac-appearance", receive);
    return () => window.removeEventListener("learnt:mac-appearance", receive);
  }, []);
  return [appearance, update] as const;
}

export function useClassroomShortcut(action: "equation" | "ask", binding: string | undefined, run: () => void): void {
  useShortcut(embeddedMac ? undefined : binding, run);
  useEffect(() => {
    if (!embeddedMac || !binding) return;
    const handle = (event: Event) => {
      if ((event as CustomEvent).detail?.action === action) run();
    };
    window.addEventListener("learnt:mac-shortcut", handle);
    return () => window.removeEventListener("learnt:mac-shortcut", handle);
  }, [action, binding, run]);
}
