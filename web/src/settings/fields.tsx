import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SET_BY_LABEL, type SetBy } from "@learnt/protocol";

export function Attribution({ scope = "Library", by = "default" }: { scope?: string; by?: SetBy }) {
  return <span className="setting-attribution"><span className="setting-scope">{scope}</span><span>{SET_BY_LABEL[by]}</span></span>;
}

export function Card({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="settings-card">
    <div className="settings-card__head"><h2>{title}</h2>{actions}</div>
    {children}
  </section>;
}

export function Row({ label, description, scope, by, children }: {
  label: string; description?: string; scope?: string; by?: SetBy; children: ReactNode;
}) {
  return <div className="setting-row">
    <div className="setting-info">
      <div className="setting-label"><strong>{label}</strong><Attribution scope={scope} by={by} /></div>
      {description && <div className="setting-description">{description}</div>}
    </div>
    <div className="setting-control">{children}</div>
  </div>;
}

/** Text edits commit on blur or Enter (multiline on blur). Invalid values remain visible for correction. */
export function EditField({ label, value, sequence, commit, multiline, type = "text", min, max, readOnly }: {
  label: string; value: string; sequence: number;
  commit: (value: string, sequence: number) => Promise<unknown>;
  readOnly?: boolean; multiline?: boolean; type?: "text" | "number"; min?: number; max?: number;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  const id = useId();
  const base = useRef(sequence);
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setDraft(value);
  }, [value]);
  const props = {
    "aria-label": label, value: draft, readOnly, "aria-invalid": !!error, "aria-describedby": error ? id : undefined,
    onFocus: () => { base.current = sequence; },
    onChange: (event: { target: { value: string } }) => { touched.current = true; setDraft(event.target.value); setError(""); },
    onBlur: () => {
      if (readOnly) return;
      if (draft === value) {
        touched.current = false;
        setError("");
        return;
      }
      void commit(draft, base.current).then(() => { touched.current = false; }, (e: Error) => setError(e.message));
    },
  };
  return <div className="settings-field">
    {multiline ? <textarea {...props} rows={5} /> : <input {...props} type={type} min={min} max={max}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />}
    {error && <small role="alert" className="setting-error" id={id}>{error}</small>}
  </div>;
}
