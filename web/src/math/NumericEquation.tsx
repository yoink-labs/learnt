import { useState } from "react";
import { EquationEditor } from "./EquationEditor.tsx";

export function NumericEquation({ answer, disabled, maxLength, onChange }: {
  answer: string;
  disabled: boolean;
  maxLength: number;
  onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <button type="button" className="btn btn--secondary btn--small" aria-haspopup="dialog" disabled={disabled} onClick={() => setEditing(true)}>
        Equation editor
      </button>
      {editing && (
        <EquationEditor latex={answer} display={false} numericAnswer maxLength={maxLength}
          onSave={(source) => {
            onChange(source);
            setEditing(false);
          }}
          onClose={() => setEditing(false)} />
      )}
    </>
  );
}
