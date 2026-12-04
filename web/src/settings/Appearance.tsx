import { useState } from "react";
import { ANNOTATION_INKS, DEFAULT_APPEARANCE } from "@learnt/protocol";
import { Card, Row } from "./fields.tsx";
import { Switch } from "./Models.tsx";
import { DEFAULT_SHORTCUTS, shortcutFromKey, shortcutLabel, type Appearance as Preferences, type Shortcut } from "./appearance.ts";

const ACTIONS: Record<Shortcut, [string, string]> = {
  settings: ["Open Settings", "Global"],
  search: ["Search library equations", "Home and Classroom"],
  equation: ["Open equation editor", "Classroom"],
  ask: ["Ask about selection", "Canvas"],
};

export function Appearance({ value, change }: { value: Preferences; change: (patch: Partial<Preferences>) => void }) {
  const [rebinding, setRebinding] = useState<Shortcut | null>(null);
  const [error, setError] = useState("");
  const by = (key: keyof typeof DEFAULT_APPEARANCE) => value[key] === DEFAULT_APPEARANCE[key] ? "default" : "learner";
  const reduce = (checked: boolean) => change({ reducedMotion: checked });
  return <>
    <Card title="Display & readability" actions={<button className="btn btn--secondary btn--small" type="button"
      onClick={() => change(DEFAULT_APPEARANCE)}>Reset appearance</button>}>
      <Row label="Theme" description="Choose light, dark, or follow this device." scope="Per device" by={by("theme")}>
        <Choices label="Theme" choices={["Light", "Dark", "System"]} selected={["light", "dark", "system"].indexOf(value.theme)}
          choose={(i) => change({ theme: (["light", "dark", "system"] as const)[i]! })} />
      </Row>
      <Row label="Text size" description="Scales chat text and typeset math." scope="Per device" by={by("textSize")}>
        <Choices label="Text size" choices={["Small", "Default", "Large"]} selected={["small", "default", "large"].indexOf(value.textSize)}
          choose={(i) => change({ textSize: (["small", "default", "large"] as const)[i]! })} />
      </Row>
      <Row label="Reduced motion" description="Removes animations and scrolling transitions." scope="Per device" by={by("reducedMotion")}>
        <Switch label="Reduced motion" checked={value.reducedMotion} onChange={reduce} />
      </Row>
    </Card>
    <Card title="Tutor annotation color">
      <Row label="Annotation ink" description="Tutor marks also have a dashed line and a Tutor label." scope="Per device" by={by("annotation")}>
        <div className="annotation-swatches" aria-label="Annotation ink" role="group">
          {(Object.keys(ANNOTATION_INKS) as (keyof typeof ANNOTATION_INKS)[]).map((ink) =>
            <button type="button" key={ink} aria-pressed={value.annotation === ink} onClick={() => change({ annotation: ink })}>
              <span className="ink-dot" style={{ background: ANNOTATION_INKS[ink].light }} />{ANNOTATION_INKS[ink].label}
            </button>)}
        </div>
      </Row>
      <div className="annotation-preview">
        <span>Live preview</span>
        <div className="annotation-diagram" role="img" aria-label="Two intersecting distance rings with a tutor annotation">
          <div className="preview-ring preview-ring--left" /><div className="preview-ring preview-ring--right" />
          <div className="preview-note"><strong>Tutor</strong><span>Both rings cross at this point.</span></div>
        </div>
      </div>
    </Card>
    <Card title="Classroom layout & math input">
      <Row label="Default chat and canvas split" description="Applies to lessons without a saved split." scope="Per device" by={by("split")}>
        <div className="setting-inline">
          <input aria-label="Default chat and canvas split" type="range" min={25} max={65} step={1} value={value.split}
            onChange={(e) => change({ split: Number(e.target.value) })} />
          <output>{value.split}% / {100 - value.split}%</output>
        </div>
      </Row>
      <Row label="On-screen math keyboard" description="Show math symbols and navigation in the equation editor." scope="Per device" by={by("mathKeyboard")}>
        <Switch label="On-screen math keyboard" checked={value.mathKeyboard} onChange={(mathKeyboard) => change({ mathKeyboard })} />
      </Row>
    </Card>
    <Card title="Keyboard shortcuts" actions={<button type="button" className="btn btn--secondary btn--small"
      onClick={() => { change({ shortcuts: DEFAULT_SHORTCUTS }); setRebinding(null); setError(""); }}>Reset all to defaults</button>}>
      {(Object.keys(ACTIONS) as Shortcut[]).map((action) => <Row key={action} label={ACTIONS[action][0]} description={ACTIONS[action][1]}
        scope="Per device" by={value.shortcuts[action] === DEFAULT_SHORTCUTS[action] ? "default" : "learner"}>
        <div className="setting-inline">
          <kbd>{shortcutLabel(value.shortcuts[action])}</kbd>
          <button type="button" className="btn btn--secondary btn--small" aria-label={`Rebind ${ACTIONS[action][0]}`}
            onClick={() => { setRebinding(action); setError(""); }}
            onBlur={() => { if (rebinding === action) { setRebinding(null); setError(""); } }}
            onKeyDown={(e) => {
              if (rebinding !== action) return;
              e.preventDefault();
              e.stopPropagation();
              if (e.key === "Escape") { setRebinding(null); setError(""); return; }
              const input = shortcutFromKey(e);
              if (!input) { setError("Press Command or Control with a letter or punctuation key."); return; }
              if (Object.entries(value.shortcuts).some(([id, key]) => id !== action && key === input)) {
                setError("That shortcut already has an action.");
                return;
              }
              change({ shortcuts: { ...value.shortcuts, [action]: input } });
              setRebinding(null);
              setError("");
            }}>{rebinding === action ? "Press shortcut…" : "Rebind"}</button>
        </div>
        {rebinding === action && error && <small className="setting-error" role="alert">{error}</small>}
      </Row>)}
    </Card>
  </>;
}

function Choices({ label, choices, selected, choose }: { label: string; choices: string[]; selected: number; choose: (index: number) => void }) {
  return <div className="setting-choices" role="group" aria-label={label}>
    {choices.map((choice, index) => <button type="button" key={choice} aria-pressed={selected === index} onClick={() => choose(index)}>{choice}</button>)}
  </div>;
}
