import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

function worksheet() {
  const pages = ["Fixed pulley", "Rope tension", "Moving pulley"];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((title, index) => {
      const note = index === 2 ? "Two rope segments support the load." : "Pulley systems";
      const content = `0.1 0.24 0.35 rg 0 270 560 90 re f
1 1 1 rg BT /F1 14 Tf 48 304 Td (PHYSICS WORKSHEET - PAGE ${index + 1}) Tj ET
0.1 0.24 0.35 rg BT /F1 34 Tf 48 215 Td (${title}) Tj ET
BT /F1 21 Tf 48 170 Td (${note}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 560 360] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

test("opens the exact cited PDF page after restarting the host", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const chat = page.getByRole("region", { name: "Conversation" });
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("How does a pulley system work?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  const replies = chat.getByTestId("tutor-message");
  await expect(replies).toHaveCount(1);
  await chat.getByLabel("Choose attachment files").setInputFiles({
    name: "Pulley worksheet.pdf", mimeType: "application/pdf", buffer: worksheet(),
  });
  const picker = page.getByRole("dialog", { name: "Choose PDF pages" });
  await picker.getByRole("button", { name: "Page 1" }).click();
  await picker.getByRole("button", { name: "Page 3" }).click();
  await picker.getByRole("button", { name: "Add 2 pages" }).click();
  await expect(picker).toHaveCount(0);
  const input = chat.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("What happens when the pulley moves with the load?");
  await expect(input).toHaveValue("What happens when the pulley moves with the load?");
  await chat.getByRole("button", { name: "Send", exact: true }).click();
  const reply = replies.last();
  const title = "Pulley worksheet.pdf · page 3";
  const source = reply.getByRole("button", { name: title, exact: true });
  await expect(reply).toContainText("Two rope segments support the moving pulley.");
  await expect(reply.getByRole("list", { name: "PDF sources" }).getByRole("listitem")).toHaveCount(1);
  await expect(replies.first().getByRole("list", { name: "PDF sources" })).toHaveCount(0);
  await expect(source).toBeVisible();
  const lastLearner = chat.getByTestId("learner-message").last();
  const originalPage = await lastLearner.getByRole("link", { name: title, exact: true }).getAttribute("href");
  expect(originalPage).toMatch(/\/assets\/[a-f0-9]{64}$/);

  if (proof) await page.waitForTimeout(900);
  await host.restart();
  await page.reload();
  await expect(source).toBeVisible();
  await source.scrollIntoViewIfNeeded();
  if (proof) {
    await reply.screenshot({ path: testInfo.outputPath("saved-pdf-citation.png") });
    await page.waitForTimeout(1100);
  }
  await source.click();
  const saved = page.getByRole("dialog", { name: title });
  const image = saved.getByRole("img", { name: title });
  await expect(image).toHaveAttribute("src", originalPage!);
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
  if (proof) {
    await page.waitForTimeout(1650);
    await page.close();
  } else {
    await page.keyboard.press("Escape");
    await expect(saved).toHaveCount(0);
    await expect(source).toBeFocused();
  }
});
