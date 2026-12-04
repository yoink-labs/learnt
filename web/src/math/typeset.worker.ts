import { typeset } from "./typeset.ts";

self.onmessage = ({ data }: MessageEvent<{ latex: string; display: boolean }>) => {
  self.postMessage({ started: true });
  self.postMessage(typeset(data.latex, data.display));
};
