import { useEffect, useRef, useState } from "react";

export function PhotoCamera({ onClose, onCapture }: { onClose(): void; onCapture(file: File): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [currentCamera, setCurrentCamera] = useState("");
  const active = useRef(false);

  useEffect(() => {
    let closed = false;
    let stream: MediaStream | undefined;
    active.current = true;
    if (!dialog.current?.open) dialog.current?.showModal();
    async function open() {
      try {
        const media = navigator.mediaDevices;
        stream = await media.getUserMedia({
          audio: false,
          video: deviceId ? { deviceId: { exact: deviceId } } : { facingMode: "environment" },
        });
        if (closed) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        if (video.current) video.current.srcObject = stream;
        setCurrentCamera(stream.getVideoTracks()[0]?.getSettings().deviceId ?? "");
        const devices = await media.enumerateDevices();
        if (!closed) setCameras(devices.filter((device) => device.kind === "videoinput" && device.deviceId));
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
  }, [deviceId]);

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

  return <dialog className="attachment-dialog photo-camera" ref={dialog} aria-label="Take photo" onCancel={onClose}>
    <header><h2>Take photo</h2></header>
    <video ref={video} autoPlay muted playsInline onLoadedData={() => setReady(true)} />
    {error && <p role="alert">{error}</p>}
    <footer>
      {cameras.length > 1 && <label>Camera <select value={deviceId || currentCamera} onChange={(event) => {
        setError("");
        setReady(false);
        setDeviceId(event.target.value);
      }}>
        {cameras.map((camera, index) => <option key={camera.deviceId} value={camera.deviceId}>{camera.label || `Camera ${index + 1}`}</option>)}
      </select></label>}
      <button type="button" className="btn btn--secondary" onClick={onClose}>Cancel</button>
      <button type="button" className="btn btn--primary" disabled={!ready} onClick={capture}>Take photo</button>
    </footer>
  </dialog>;
}
