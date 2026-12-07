import { useCallback, useEffect, useRef, useState } from 'react';
import { Appearance, NativeEventEmitter, NativeModules } from 'react-native';
import {
  DEFAULT_MAC_APPEARANCE, readMacAppearance, type ChangeAppearance, type MacAppearance, type MacShortcut, type ShortcutCapture,
} from './appearance';

type KeyboardEvent = { windowId: string; action?: MacShortcut; key?: string; cancel?: boolean };

export function useMacAppearance(windowId: string, onMenu: () => void, onShortcut: (action: MacShortcut) => void) {
  const native = NativeModules.LearntLaunch;
  const [appearance, setAppearance] = useState(DEFAULT_MAC_APPEARANCE);
  const current = useRef(appearance);
  const pending = useRef<Partial<MacAppearance> | null>({});
  const receiver = useRef<((key: string | null) => void) | null>(null);
  const handlers = useRef({ onMenu, onShortcut });
  handlers.current = { onMenu, onShortcut };

  useEffect(() => {
    const events = new NativeEventEmitter(native);
    const menu = events.addListener('LearntOpenSettings', (event: { windowId: string }) => {
      if (event.windowId === windowId) handlers.current.onMenu();
    });
    const shortcut = events.addListener('LearntKeyboard', (event: KeyboardEvent) => {
      if (event.windowId !== windowId) return;
      const { action, key, cancel } = event;
      if (receiver.current) {
        if (!action) receiver.current(cancel ? null : key ?? '');
      } else if (action) handlers.current.onShortcut(action);
    });
    let live = true;
    const restore = (json: string | null) => {
      if (!live) return;
      const edits = pending.current;
      pending.current = null;
      current.current = { ...readMacAppearance(json), ...edits };
      setAppearance(current.current);
      if (edits && Object.keys(edits).length) native.writeAppearance(JSON.stringify(current.current));
    };
    void native.readAppearance().then(restore, () => restore(null));
    return () => {
      live = false;
      menu.remove();
      shortcut.remove();
      if (receiver.current) native.captureShortcut(windowId, false);
    };
  }, [native, windowId]);

  useEffect(() => {
    Appearance.setColorScheme(appearance.theme === 'system' ? 'unspecified' : appearance.theme);
  }, [appearance.theme]);

  const change: ChangeAppearance = (patch) => {
    const next = { ...current.current, ...patch };
    current.current = next;
    setAppearance(next);
    if (pending.current) Object.assign(pending.current, patch);
    else native.writeAppearance(JSON.stringify(next));
  };
  const capture = useCallback<ShortcutCapture>((receive) => {
    receiver.current = receive;
    native.captureShortcut(windowId, !!receive);
  }, [native, windowId]);

  return { appearance, change, capture };
}
