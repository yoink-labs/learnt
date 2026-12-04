/** The iOS native store (LearntSecureStore): Keychain for the device credential, user defaults for the rest. */
import { NativeModules } from 'react-native';

interface SecureStore {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  removeSecret(key: string): Promise<void>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  deviceName(): Promise<string>;
}

export const store: SecureStore = NativeModules.LearntSecureStore;

export async function getJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await store.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export async function setJson(key: string, value: unknown): Promise<void> {
  try {
    await store.setItem(key, JSON.stringify(value));
  } catch {
    // Not fatal: the host copy still exists.
  }
}
