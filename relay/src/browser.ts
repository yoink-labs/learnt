import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { base64url } from "./http";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = element("status");
const signIn = element("signin");
const registry = element("registry");
const list = element("devices");
const name = element<HTMLInputElement>("device-name");
const enrollment = element<HTMLInputElement>("enrollment-code");

type Device = { id: string; name: string; role: string; revoked_at: number | null };

async function api<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method,
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Relay request failed");
  return result as T;
}

async function render() {
  const { signedIn } = await api<{ signedIn: boolean }>("session");
  signIn.hidden = signedIn;
  registry.hidden = !signedIn;
  if (!signedIn) {
    list.replaceChildren();
    name.value = "";
    enrollment.value = "";
    enrollment.hidden = true;
    return;
  }
  const { devices } = await api<{ devices: Device[] }>("devices");
  list.replaceChildren(...devices.map((device) => {
    const row = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = device.name;
    const type = document.createElement("small");
    type.textContent = device.role === "host" ? "Mac host" : "Client";
    text.append(" · ", type);
    const action = document.createElement(device.revoked_at === null ? "button" : "small");
    action.textContent = device.revoked_at === null ? "Revoke" : "Revoked";
    if (action instanceof HTMLButtonElement) {
      action.type = "button";
      action.className = "secondary";
      action.setAttribute("aria-label", `Revoke ${device.name}`);
      action.onclick = () => run(async () => {
        await api(`devices/${device.id}`, "DELETE");
        await render();
        return "Device revoked.";
      });
    }
    row.append(text, action);
    return row;
  }));
  if (devices.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "There are no registered devices yet.";
    list.append(empty);
  }
}

let working = false;
async function run(action: () => Promise<string>) {
  if (working) return;
  working = true;
  status.textContent = "Working…";
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try {
    status.textContent = await action();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Relay request failed.";
  } finally {
    working = false;
    for (const button of document.querySelectorAll("button")) button.disabled = false;
  }
}

function usePasskey(kind: "login" | "register") {
  return run(async () => {
    const endpoint = `passkeys/${kind}`;
    const credential = kind === "register"
      ? await startRegistration({ optionsJSON: await api<PublicKeyCredentialCreationOptionsJSON>(`${endpoint}/options`, "POST") })
      : await startAuthentication({ optionsJSON: await api<PublicKeyCredentialRequestOptionsJSON>(`${endpoint}/options`, "POST") });
    await api(`${endpoint}/verify`, "POST", { credential });
    await render();
    return "Signed in.";
  });
}

function retainDeviceKey(publicKey: string, privateKey: CryptoKey) {
  return new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("learnt-relay", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("deviceKeys");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction("deviceKeys", "readwrite");
      transaction.objectStore("deviceKeys").put(privateKey, publicKey);
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}

element("device-form").onsubmit = (event) => {
  event.preventDefault();
  void run(async () => {
    const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const publicKey = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", key.publicKey)));
    await retainDeviceKey(publicKey, key.privateKey);
    await api("devices", "POST", { name: name.value, publicKey, role: "client" });
    name.value = "";
    await render();
    return "Device registered.";
  });
};
element("login").onclick = () => usePasskey("login");
element("register").onclick = () => usePasskey("register");
element("logout").onclick = () => run(async () => {
  await api("logout", "POST");
  await render();
  return "Signed out.";
});
element("delete-account").onclick = () => run(async () => {
  await api("account", "DELETE");
  await render();
  return "Relay account deleted.";
});
for (const role of ["host", "client"] as const) {
  element(`enroll-${role}`).onclick = () => void run(async () => {
    const { code } = await api<{ code: string }>("enrollments", "POST", { role });
    enrollment.hidden = false;
    enrollment.value = code;
    enrollment.focus();
    enrollment.select();
    return "Copy this code to the device you're setting up.";
  });
}
void run(async () => { await render(); return ""; });
