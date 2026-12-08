import { firstAnswerText, questionOptions, type BankEntry, type CardRevisit, type HostApi } from "@learnt/protocol";
import { diagramDescription, proseBlock, terminalText, textBlock, transcriptLine } from "./terminalView.ts";

export const BANK_HELP = `  :bank             List saved cards across lessons
  :revisit <number> Open a saved card from the list`;

function describeCard({ lessonTitle, question, messages, objects, canvasSequence, firstAttempt, correction }: CardRevisit): string {
  return [
    `Revisit · ${terminalText(lessonTitle).replaceAll("\n", " ")}`,
    "Original exchange",
    ...(messages.length ? messages.map(transcriptLine) : ["  No exchange messages available."]),
    proseBlock(`Saved question (version ${question.version})`, question.prompt),
    ...(questionOptions(question.criteria) ?? []).map((option, index) => textBlock(`  ${index + 1}.`, option)),
    diagramDescription(objects, { question }, `Original diagram (frozen at sequence ${canvasSequence})`),
    textBlock("First answer (preserved)", firstAnswerText(firstAttempt).replaceAll("\t", "    ")),
    ...(firstAttempt ? [proseBlock("First check", firstAttempt.result.feedback)] : []),
    ...(correction ? [proseBlock("Tutor correction", correction.text)] : []),
  ].join("\n\n");
}

export function terminalBank(api: Pick<HostApi, "bank" | "revisitCard">, write: (text: string) => void) {
  let cards: BankEntry[] = [];

  return async (verb: ":bank" | ":revisit", arg: string): Promise<void> => {
    if (verb === ":bank") {
      if (arg) throw new Error("Use :bank on its own.");
      cards = [];
      ({ cards } = await api.bank());
      write(cards.length ? [
        "Saved cards",
        ...cards.map(({ lessonTitle, question }, index) =>
          proseBlock(`${index + 1}. ${terminalText(lessonTitle).replaceAll("\n", " ")}`, question.prompt)),
        "Use :revisit <number> to open a saved card.",
      ].join("\n") : "No saved cards yet.");
      return;
    }

    const entry = /^[1-9]\d*$/.test(arg) ? cards[Number(arg) - 1] : undefined;
    if (!entry) throw new Error("Use :bank, then :revisit with a listed card number.");
    write(describeCard(await api.revisitCard(entry.card.lessonId, entry.card.id)));
  };
}
