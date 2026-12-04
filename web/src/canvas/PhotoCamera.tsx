import { useEffect, useRef, useState } from "react";

export function PhotoCamera({ onClose, onCapture }: { onClose(): void; onCapture(file: File): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(false);

  useEffect(() => {
    let closed = false;
    let stream: MediaStream | undefined;
    active.current = true;
    dialog.current?.showModal();
    async function open() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment" } });
        if (closed) stream.getTracks().forEach((track) => track.stop());
        else if (video.current) video.current.srcObject = stream;
      } catch {
        if (!closed) setError("Camera unavailable. Check camera access or choose an image file.");
      }
    }
    void open();
    return () => {
      closed = true;
      active.current = false;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  function capture() {
    const source = video.current;
    if (!source?.videoWidth) return;
    const frame = document.createElement("canvas");
    frame.width = source.videoWidth;
    frame.height = source.videoHeight;
    const ctx = frame.getContext("2d");
    if (!ctx) return setError("Could not capture this frame.");
    ctx.drawImage(source, 0, 0);
    setReady(false);
    frame.toBlob((blob) => {
      if (!active.current) return;
      if (blob) onCapture(new File([blob], "camera.jpg", { type: "image/jpeg" }));
      else setError("Could not capture this frame.");
    }, "image/jpeg", 0.95);
  }

  return <dialog ref={dialog} aria-label="Take photo" onCancel={onClose}>
    <video ref={video} autoPlay muted playsInline onLoadedData={() => setReady(true)} />
    {error && <p role="alert">{error}</p>}
    <button type="button" onClick={onClose}>Cancel</button>
    <button type="button" disabled={!ready} onClick={capture}>Take photo</button>
  </dialog>;
}
