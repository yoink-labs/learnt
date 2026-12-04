import type { ConceptComparison, ConceptInference, ConceptRelation } from "@learnt/protocol";

const connections: { from: string; to: string; source: RegExp; target: RegExp; relation: ConceptRelation; explanation: string }[] = [
  {
    from: "Signal timing", to: "Distance rings",
    source: /signal took to arrive|travel time|signal timing|time of flight/i,
    target: /distance rings?|rings? cross|measured distance|satellite [A-C]/i,
    relation: "explains",
    explanation: "The signal's travel time gives the receiver's distance from a satellite. The ring shows every position at that measured distance.",
  },
  {
    from: "Clock drift", to: "Signal timing",
    source: /clock drift|clock bias|receiver clock error/i,
    target: /signal took to arrive|travel time|signal timing|time of flight/i,
    relation: "relates to",
    explanation: "A drifting receiver clock biases the elapsed travel time. The timing measurement then gives a distance that is too long or too short.",
  },
  {
    from: "Clock drift", to: "Logical clocks",
    source: /clock drift|clock bias|receiver clock error/i,
    target: /logical clocks?|lamport clocks?/i,
    relation: "contrasts with",
    explanation: "Clock drift makes physical timestamps disagree across machines. Logical clocks order events without depending on synchronized physical time.",
  },
];

function quote(text: string, pattern: RegExp): string | undefined {
  // Match against sentences or lines, and return a verbatim excerpt.
  return text.split(/(?<=[.!?])\s+|\n/u).map((line) => line.trim()).find(
    (line) => line.length >= 8 && line.length <= 420 && pattern.test(line),
  );
}

export function demoConceptConnection(pair: ConceptComparison): ConceptInference | null {
  for (const link of connections) {
    const sourceQuote = quote(pair.source, link.source);
    const targetQuote = quote(pair.target, link.target);
    if (sourceQuote && targetQuote && (!pair.fromConcept || pair.fromConcept === link.from)) {
      return { sourceConcept: link.from, targetConcept: link.to, sourceQuote, targetQuote, relation: link.relation, explanation: link.explanation };
    }
    const reverseSource = quote(pair.source, link.target);
    const reverseTarget = quote(pair.target, link.source);
    if (reverseSource && reverseTarget && (!pair.fromConcept || pair.fromConcept === link.to)) {
      return { sourceConcept: link.to, targetConcept: link.from,
        sourceQuote: reverseSource, targetQuote: reverseTarget, relation: "relates to", explanation: link.explanation };
    }
  }
  return null;
}
