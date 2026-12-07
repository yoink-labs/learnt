import { useCallback, useEffect, useRef, useState } from "react";
import { HttpError, newCommandId, type SettingsEdit, type SettingsSnapshot } from "@learnt/protocol";
import { api } from "../api.ts";

export const SETTINGS_CACHE_KEY = "learnt:settings:last-seen";
export const INSTRUCTIONS_CACHE_KEY = "learnt:settings:last-instructions";
interface CachedSettings { snapshot: SettingsSnapshot; at: string }

function restored(): CachedSettings | null {
  try { return JSON.parse(sessionStorage.getItem(SETTINGS_CACHE_KEY) ?? "null"); }
  catch { return null; }
}

export function useSettings() {
  const [cached, setCached] = useState(restored);
  const [connection, setConnection] = useState<"connecting" | "online" | "offline" | "signed-out">("connecting");
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef(false);
  const epoch = useRef(0);
  const reading = useRef(false);
  const currentSnapshot = useRef<CachedSettings | null>(null);
  const lastFullRefresh = useRef(0);
  const clearSession = useCallback(() => {
    ++epoch.current;
    reading.current = false;
    setRefreshing(false);
    currentSnapshot.current = null;
    try {
      sessionStorage.removeItem(SETTINGS_CACHE_KEY);
      sessionStorage.removeItem(INSTRUCTIONS_CACHE_KEY);
    } catch { /* Storage may be unavailable. */ }
    setCached(null);
    setConnection("signed-out");
  }, []);
  const refresh = useCallback(async (checkEvents = false) => {
    if (checkEvents && reading.current) return;
    reading.current = true;
    const current = ++epoch.current;
    setRefreshing(true);
    try {
      const previous = currentSnapshot.current;
      const recent = Date.now() - lastFullRefresh.current < 12000;
      const events = checkEvents && previous && recent ? await api.settingsEvents(previous.snapshot.sequence) : null;
      const snapshot = events && previous && events.latestSequence === previous.snapshot.sequence
        ? previous.snapshot : await api.settings();
      if (current !== epoch.current) return;
      if (snapshot !== previous?.snapshot) lastFullRefresh.current = Date.now();
      const result = { snapshot, at: new Date().toISOString() };
      currentSnapshot.current = result;
      setCached(result);
      try { sessionStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(result)); } catch { /* Storage may be unavailable. */ }
      setConnection("online");
    } catch (error) {
      if (current !== epoch.current) return;
      currentSnapshot.current = null;
      if (error instanceof HttpError && error.status === 401) clearSession();
      else setConnection("offline");
    } finally {
      if (current === epoch.current) {
        reading.current = false;
        setRefreshing(false);
      }
    }
  }, [clearSession]);

  useEffect(() => {
    void refresh();
    const poll = setInterval(() => { if (!pending.current) void refresh(true); }, 3000);
    const reconnect = () => { if (!pending.current) void refresh(); };
    window.addEventListener("online", reconnect);
    return () => {
      ++epoch.current;
      clearInterval(poll);
      window.removeEventListener("online", reconnect);
    };
  }, [refresh]);

  const [saving, setSaving] = useState(false);
  const update = async <T,>(action: () => Promise<T>) => {
    if (connection !== "online" || pending.current) {
      throw new Error("Wait for the host before saving this edit.");
    }
    pending.current = true;
    setSaving(true);
    try {
      const receipt = await action();
      await refresh();
      return receipt;
    } catch (error) {
      if (error instanceof HttpError && [0, 401, 409].includes(error.status)) await refresh();
      throw error;
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const save = (edit: SettingsEdit, expectedSequence = cached?.snapshot.sequence) =>
    update(() => {
      if (expectedSequence === undefined) throw new Error("Wait for the host before saving this edit.");
      return api.settingsCommand({ ...edit, commandId: newCommandId(), expectedSequence });
    });
  const correctTime = (lessonId: string, expectedRevision: number, minutes: number) =>
    update(() => api.updateStudyTime(lessonId, { kind: "correct", minutes, expectedRevision, client: newCommandId() }));
  const deleteLesson = (id: string, confirmation: string) =>
    update(() => api.deleteLibraryLesson(id, confirmation));
  return { correctTime, deleteLesson, snapshot: cached?.snapshot, lastSeen: cached?.at, connection, refreshing, refresh, saving, save, clearSession };
}

export type SaveSetting = ReturnType<typeof useSettings>["save"];
