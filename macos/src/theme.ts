/** Tokens carried from web/src/styles.css (light theme subset). */
export const colors = {
  canvas: '#ffffff',
  sidebar: '#f9f9f9',
  subtle: '#f4f4f5',
  active: '#eaeaea',
  text: '#0d0d0d',
  secondary: '#52525b',
  tertiary: '#71717a',
  hairline: '#e7e7ea',
  border: '#dcdce0',
  primary: '#0d0d0d',
  onPrimary: '#ffffff',
  tutorInk: '#1e4b8f',
  tutorBadgeBg: '#e3edf9',
  tutorBadgeText: '#183d75',
  ok: '#22c55e',
  warnBg: '#fef7ec',
  warnText: '#92400e',
  errorBg: '#fef2f2',
  errorText: '#991b1b',
};

const darkColors: typeof colors = {
  canvas: '#212121', sidebar: '#181818', subtle: '#2b2b2b', active: '#363636',
  text: '#ececec', secondary: '#b4b4bd', tertiary: '#9a9aa4', hairline: '#35353a', border: '#49494f',
  primary: '#ececec', onPrimary: '#181818', tutorInk: '#8eb8ff', tutorBadgeBg: '#243956',
  tutorBadgeText: '#adccff', ok: '#55d582', warnBg: '#3a2b20', warnText: '#fcd34d',
  errorBg: '#40252b', errorText: '#fca5a5',
};

export function palette(dark: boolean, ink: string): typeof colors {
  return { ...(dark ? darkColors : colors), tutorInk: ink };
}
