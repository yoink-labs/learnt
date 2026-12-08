import { filterBank, firstAnswerText, questionOptions, type BankEntry, type CardRevisit, type HostApi } from "@learnt/protocol";
import { diagramDescription, proseBlock, terminalText, textBlock, transcriptLine } from "./terminalView.ts";

export const BANK_HELP = `  :save             Save the current question to the bank
  :bank [query]     List saved cards, or search by topic, lesson, or goal
  :revisit <number> Open a saved card from the list
  :bank-practice <number>  Start fresh online practice for a saved card`;

function describeCard({ lessonTitle, question, messages, objects, canvasSequence, firstAttempt, correction, practice }: CardRevisit): string {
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
    ...(practice.length ? ["Linked practice", ...practice.flatMap(({ question, attempts }, index) => [
      proseBlock(`Practice ${index + 1}`, question.prompt),
      ...(attempts.length ? attempts.flatMap((attempt) => [
        textBlock(`Attempt ${attempt.number} (question version ${attempt.questionVersion})`, firstAnswerText(attempt).replaceAll("\t", "    ")),
        proseBlock(attempt.result.status === "ungraded" ? "Submitted" : "Practice check", attempt.result.feedback),
      ]) : ["  No attempts yet."]),
    ])] : []),
  ].join("\n\n");
}

export function terminalBank(
  api: Pick<HostApi, "bank" | "revisitCard">,
  write: (text: string) => void,
  startPractice: (lessonId: string, cardId: string) => Promise<void>,
) {
  let cards: BankEntry[] = [];

  return async (verb: ":bank" | ":revisit" | ":bank-practice", arg: string): Promise<void> => {
    if (verb === ":bank") {
      cards = [];
      const bank = await api.bank();
      cards = arg ? filterBank(bank.cards, arg) : bank.cards;
      write(cards.length ? [
        "Saved cards",
        ...cards.map(({ lessonTitle, question }, index) =>
          proseBlock(`${index + 1}. ${terminalText(lessonTitle).replaceAll("\n", " ")}`, question.prompt)),
        "Use :revisit <number> to revisit a card or :bank-practice <number> to start fresh online practice.",
      ].join("\n") : arg ? "No saved cards match. Use :bank to list all saved cards." : "No saved cards yet.");
      return;
    }

    const entry = /^[1-9]\d*$/.test(arg) ? cards[Number(arg) - 1] : undefined;
    if (!entry) throw new Error(`Use :bank, then ${verb} with a listed card number.`);
    if (verb === ":bank-practice") {
      await startPractice(entry.card.lessonId, entry.card.id);
      return;
    }
    write(describeCard(await api.revisitCard(entry.card.lessonId, entry.card.id)));
  };
}
