export const SECTIONS = {
  profile: { label: "Profile", title: "Profile", description: "Manage your name, study availability and local library session.",
    terms: "display name timezone about you description account sign in sign out active sessions study days minutes" },
  models: { label: "Models", title: "Models & routing", description: "Choose the tutor, reasoning effort and fallback order for the next turn.",
    terms: "provider sign in default tutor auto routing enabled models consultant consultation background connections reasoning effort fallback triggers recent routes" },
  prompts: { label: "Prompts", title: "Prompts", description: "Edit reusable prompts and see the instructions the tutor receives.",
    terms: "prompt library editor effective instructions version history revert import export focus override tutor note" },
  appearance: { label: "Appearance", title: "Appearance & accessibility", description: "Choose how learnt looks and works on this device.",
    terms: "theme dark light system text size reduced motion annotation color ink split canvas math keyboard shortcuts rebind reset" },
} as const;
export type Section = keyof typeof SECTIONS;
export function findSections(query: string): Section[] {
  const words = query.trim().toLowerCase().split(/\s+/);
  return (Object.keys(SECTIONS) as Section[]).filter((key) => {
    const { label, title, description, terms } = SECTIONS[key];
    const searchable = `${label} ${title} ${description} ${terms}`.toLowerCase();
    return words.every((word) => searchable.includes(word));
  });
}
