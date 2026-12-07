// Host components for the Mac client's headless React tests. Native layout, scroll
// and focus events are supplied by each test in the order AppKit can deliver them.
export const View = 'NativeView';
export const ScrollView = 'NativeScrollView';
export const Text = 'NativeText';
export const TextInput = 'NativeTextInput';
export const Pressable = 'NativePressable';
export const Switch = 'NativeSwitch';
export const Image = 'NativeImage';
export const requireNativeComponent = (name: string) => name;
let savedLessons: string | null = null;
export const NativeModules = {
  LearntLaunch: {
    takeToken: async () => "test-launch-token",
    readRecentLessons: async () => savedLessons,
    writeRecentLessons: async (json: string, expected: string | null) => {
      if (savedLessons !== expected) return false;
      savedLessons = json;
      return true;
    },
  },
};
export const StyleSheet = {
  create: <T>(styles: T) => styles,
  flatten: <T>(style: T) => style,
  absoluteFill: {},
};
export const Linking = { openURL: () => Promise.resolve() };
const stateListeners = new Set<(state: string) => void>();
export const AppState = {
  addEventListener: (_event: string, listener: (state: string) => void) => {
    stateListeners.add(listener);
    return { remove: () => stateListeners.delete(listener) };
  },
};
export function moveAppToBackground() {
  stateListeners.forEach((listener) => listener('background'));
}
export const Platform = { OS: 'macos', select: (options: { macos?: unknown; default?: unknown }) => options.macos ?? options.default };
export const Clipboard = { setString() {} };

export const Appearance = { setColorScheme() {} };
const nativeListeners = new Map<string, Set<(body: unknown) => void>>();
export class NativeEventEmitter {
  addListener(event: string, listener: (body: unknown) => void) {
    const listeners = nativeListeners.get(event) ?? new Set();
    nativeListeners.set(event, listeners);
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  }
}
export function nativeEvent(event: string, body: unknown) {
  nativeListeners.get(event)?.forEach((listener) => listener(body));
}
