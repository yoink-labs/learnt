import { useState } from "react";
import {
  chooseDefaultTutor, consultantChoices, editableRouting, handoffLabel, moveFallback, withConsultants,
  type ModelChoice, type SettingsSnapshot, type TutorRouting,
} from "@learnt/protocol";
import { Attribution, Card, Row } from "./fields.tsx";
import type { SaveSetting } from "./useSettings.ts";

export function Models({ snapshot, save, offline, retry }: {
  snapshot: SettingsSnapshot; save: SaveSetting; offline: boolean; retry: () => void;
}) {
  const { tutor, routes, routingSetBy: by } = snapshot;
  const models = tutor.models;
  const routing = editableRouting(tutor);
  const consultants = consultantChoices(routing);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState(false);
  const [dragged, setDragged] = useState<number | null>(null);
  const label = (id: string) => models.find((model) => model.id === id)?.label ?? id;
  const providers = tutor.readiness.providers ?? Array.from(new Set(models.map((model) => model.provider))).map((id) => ({
    id, label: id === "demo" ? "Demo tutor" : id, installed: true, available: true, authenticated: true, loginCommand: null,
  }));
  const update = (next: TutorRouting) => {
    setError("");
    void save({ kind: "routing.set", routing: next }).catch((e: Error) => setError(e.message));
  };
  const reorder = (from: number, to: number) => {
    const next = moveFallback(routing, from, to);
    if (!offline && next !== routing) update(next);
  };
  const primary = routing.tutors[0];
  const pick = (id: string): ModelChoice => ({ modelId: id, effort: null });
  const missing = !models.length && !tutor.routing;
  const { detail } = tutor.readiness;

  if (missing) return <section className="settings-missing" aria-label="No model provider available">
    <div className="settings-missing__icon" aria-hidden="true">◇</div>
    <h2>{providers.some((provider) => provider.authenticated) ? "No model is available" : "No model provider signed in"}</h2>
    <p>{detail || "Sign in to a provider on your Mac host to make its models available here."}</p>
    <button type="button" className="btn btn--primary" onClick={() => setSetup(!setup)} aria-expanded={setup}>Sign in on the Mac</button>
    {setup && <ProviderSetup commands={providers.flatMap((provider) => provider.loginCommand ? [provider.loginCommand] : [])} retry={retry} />}
  </section>;

  return <>
    <div className="provider-strip" aria-label="Provider status">
      {providers.map((provider) => <section className="provider-card" key={provider.id}>
        <div><strong>{provider.label}</strong><span className={`provider-status${provider.available ? " provider-status--ok" : ""}`}>
          {provider.id === "demo" ? "Local demo" : provider.available ? "Available" : provider.authenticated ? "Unavailable" : provider.installed ? "Signed out" : "Install required"}
        </span></div>
        <div><Attribution scope="Host" by={provider.authenticated && provider.id !== "demo" ? "learner" : "default"} />
          <span>{models.filter((model) => model.provider === provider.id).length} {models.filter((model) => model.provider === provider.id).length === 1 ? "model" : "models"}</span></div>
        {provider.loginCommand && !provider.authenticated && <button type="button" className="link-btn" onClick={() => setSetup(!setup)}>Sign in on the Mac</button>}
      </section>)}
    </div>
    {setup && <ProviderSetup commands={providers.flatMap((provider) => provider.loginCommand ? [provider.loginCommand] : [])} retry={retry} />}
    {!tutor.readiness.ready && detail && <p className="setting-error" role="status">{detail}</p>}
    {error && <p role="alert" className="settings-feedback setting-error">{error}</p>}
    <Card title="Routing & default tutor" actions={tutor.routing && <button type="button" className="btn btn--secondary btn--small" onClick={() => update({
      tutors: [], consultant: null, auto: false, fallbackOnProviderFailure: false,
    })}>Reset routing</button>}>
      <Row label="Default tutor" description="Starts new lessons and takes over when you change routing." by={by}>
        <select aria-label="Default tutor" value={primary?.modelId ?? ""} onChange={(e) => update(chooseDefaultTutor(routing, e.target.value))}>
          {!primary && <option value="" disabled>Choose a classroom model</option>}
          {primary && !models.some((model) => model.id === primary.modelId) && <option value={primary.modelId}>{label(primary.modelId)} (unavailable)</option>}
          {models.filter((model) => model.classroom).map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select>
      </Row>
      <Row label="Auto routing" description="Ask an enabled consultant for private advice when the learner gets stuck." by={by}>
        <Switch label="Auto routing" checked={routing.auto} onChange={(auto) => update({ ...routing, auto })} disabled={!primary} />
      </Row>
      <Row label="Background connections model" description="The model preference for background concept connections." by={by}>
        <select aria-label="Background connections model" value={routing.backgroundModel ?? ""} disabled={!primary}
          onChange={(e) => update({ ...routing, backgroundModel: e.target.value || null })}>
          <option value="">No model selected</option>
          {routing.backgroundModel && !models.some((model) => model.id === routing.backgroundModel) && <option value={routing.backgroundModel}>{routing.backgroundModel} (unavailable)</option>}
          {models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select>
      </Row>
    </Card>
    <Card title="Enabled models & consultation">
      <div className="settings-table-wrap">
        <table className="settings-table">
          <thead><tr><th>Model</th><th>Reasoning effort</th><th>Classroom role</th><th>May consult</th><th>Scope & source</th></tr></thead>
          <tbody>
            {models.map((model) => {
              const choice = routing.tutors.find((choice) => choice.modelId === model.id);
              const consultant = consultants.find((entry) => entry.modelId === model.id);
              const enabled = choice ?? consultant;
              return <tr key={model.id}>
                <td><strong>{model.label}</strong><small>{model.provider}</small></td>
                <td><select aria-label={`${model.label} reasoning effort`} disabled={!enabled || !model.efforts.length}
                  value={enabled?.effort ?? ""} onChange={(e) => {
                    const effort = e.target.value || null;
                    update(withConsultants({ ...routing, tutors: routing.tutors.map((item) => item.modelId === model.id ? { ...item, effort } : item) },
                      consultants.map((item) => item === consultant ? { ...item, effort } : item)));
                  }}>
                  <option value="">Provider default</option>
                  {model.efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
                </select></td>
                <td><label className="setting-check"><input type="checkbox" checked={!!choice} aria-label={`Enable ${model.label} for the classroom`}
                  disabled={!model.classroom || choice && choice === primary} onChange={() => update({
                    ...routing, tutors: choice ? routing.tutors.filter((item) => item !== choice) : [...routing.tutors, pick(model.id)],
                  })} />{choice && choice === primary ? "Default" : !model.classroom ? "Read-only" : "Eligible"}</label></td>
                <td><Switch label={`Consult ${model.label}`} disabled={!primary} checked={!!consultant}
                  onChange={() => update(withConsultants(routing, consultant ? consultants.filter((item) => item !== consultant) : [...consultants, choice ?? pick(model.id)]))} /></td>
                <td><Attribution by={by} /></td>
              </tr>;
            })}
            {!models.length && <tr><td colSpan={5}>Provider catalog unavailable. Current routing is shown below.</td></tr>}
          </tbody>
        </table>
      </div>
    </Card>
    <div className="models-lower">
    <Card title="Fallback order" actions={<span className="setting-description">Checked in order when a trigger fires</span>}>
      <ol className="fallback-list">
        {routing.tutors.map((model, index) => <li className="fallback-row" key={model.modelId} draggable={index > 0 && !offline}
          onDragStart={(event) => { setDragged(index); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", model.modelId); }}
          onDragEnd={() => setDragged(null)} onDragOver={(event) => { if (dragged !== null && index > 0) event.preventDefault(); }}
          onDrop={(event) => { event.preventDefault(); if (dragged !== null) reorder(dragged, index); setDragged(null); }}>
          <span className="fallback-grip" aria-hidden="true">{index > 0 ? "⠿" : ""}</span>
          <span className="fallback-rank">{index + 1}</span>
          <strong>{label(model.modelId)}</strong>
          <span className="fallback-role">{index === 0 ? "Default" : model.effort ?? "Provider default"}</span>
          <Attribution by={by} />
          <div className="fallback-actions">
            {index > 0 && <>
              <button type="button" className="btn btn--secondary" disabled={index === 1}
                aria-label={`Move ${label(model.modelId)} up`} onClick={() => reorder(index, index - 1)}>↑</button>
              <button type="button" className="btn btn--secondary" disabled={index === routing.tutors.length - 1}
                aria-label={`Move ${label(model.modelId)} down`} onClick={() => reorder(index, index + 1)}>↓</button>
              {!models.some((option) => option.id === model.modelId) && <button className="btn btn--secondary" type="button"
                onClick={() => update({ ...routing, tutors: routing.tutors.filter((choice) => choice !== model) })}>Remove</button>}
            </>}
          </div>
        </li>)}
        {!primary && <li className="setting-description">Choose a default tutor to start the order.</li>}
      </ol>
      <div className="fallback-triggers">
        <strong>Fallback triggers</strong>
        <Attribution by={by} />
        <label className="setting-check"><input type="checkbox" disabled={!primary} checked={routing.fallbackOnUsageLimit ?? true}
          onChange={(e) => update({ ...routing, fallbackOnUsageLimit: e.target.checked })} /> Usage limit</label>
        <label className="setting-check"><input type="checkbox" disabled={!primary} checked={routing.fallbackOnUnavailable ?? true}
          onChange={(e) => update({ ...routing, fallbackOnUnavailable: e.target.checked })} /> Model unavailable</label>
        <label className="setting-check"><input type="checkbox" disabled={!primary} checked={routing.fallbackOnProviderFailure}
          onChange={(e) => update({ ...routing, fallbackOnProviderFailure: e.target.checked })} /> Provider error</label>
        <label className="setting-check"><input type="checkbox" disabled={!primary} checked={routing.fallbackOnTimeout ?? false}
          onChange={(e) => update({ ...routing, fallbackOnTimeout: e.target.checked })} /> Timeout</label>
        <label className="setting-check"><input type="checkbox" disabled={!primary} checked={routing.fallbackOnContextOverflow ?? false}
          onChange={(e) => update({ ...routing, fallbackOnContextOverflow: e.target.checked })} /> Context overflow</label>
      </div>
    </Card>
    <Card title="Recent routes">
      {!routes.length && <p className="settings-empty">Routes appear here after a turn with configured routing.</p>}
      {routes.map(({ turnId, lessonId, title, createdAt, route }) => <div className="route-row" key={turnId}>
        <div><strong>{route.active.label}</strong><span className="setting-description"> · {title}</span></div>
        <p>{route.switches.length ? route.switches.map((step, i) => <span key={i}>{handoffLabel(step.reason)} · {step.from.label} → {step.to.label}<br /></span>)
          : route.selectedBy === "continuation" ? "Continued with the active tutor" : route.selectedBy === "default" ? "Used the configured default tutor" : "Used the active tutor"}
          {route.consultant && <span><br />Consulted {route.consultant.label} for this question</span>}</p>
        <time dateTime={createdAt}>{new Date(createdAt).toLocaleString()}</time>
        <a href={`#/lessons/${lessonId}`}>Open lesson</a>
      </div>)}
    </Card>
    </div>
  </>;
}

export function Switch({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  return <button type="button" className="setting-switch" role="switch" aria-label={label} aria-checked={checked}
    disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}

function ProviderSetup({ commands, retry }: { commands: string[]; retry: () => void }) {
  return <div className="provider-setup">
    <p>{commands.length ? "Run the provider sign-in command in Terminal on your Mac host." : "Open DAEX on your Mac host and connect a tutor provider. If a runtime or provider is missing, install it on that Mac first."}</p>
    {commands.map((command) => <code key={command}>{command}</code>)}
    <button type="button" className="btn btn--secondary btn--small" onClick={retry}>Check provider status</button>
  </div>;
}
