export function downloadJson(filename: string, content: unknown, indent = 2): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, indent)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
