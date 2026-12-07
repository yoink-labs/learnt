import { useEffect, useRef, useState } from "react";
import { errorText } from "@learnt/protocol";
import { libraryApi } from "../api.ts";
import { attachmentOutbox, deliverAttachments, retryAttachment, type AttachmentIntent } from "./outbox.ts";

export function useAttachmentOutbox(lessonId: string, ready: boolean, onSent: (intent: AttachmentIntent) => void, library?: string) {
  const [entries, setEntries] = useState<AttachmentIntent[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const mounted = useRef(false);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const callback = useRef(onSent);
  callback.current = onSent;
  const first = entries[0];

  useEffect(() => {
    let current = true;
    mounted.current = true;
    setEntries([]);
    setLoaded(false);
    setError("");
    void attachmentOutbox.load(lessonId).then((saved) => {
      if (current) setEntries(saved.filter((entry) => !entry.library || entry.library === library));
    }, () => {}).finally(() => { if (current) setLoaded(true); });
    return () => {
      current = false;
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, [lessonId, library]);

  useEffect(() => {
    if (!first || !ready || busy.current || error) return;
    clearTimeout(timer.current);
    busy.current = true;
    setWorking(true);
    void (async () => {
      try {
        await deliverAttachments(libraryApi(library), first);
        await attachmentOutbox.remove(first.command.commandId);
        if (mounted.current) {
          callback.current(first);
          setEntries((old) => old.filter((item) => item !== first));
        }
      } catch (err) {
        if (!mounted.current) return;
        if (retryAttachment(err)) timer.current = setTimeout(() => setRetry((n) => n + 1), 1500);
        else setError(errorText(err));
      } finally {
        busy.current = false;
        if (mounted.current) setWorking(false);
      }
    })();
  }, [first, ready, retry, error, library]);

  const queue = async (intent: AttachmentIntent) => {
    if (!loaded || first || busy.current) return false;
    busy.current = true;
    setWorking(true);
    try {
      const bound = { ...intent, library };
      await attachmentOutbox.save(bound);
      setEntries((old) => [...old, bound]);
      return true;
    } finally {
      busy.current = false;
      setWorking(false);
    }
  };

  const discard = async () => {
    if (!first || busy.current) return;
    await attachmentOutbox.remove(first.command.commandId);
    setEntries((old) => old.filter((item) => item !== first));
    setError("");
  };

  return { first, queue, discard, loaded, working, error };
}
