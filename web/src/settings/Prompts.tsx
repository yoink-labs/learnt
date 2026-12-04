import { useEffect, useRef, useState } from "react";
import { newCommandId, type EffectiveInstructions, type SettingsEdit, type SettingsSnapshot } from "@learnt/protocol";
import { api } from "../api.ts";
import { Attribution, Card, EditField, Row } from "./fields.tsx";
import { INSTRUCTIONS_CACHE_KEY, type SaveSetting } from "./useSettings.ts";

export function Prompts({ snapshot, save, offline, saving }: { snapshot: SettingsSnapshot; save: SaveSetting; offline: boolean; saving: boolean }) {
  const locked = offline || saving;
  const { sequence, prompts, defaultPromptId, defaultPromptSetBy, focuses, lessons } = snapshot;
  const [selectedId, setSelectedId] = useState(defaultPromptId);
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState(() => {
    try {
      const cached = JSON.parse(sessionStorage.getItem(INSTRUCTIONS_CACHE_KEY) ?? "null") as EffectiveInstructions | null;
      return cached?.lessonId ? `lesson:${cached.lessonId}` : cached?.focus ?? "";
    } catch { return ""; }
  });
  const [error, setError] = useState("");
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [effective, setEffective] = useState<EffectiveInstructions | null>(() => {
    try { return JSON.parse(sessionStorage.getItem(INSTRUCTIONS_CACHE_KEY) ?? "null"); } catch { return null; }
  });
  const [seenTarget, setSeenTarget] = useState(target);
  const input = useRef<HTMLInputElement>(null);
  const selected = prompts.find((prompt) => prompt.id === selectedId) ?? prompts[0]!;
  const current = selected.current;
  const lessonId = target.startsWith("lesson:") ? target.slice(7) : undefined;
  const focusId = target.startsWith("topic:") ? target : undefined;

  useEffect(() => {
    if (offline) return;
    let ignore = false;
    void api.effectiveInstructions(lessonId, focusId).then((value) => {
      if (ignore) return;
      setEffective(value);
      setSeenTarget(target);
      try { sessionStorage.setItem(INSTRUCTIONS_CACHE_KEY, JSON.stringify(value)); } catch { /* Storage may be unavailable. */ }
    }, (e: Error) => { if (!ignore) setError(e.message); });
    return () => { ignore = true; };
  }, [focusId, lessonId, offline, sequence, target, focuses.length, snapshot.routes[0]?.turnId]);

  const update = async (edit: SettingsEdit, expected = sequence) => {
    setError("");
    return save(edit, expected);
  };
  const action = (edit: SettingsEdit) => { void update(edit).catch((e: Error) => setError(e.message)); };
  const createPrompt = () => {
    const id = newCommandId();
    void update({ kind: "prompt.save", id, title: "Untitled prompt", text: current.text })
      .then(() => { setSelectedId(id); setFilter(""); setSelectedVersion(null); }, (e: Error) => setError(e.message));
  };

  const exportPrompts = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({
      prompts: prompts.map(({ current: { title, text } }) => ({ title, text })),
    }, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "learnt-prompts.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importPrompts = async (file: File) => {
    try {
      if (file.size > 250_000) throw new Error("Use a prompt file under 250 KB.");
      const data = JSON.parse(await file.text()) as { prompts?: unknown[] };
      if (!Array.isArray(data?.prompts) || !data.prompts.length || data.prompts.length > 100) throw new Error("Choose a learnt prompt export with 1–100 prompts.");
      const entries = data.prompts.map((prompt) => {
        if (!prompt || typeof prompt !== "object" || !("title" in prompt) || !("text" in prompt)
          || typeof prompt.title !== "string" || typeof prompt.text !== "string") throw new Error("Each prompt needs a name and instructions.");
        return { id: newCommandId(), title: prompt.title, text: prompt.text };
      });
      await update({ kind: "prompt.import", prompts: entries });
      setSelectedId(entries[0]!.id);
      setSelectedVersion(null);
      setFilter("");
    } catch (e) { setError(e instanceof Error ? e.message : "That prompt file could not be read."); }
  };

  const matched = prompts.filter(({ current: prompt }) => `${prompt.title} ${prompt.text}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const view = effective && (offline || seenTarget === target) ? effective : null;
  const editingFocus = view?.focus ?? focusId ?? (lessonId ? `lesson:${lessonId}` : null);
  const setting = editingFocus ? snapshot.focusInstructions[editingFocus] : null;
  const focusScope = editingFocus?.startsWith("lesson:") ? "Lesson" : "Focus";
  const contextLesson = view?.lessonId && lessons.find(({ id }) => id === view.lessonId)?.label;
  const historical = selected.history.find((version) => version.version === selectedVersion);

  return <div className="settings-host-fields">
    {error && <p className="setting-error" role="alert">{error}</p>}
    <div className="prompts-grid">
      <Card title="Prompt library" actions={<button className="btn btn--secondary btn--small" type="button" onClick={createPrompt} disabled={locked}>New prompt</button>}>
        <div className="prompt-list">
          <input aria-label="Search prompts" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search prompts…" />
          {matched.map((prompt) => <button key={prompt.id} type="button" className="prompt-option"
            aria-pressed={prompt.id === selected.id}
            onClick={() => { setSelectedId(prompt.id); setSelectedVersion(null); }}>
            <span>{prompt.current.title}{prompt.id === defaultPromptId && <small>Default</small>}</span>
            <Attribution by={prompt.current.setBy} />
          </button>)}
          {!matched.length && <p className="setting-description">No prompts match.</p>}
        </div>
        <div className="prompt-actions">
          <input type="file" accept=".json,application/json" ref={input} hidden onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            if (file) void importPrompts(file);
            e.currentTarget.value = "";
          }} />
          <button type="button" className="btn btn--secondary btn--small" onClick={() => input.current?.click()} disabled={locked}>Import</button>
          <button type="button" className="btn btn--secondary btn--small" onClick={exportPrompts}>Export</button>
        </div>
      </Card>
      <Card title="Prompt editor">
        <Row label="Prompt name" by={current.setBy}>
          <EditField key={selected.id + "-name"} label="Prompt name" readOnly={locked} value={current.title} sequence={sequence}
            commit={(title, expected) => update({ kind: "prompt.save", id: selected.id, title, text: current.text }, expected)} />
        </Row>
        <div className="prompt-text">
          <div className="setting-label"><strong>Instructions</strong><Attribution by={current.setBy} /></div>
          <EditField key={selected.id + "-instructions"} label="Prompt instructions" readOnly={locked} value={current.text} sequence={sequence} multiline
            commit={(text, expected) => update({ kind: "prompt.save", id: selected.id, title: current.title, text }, expected)} />
        </div>
        <Row label="Version history" description="Reverting creates a new version with the exact earlier text." by={historical?.setBy ?? current.setBy}>
          <div className="setting-inline">
            <select aria-label="Prompt version history" value={selectedVersion ?? ""} onChange={(e) => setSelectedVersion(e.target.value === "" ? null : Number(e.target.value))}>
              <option value="">Version {current.version || "0"} (current)</option>
              {selected.history.slice(1).map((version) => <option value={version.version} key={version.version}>
                {version.version === 0 ? "Original app default" : `Version ${version.version} · ${new Date(version.savedAt!).toLocaleDateString()}`}
              </option>)}
            </select>
            {historical && <button className="btn btn--secondary btn--small" type="button" disabled={locked} onClick={() => {
              void update({ kind: "prompt.revert", id: selected.id, version: historical.version }).then(() => setSelectedVersion(null), (e: Error) => setError(e.message));
            }}>Revert</button>}
          </div>
        </Row>
        {historical && <pre className="prompt-version">{historical.text}</pre>}
      </Card>
    </div>
    <Card title="Effective instructions sent to tutor">
      <Row label="Default library prompt" by={defaultPromptSetBy}>
        <select aria-label="Default library prompt" disabled={locked} value={defaultPromptId} onChange={(e) => action({ kind: "prompt.default", id: e.target.value })}>
          {prompts.map((prompt) => <option key={prompt.id} value={prompt.id}>{prompt.current.title}</option>)}
        </select>
      </Row>
      <Row label="Preview focus" description={offline ? "Showing the last preview loaded from the host." : (contextLesson ? `Includes classroom notes from ${contextLesson}.` : "Preview the instructions for the next turn in a lesson or focus.")} scope="Focus">
        <select aria-label="Preview focus" disabled={offline} value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Library default</option>
          {lessons.length > 0 && <optgroup label="Lessons">{lessons.map(({ id, label }) => <option key={id} value={`lesson:${id}`}>{label}</option>)}</optgroup>}
          {focuses.some(({ id }) => id.startsWith("topic:")) && <optgroup label="Focuses">{focuses.filter(({ id }) => id.startsWith("topic:")).map(({ id, label }) =>
            <option key={id} value={id}>{label}</option>
          )}</optgroup>}
        </select>
      </Row>
      {editingFocus && <>
        <Row label="Focus prompt" scope={focusScope} by={setting?.setBy}>
          <select aria-label="Focus prompt" disabled={locked} value={setting?.promptId ?? ""} onChange={(e) => action({
            kind: "focus.set", id: editingFocus, promptId: e.target.value || null, override: setting?.override ?? "",
          })}>
            <option value="">Use library default</option>
            {prompts.map((prompt) => <option key={prompt.id} value={prompt.id}>{prompt.current.title}</option>)}
          </select>
        </Row>
        <Row label="Focus override" scope={focusScope} by={setting?.setBy}>
          <EditField key={editingFocus} label="Focus override" readOnly={locked} value={setting?.override ?? ""} sequence={sequence} multiline
            commit={(override, expected) => update({ kind: "focus.set", id: editingFocus, promptId: setting?.promptId ?? null, override }, expected)} />
        </Row>
      </>}
      {view ? view.parts.map((part) => <div className="instruction-part" key={part.title + part.source}>
        <div className="setting-label"><strong>{part.title}</strong>
          <span className="instruction-source">{part.source}</span>
          <Attribution scope={part.source === "focus override" ? focusScope : part.source === "tutor note" ? "Lesson" : "Library"} by={part.setBy} />
        </div>
        <pre>{part.text}</pre>
      </div>) : <p className="settings-empty">{offline ? "No instructions were cached." : "Loading effective instructions…"}</p>}
    </Card>
  </div>;
}
