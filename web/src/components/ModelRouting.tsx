import { useEffect, useRef, useState, type FormEvent } from "react";
import { handoffLabel, type CatalogModel, type ModelChoice, type TutorRoute, type TutorRouting } from "@learnt/protocol";
import type { TutorInfo } from "../api.ts";
import { errorText } from "../chat.ts";

export function RouteNotice({ route }: { route: TutorRoute }) {
  if (!route.switches.length && !route.consultant) return null;
  return (
    <div className="route-notice" role="status" data-testid="route-notice">
      {route.switches.map(({ from, to, reason }, i) => (
        <div key={i}>
          <strong>{handoffLabel(reason)}</strong>
          <span>{from.label} → {to.label}. Your lesson continues here.</span>
        </div>
      ))}
      {route.consultant && (
        <div>
          <strong>Consulted for this question</strong>
          <span>{route.consultant.label} advised. {route.active.label} is your tutor.</span>
        </div>
      )}
    </div>
  );
}

function Effort({ model, choice, onChange }: {
  model?: CatalogModel;
  choice: ModelChoice;
  onChange: (choice: ModelChoice) => void;
}) {
  if (!model?.efforts.length) return null;
  return (
    <label className="model-routing__field">
      Effort
      <select value={choice.effort ?? ""} onChange={(e) => onChange({ ...choice, effort: e.target.value || null })}>
        <option value="">Provider default</option>
        {model.efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
      </select>
    </label>
  );
}

export function ModelRouting({ tutor, onSave, onClose }: {
  tutor: TutorInfo;
  onSave: (routing: TutorRouting) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [config, setConfig] = useState<TutorRouting>(() => tutor.routing ?? {
    tutors: [], consultant: null, auto: true, fallbackOnProviderFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { tutors, consultant } = config;
  const models = tutor.models.filter((model) => model.classroom);
  const available = models.filter((model) => !tutors.some((choice) => choice.modelId === model.id));
  const at = (i: number, choice: ModelChoice) => setConfig({ ...config, tutors: tutors.map((old, index) => index === i ? choice : old) });

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onSave(tutors.length ? config : { ...config, consultant: null });
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const move = (from: number, to: number) => {
    const next = [...tutors];
    [next[from], next[to]] = [next[to]!, next[from]!];
    setConfig({ ...config, tutors: next });
  };

  return (
    <dialog ref={dialog} className="equation-dialog model-routing" aria-labelledby="model-routing-title"
      onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <div className="equation-dialog__header">
        <h2 id="model-routing-title">Tutor models</h2>
        <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={onClose}>Close</button>
      </div>
      <form onSubmit={save}>
        <fieldset className="model-routing__options" disabled={busy}>
          <legend>Tutor and fallback order</legend>
          {!tutors.length && <p>The Mac’s default tutor is used until you choose a model.</p>}
          {tutors.map((choice, i) => {
            const model = models.find((entry) => entry.id === choice.modelId);
            const label = model?.label ?? choice.modelId;
            return (
              <div className="model-routing__row" key={choice.modelId}>
                <label className="model-routing__field">
                  {i === 0 ? "Default tutor" : `Fallback ${i}`}
                  <select value={choice.modelId} onChange={(e) => at(i, { modelId: e.target.value, effort: null })}>
                    {!model && <option value={choice.modelId}>{label} (unavailable)</option>}
                    {[...(model ? [model] : []), ...available].map((entry) => (
                      <option key={entry.id} value={entry.id}>{entry.label}</option>
                    ))}
                  </select>
                </label>
                <Effort model={model} choice={choice} onChange={(next) => at(i, next)} />
                <div className="model-routing__order">
                  <button type="button" className="btn btn--secondary btn--small" aria-label={`Move ${label} up`}
                    disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
                  <button type="button" className="btn btn--secondary btn--small" aria-label={`Move ${label} down`}
                    disabled={i === tutors.length - 1} onClick={() => move(i, i + 1)}>↓</button>
                  <button type="button" className="btn btn--secondary btn--small" aria-label={`Remove ${label}`}
                    onClick={() => setConfig({ ...config, tutors: tutors.filter((_, index) => index !== i) })}>Remove</button>
                </div>
              </div>
            );
          })}
          {!!available.length && tutors.length < 20 && (
            <select aria-label={tutors.length ? "Add fallback" : "Choose default tutor"} value=""
              onChange={(e) => { if (e.target.value) setConfig({ ...config, tutors: [...tutors, { modelId: e.target.value, effort: null }] }); }}>
              <option value="">{tutors.length ? "Add fallback…" : "Choose default tutor…"}</option>
              {available.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
            </select>
          )}
          <label><input type="checkbox" checked={config.fallbackOnProviderFailure}
            onChange={(e) => setConfig({ ...config, fallbackOnProviderFailure: e.target.checked })} /> Also switch on provider failures</label>
        </fieldset>
        <fieldset className="model-routing__options" disabled={!tutors.length || busy}>
          <legend>Consultation</legend>
          <label><input type="checkbox" checked={config.auto}
            onChange={(e) => setConfig({ ...config, auto: e.target.checked })} /> Auto consult on difficult questions</label>
          <div className="model-routing__row">
            <label className="model-routing__field">
              Consultant
              <select value={consultant?.modelId ?? ""} onChange={(e) => setConfig({
                ...config, consultant: e.target.value ? { modelId: e.target.value, effort: null } : null,
              })}>
                <option value="">None</option>
                {consultant && !tutor.models.some((model) => model.id === consultant.modelId)
                  && <option value={consultant.modelId}>{consultant.modelId} (unavailable)</option>}
                {tutor.models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
              </select>
            </label>
            {consultant && <Effort model={tutor.models.find((model) => model.id === consultant.modelId)}
              choice={consultant} onChange={(choice) => setConfig({ ...config, consultant: choice })} />}
          </div>
        </fieldset>
        {error && <p className="model-routing__error" role="alert">{error}</p>}
        <div className="equation-dialog__actions">
          <button type="submit" className="btn btn--primary btn--small" disabled={busy}>{busy ? "Saving…" : "Save models"}</button>
        </div>
      </form>
    </dialog>
  );
}
