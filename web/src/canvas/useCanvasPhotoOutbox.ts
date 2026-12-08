import { useEffect, useRef, useState } from "react";
import { errorText, photoBox, type ObjectCommandResult } from "@learnt/protocol";
import { libraryApi } from "../api.ts";
import { canvasPhotoOutbox, retryAttachment, type CanvasPhotoIntent } from "../attachments/outbox.ts";

export function useCanvasPhotoOutbox(
  lessonId: string,
  library: string | undefined,
  ready: boolean,
  onPlaced: (id: string) => void,
) {
  const scope = JSON.stringify([library, lessonId]);
  const [status, setStatus] = useState<{ pending?: boolean; sending?: boolean; error?: string; failedId?: string }>({});
  const [saving, setSaving] = useState(false);
  const [storageError, setStorageError] = useState("");
  const [revision, setRevision] = useState(0);
  const onPlacedRef = useRef(onPlaced);
  onPlacedRef.current = onPlaced;

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let commandId: string | undefined;
    const api = libraryApi(library);
    void (async () => {
      try {
        const entries = await canvasPhotoOutbox.load(scope);
        if (!active) return;
        if (!ready || !entries.length) {
          setStatus({ pending: entries.length > 0 });
          return;
        }
        setStatus({ pending: true, sending: true });
        for (const next of entries) {
          commandId = next.commandId;
          const { file, ...importSource } = next.file;
          const asset = await api.uploadImage(file);
          if (!active) return;
          const receipt = await api.command<ObjectCommandResult>(lessonId, {
            commandId, kind: "object.create", importSource,
            object: { kind: "image", ...photoBox(asset, next.point), assetHash: asset.hash },
          });
          await canvasPhotoOutbox.remove(commandId);
          if (!active) return;
          onPlacedRef.current(receipt.result.objectId);
        }
        setStatus({});
      } catch (error) {
        if (!active) return;
        if (retryAttachment(error)) {
          setStatus({ pending: true });
          timer = setTimeout(() => setRevision((value) => value + 1), 1500);
        } else {
          setStatus({ pending: !!commandId, error: errorText(error), failedId: commandId });
        }
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [scope, lessonId, library, ready, revision]);

  const retry = () => setRevision((value) => value + 1);
  async function queue(intents: CanvasPhotoIntent[]) {
    setSaving(true);
    setStorageError("");
    try {
      await canvasPhotoOutbox.save(scope, intents);
      retry();
    } catch {
      setStorageError("Could not save the photos for sending. Choose them again to retry.");
    } finally {
      setSaving(false);
    }
  }

  async function discard() {
    if (!status.failedId) return;
    setSaving(true);
    setStorageError("");
    try {
      await canvasPhotoOutbox.remove(status.failedId);
      retry();
    } catch {
      setStorageError("Could not remove the photo from the queue.");
    } finally {
      setSaving(false);
    }
  }

  return { ...status, storageError, busy: saving || status.sending, queue, retry, discard };
}
