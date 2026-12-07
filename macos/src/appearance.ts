import { DEFAULT_APPEARANCE, parseDeviceAppearance, type DeviceAppearance } from '@learnt/protocol';

export const DEFAULT_MAC_SHORTCUTS = {
  settings: 'Mod+,',
  workspace: 'Mod+\\',
  equation: 'Mod+E',
  ask: 'Mod+K',
  search: 'Mod+Shift+F',
};

export type MacShortcut = keyof typeof DEFAULT_MAC_SHORTCUTS;
export type MacShortcuts = typeof DEFAULT_MAC_SHORTCUTS;

export const DEFAULT_MAC_DEVICE_APPEARANCE = { ...DEFAULT_APPEARANCE, mathKeyboard: false };
export const DEFAULT_MAC_APPEARANCE = { ...DEFAULT_MAC_DEVICE_APPEARANCE, shortcuts: DEFAULT_MAC_SHORTCUTS };
export type MacAppearance = typeof DEFAULT_MAC_APPEARANCE;
export type ChangeAppearance = (patch: Partial<MacAppearance>) => void;
export type ShortcutCapture = (receive: ((key: string | null) => void) | null) => void;

// Leave standard macOS editing, window, and application commands available.
const reserved = new Set(['A', 'C', 'H', 'M', 'Q', 'V', 'W', 'X', 'Z', 'Alt+H', 'Alt+M', 'Shift+Z', 'Shift+W']);

export function isMacShortcut(key: unknown): key is string {
  return typeof key === 'string' && /^Mod\+(?:Alt\+)?(?:Shift\+)?[!-~]$/.test(key) &&
    key.at(-1) === key.at(-1)?.toUpperCase() && !reserved.has(key.slice(4));
}

export function readMacAppearance(json: string | null): MacAppearance {
  try {
    const value = JSON.parse(json ?? 'null') as (Partial<DeviceAppearance> & { shortcuts?: Partial<MacShortcuts> }) | null;
    const shortcuts = { ...DEFAULT_MAC_SHORTCUTS };
    for (const action of Object.keys(shortcuts) as MacShortcut[]) {
      const key = value?.shortcuts?.[action];
      if (isMacShortcut(key)) shortcuts[action] = key;
    }
    return {
      ...parseDeviceAppearance(value),
      mathKeyboard: typeof value?.mathKeyboard === 'boolean' ? value.mathKeyboard : DEFAULT_MAC_APPEARANCE.mathKeyboard,
      shortcuts: new Set(Object.values(shortcuts)).size === Object.keys(shortcuts).length ? shortcuts : DEFAULT_MAC_SHORTCUTS,
    };
  } catch {
    return DEFAULT_MAC_APPEARANCE;
  }
}

export function macShortcutLabel(key: string): string {
  return key.replace('Mod+', '⌘ ').replace('Alt+', '⌥ ').replace('Shift+', '⇧ ');
}
