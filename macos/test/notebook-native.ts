// Host components for the Mac client's headless React tests. Native layout, scroll
// and focus events are supplied by each test in the order AppKit can deliver them.
export const View = 'NativeView';
export const Modal = 'NativeModal';
export const ScrollView = 'NativeScrollView';
export const Text = 'NativeText';
export const TextInput = 'NativeTextInput';
export const Pressable = 'NativePressable';
export const Switch = 'NativeSwitch';
export const Image = 'NativeImage';
export const ActivityIndicator = 'NativeActivityIndicator';
export const AccessibilityInfo = { announceForAccessibility() {} };
export const useColorScheme = () => 'light';
export const requireNativeComponent = (name: string) => name;
type TestRuntime = typeof globalThis & {
  learntSaveLessonPack?(windowId: string, filename: string, json: string): Promise<boolean>;
  learntIsWindowFocused?(windowId: string): Promise<boolean>;
  learntTestLaunch?: {
  token: string | null;
  session?: string;
  chooseLessonPack?(windowId: string, maxBytes: number): Promise<string | null>;
  readHomeQuestions(): Promise<string | null>;
  writeHomeQuestions(json: string, expected: string | null): Promise<boolean>;
} };
let savedLessons: string | null = null;
export const NativeModules = {
  LearntLaunch: {
    saveLessonPack: async (windowId: string, filename: string, json: string) =>
      (globalThis as TestRuntime).learntSaveLessonPack?.(windowId, filename, json) ?? false,
    takeToken: async () => {
      const launch = (globalThis as TestRuntime).learntTestLaunch;
      if (!launch) return 'test-launch-token';
      const token = launch.token;
      launch.token = null;
      return token;
    },
    setBrowserSession: async (token: string) => {
      const launch = (globalThis as TestRuntime).learntTestLaunch;
      if (launch) launch.session = token;
    },
    setShortcuts() {},
    isWindowFocused: async (windowId: string) =>
      (globalThis as TestRuntime).learntIsWindowFocused?.(windowId) ?? false,
    chooseLessonPack: async (windowId: string, maxBytes: number) =>
      (globalThis as TestRuntime).learntTestLaunch?.chooseLessonPack?.(windowId, maxBytes) ?? null,
    readAppearance: async () => null,
    readPractice: async () => null,
    readPracticeCacheLimit: async () => 500,
    readHomeQuestions: async () => (globalThis as TestRuntime).learntTestLaunch?.readHomeQuestions() ?? null,
    writeHomeQuestions: async (json: string, expected: string | null) =>
      (globalThis as TestRuntime).learntTestLaunch?.writeHomeQuestions(json, expected) ?? false,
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
