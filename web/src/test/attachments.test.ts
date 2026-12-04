import { HttpError, type HostApi } from "@learnt/protocol";
import { expect, it, vi } from "vitest";
import { isPdf, pageRange } from "../attachments/files.ts";
import { deliverAttachments, retryAttachment, type AttachmentIntent } from "../attachments/outbox.ts";

it("accepts inclusive page ranges, removes duplicates and rejects invalid pages", () => {
  expect(isPdf({ type: "application/octet-stream", name: "Homework.PDF" })).toBe(true);
  expect(isPdf({ type: "image/jpeg", name: "Homework.jpg" })).toBe(false);
  expect(pageRange("5, 2–4, 3", 12)).toEqual([2, 3, 4, 5]);
  for (const input of ["", "0", "2-", "3.5", "5–3", "1-13", "1,2,"]) expect(pageRange(input, 12)).toBeNull();
});

it("retries a lost receipt with the original command ID, same ordered pages and unchanged draft cutoff", async () => {
  const file = new File(["PNG"], "Worksheet.pdf", { type: "image/png" });
  const intent: AttachmentIntent = {
    lessonId: "lesson", command: { kind: "message.send", commandId: "stable", text: "Read these", draftAt: 123 },
    files: [2, 5].map((page) => ({ file, page, source: "phone", name: "Worksheet.pdf" })),
  };
  const uploadImage = vi.fn().mockResolvedValueOnce({ hash: "two" }).mockResolvedValueOnce({ hash: "five" })
    .mockResolvedValueOnce({ hash: "two" }).mockResolvedValueOnce({ hash: "five" });
  const command = vi.fn().mockRejectedValueOnce(new HttpError(0, "network", "lost response")).mockResolvedValueOnce({ sequence: 3 });
  const api = { uploadImage, command } as Pick<HostApi, "uploadImage" | "command">;
  await expect(deliverAttachments(api, intent)).rejects.toSatisfy(retryAttachment);
  await expect(deliverAttachments(api, intent)).resolves.toMatchObject({ sequence: 3 });
  const expected = {
    ...intent.command,
    attachments: [{ hash: "two", page: 2, source: "phone", name: "Worksheet.pdf" }, { hash: "five", page: 5, source: "phone", name: "Worksheet.pdf" }],
  };
  expect(command.mock.calls).toEqual([["lesson", expected], ["lesson", expected]]);
  expect(retryAttachment(new HttpError(409, "turn_in_progress", "wait"))).toBe(true);
  expect(retryAttachment(new HttpError(415, "unsupported_image", "bad file"))).toBe(false);
});
