import { useEffect, useId, useRef, useState } from "react";
import { Equation } from "./MathText.tsx";
import { insertAt, readDerivation, structures, writeDerivation } from "@learnt/protocol";
import { formatEquation } from "./equationEdit.ts";

export function EquationEditor({ latex, display, maxLength, onSave, onClose, mathKeyboard = true, numericAnswer = false, quotePrefixes, saving = false }: {
  latex: string;
  display: boolean;
  mathKeyboard?: boolean;
  numericAnswer?: boolean;
  maxLength: number;
  quotePrefixes?: string[];
  saving?: boolean;
  onSave: (latex: string, display: boolean) => void;
  onClose: () => void;
}) {
  const [original] = useState(() => readDerivation(numericAnswer ? "" : latex));
  const [lines, setLines] = useState(numericAnswer ? [latex] : original.lines);
  const [active, setActive] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const source = writeDerivation({ ...original, lines });
  const [block, setBlock] = useState(display);
  const multiline = lines.length > 1 || !!original.prefix;
  // Inline dollar delimiters require non-whitespace edges and a single line.
  const requiresBlock = multiline || /^\s|\s$|\n/.test(source);
  const stored = numericAnswer ? source : formatEquation(source, block || requiresBlock, quotePrefixes);
  const tooLong = stored.length > maxLength;
  const [systemKeyboard, setSystemKeyboard] = useState(() => !matchMedia("(pointer: coarse)").matches);

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    field.current?.focus();
    return () => modal.close();
  }, []);

  const change = (text: string) => setLines((previous) => previous.map((line, i) =>
    i === active ? (numericAnswer ? text.replace(/\r?\n/g, " ") : text) : line));
  const moveCursor = (direction: -1 | 1) => {
    const el = field.current!;
    const { selectionStart, selectionEnd, value } = el;
    const edge = direction < 0 ? selectionStart : selectionEnd;
    const next = selectionStart === selectionEnd ? edge + direction : edge;
    const cursor = Math.max(0, Math.min(value.length, next));
    el.focus();
    el.setSelectionRange(cursor, cursor);
  };
  const place = (value: string, slot?: readonly [number, number]) => {
    const el = field.current!;
    const edit = insertAt(el.value, el.selectionStart, el.selectionEnd, value, slot);
    change(edit.text);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(edit.start, edit.end);
    });
  };

  return (
    <dialog ref={dialog} className="equation-dialog" aria-labelledby={title} onCancel={(event) => {
      if (saving) event.preventDefault();
      else onClose();
    }}>
      <div className="equation-dialog__header">
        <h2 id={title}>Equation editor</h2>
        <button type="button" className="btn btn--secondary btn--small" disabled={saving} onClick={onClose}>Cancel</button>
      </div>
      <div className="equation-dialog__preview" aria-label="Equation preview">
        {lines.some((line) => line.trim()) ? <Equation latex={source} display={block || requiresBlock} /> : "Preview"}
      </div>
      <div className="equation-dialog__lines">
        {multiline && lines.map((line, i) => (
          <button
            className="equation-dialog__line"
            type="button"
            key={i}
            aria-pressed={i === active}
            onClick={() => {
              setActive(i);
              field.current?.focus();
            }}
          >
            <span>Line {i + 1}</span>
            <code>{line.trim() || "Empty"}</code>
          </button>
        ))}
        <label htmlFor={`${title}-source`}>{multiline ? `LaTeX for line ${active + 1}` : "LaTeX"}</label>
        <textarea
          ref={field}
          id={`${title}-source`}
          value={lines[active]}
          onChange={(e) => change(e.target.value)}
          rows={2}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          inputMode={!mathKeyboard || systemKeyboard ? "text" : "none"}
          aria-invalid={tooLong || undefined}
        />
        {tooLong && <div className="equation__error" role="alert">This equation is too long for the text field.</div>}
      </div>
      {mathKeyboard && <div className="math-keyboard" role="group" aria-label="On-screen math keyboard">
        {structures.map(({ label, glyph, latex, slot }) => (
          <button key={label} type="button" aria-label={label} title={label}
            onPointerDown={(e) => e.preventDefault()} onClick={() => place(latex, slot)}>{glyph}</button>
        ))}
        {[
          ["Alpha", "α", "\\alpha "], ["Beta", "β", "\\beta "], ["Delta", "Δ", "\\Delta "],
          ["Theta", "θ", "\\theta "], ["Mu", "μ", "\\mu "], ["Pi", "π", "\\pi "],
          ...Array.from("789()÷456xy×123=−+0.", (key) => [key, key, ({ "÷": "\\div ", "×": "\\times ", "−": "-" } as Record<string, string>)[key] ?? key]),
        ].map(([label, glyph, latex]) => (
          <button key={label} type="button" aria-label={label}
            onPointerDown={(e) => e.preventDefault()} onClick={() => place(latex!)}>{glyph}</button>
        ))}
        <button type="button" aria-label="Move cursor left" onPointerDown={(e) => e.preventDefault()} onClick={() => moveCursor(-1)}>←</button>
        <button type="button" aria-label="Move cursor right" onPointerDown={(e) => e.preventDefault()} onClick={() => moveCursor(1)}>→</button>
        <button type="button" aria-label="Backspace" onPointerDown={(e) => e.preventDefault()} onClick={() => {
          const el = field.current!;
          if (el.selectionStart === el.selectionEnd) el.setSelectionRange(Math.max(0, el.selectionStart - 1), el.selectionEnd);
          place("");
        }}>⌫</button>
        <button type="button" aria-label="System keyboard" aria-pressed={systemKeyboard} onPointerDown={(e) => e.preventDefault()}
          onClick={() => { setSystemKeyboard(!systemKeyboard); field.current?.focus(); }}>ABC</button>
      </div>}
      <div className="equation-dialog__actions">
        {!numericAnswer && (
          <>
            <button type="button" className="btn btn--secondary btn--small" onClick={() => {
              const next = active + 1;
              setLines((previous) => [...previous.slice(0, next), "", ...previous.slice(next)]);
              setActive(next);
              field.current?.focus();
            }}>{multiline ? `Insert after line ${active + 1}` : "Add line"}</button>
            <label className="equation-dialog__display">
              <input type="checkbox" checked={block || requiresBlock} disabled={requiresBlock} onChange={(e) => setBlock(e.target.checked)} /> Block
            </label>
          </>
        )}
        <button type="button" className="btn btn--primary btn--small" disabled={saving || tooLong || !lines.some((line) => line.trim())}
          onClick={() => onSave(source, block || requiresBlock)}>{numericAnswer ? "Use equation" : latex ? "Save equation" : "Insert equation"}</button>
      </div>
    </dialog>
  );
}
