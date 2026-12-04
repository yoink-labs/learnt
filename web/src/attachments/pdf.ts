import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { MAX_ATTACHMENT_PAGES, MAX_IMAGE_BYTES } from "@learnt/protocol";

GlobalWorkerOptions.workerSrc = worker;

export async function loadPdf(file: File) {
  if (file.size > MAX_IMAGE_BYTES) throw new Error("Choose a PDF up to 12 MB.");
  const data = new Uint8Array(await file.arrayBuffer());
  // Embedded scripts, external assets and embedded fonts play no role in page import.
  const loading = getDocument({ data, useSystemFonts: true, disableFontFace: true,
    useWasm: false, maxImageSize: 24_000_000 });
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > MAX_ATTACHMENT_PAGES) throw new Error(`Choose a PDF with up to ${MAX_ATTACHMENT_PAGES} pages.`);
    return pdf;
  } catch (error) {
    await loading.destroy().catch(() => {});
    throw error;
  }
}

export async function renderPage(pdf: PDFDocumentProxy, number: number, maxSide: number, type = "image/png") {
  const page = await pdf.getPage(number);
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: maxSide / Math.max(original.width, original.height) });
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width < 1 || viewport.height < 1) {
    throw new Error("This PDF page has invalid dimensions.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await page.render({ canvas, viewport, intent: "print", annotationMode: 0 }).promise;
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not render this PDF page.")), type, 0.9);
    });
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}
