import { forwardRef, lazy, Suspense, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { PhotoCamera } from "../canvas/PhotoCamera.tsx";
import { PHOTO_TYPES } from "../canvas/photoImport.ts";
import { isPdf, pickedFile, type PickedFile } from "./files.ts";

const PdfPicker = lazy(() => import("./PdfPicker.tsx"));

export interface AttachPicker {
  select(files: File[]): void;
}

export const AttachButton = forwardRef<AttachPicker, {
  onPick(files: PickedFile[]): void;
  disabled?: boolean;
  openRequest?: number;
  onOpen?(): void;
  label?: string;
}>(function AttachButton({ onPick, disabled, openRequest, onOpen, label = "Attach photo or file" }, ref) {
  const [open, setOpen] = useState(false);
  const [camera, setCamera] = useState(false);
  const [pdf, setPdf] = useState<File | null>(null);
  const [error, setError] = useState("");
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const photosInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);

  function select(files: File[]) {
    if (disabled || !files.length) return;
    setOpen(false);
    setError("");
    const document = files.find(isPdf);
    if (document) {
      if (files.length !== 1) setError("Choose one PDF at a time, or select a group of photos.");
      else setPdf(document);
      return;
    }
    try {
      onPick(files.map((file) => pickedFile(file)));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not attach these files.");
    }
  }
  useImperativeHandle(ref, () => ({ select }));

  useEffect(() => { if (openRequest) setOpen(true); }, [openRequest]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  return <div className="attach" ref={root}>
    <button ref={trigger} type="button" className="btn btn--secondary btn--small attach__trigger" disabled={disabled}
      aria-expanded={open} aria-controls={open ? menuId : undefined} aria-label={label} title={label}
      onClick={() => { if (!open) onOpen?.(); setOpen(!open); }}>
      <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
    </button>
    {open && <div className="attach__menu" id={menuId} aria-label={label}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
      <button type="button" onClick={() => {
        setOpen(false);
        if (window.matchMedia("(pointer: coarse)").matches) cameraInput.current?.click();
        else setCamera(true);
      }}><span aria-hidden="true">◉</span><span><strong>Take photo</strong><small>Open the camera</small></span></button>
      <button type="button" onClick={() => { setOpen(false); photosInput.current?.click(); }}>
        <span aria-hidden="true">▧</span><span><strong>Photo library</strong><small>Pick an existing photo</small></span>
      </button>
      <button type="button" onClick={() => { setOpen(false); fileInput.current?.click(); }}>
        <span aria-hidden="true">▤</span><span><strong>Choose file</strong><small>Images or multi-page PDF</small></span>
      </button>
    </div>}
    {[
      { input: cameraInput, accept: "image/*", capture: "environment" as const, label: "Capture a photo" },
      { input: photosInput, accept: "image/*", label: "Choose photos from library" },
      { input: fileInput, accept: PHOTO_TYPES + ",application/pdf,.pdf", label: "Choose attachment files" },
    ].map(({ input, accept, capture, label }) =>
      <input key={label} ref={input} type="file" hidden multiple={!capture} accept={accept} capture={capture} aria-label={label}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          select(files);
        }} />)}
    {camera && <PhotoCamera onClose={() => setCamera(false)} onCapture={(file) => { setCamera(false); select([file]); }} />}
    {pdf && <Suspense fallback={<span role="status" className="attach__error">Loading PDF picker…</span>}>
      <PdfPicker file={pdf} onClose={() => setPdf(null)} onPick={(files) => { setPdf(null); onPick(files); }} />
    </Suspense>}
    {error && <div className="attach__error" role="alert">{error} <button className="link-btn" type="button" onClick={() => setError("")}>Dismiss</button></div>}
  </div>;
});
