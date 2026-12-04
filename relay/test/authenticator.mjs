import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { encodeCBOR } from "@levischuck/tiny-cbor";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest();
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");

// A software authenticator for the client smoke test. It creates real WebAuthn
// registration and assertion messages and keeps the private key in this process.
export function authenticator(origin) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const id = randomBytes(32);
  const rpHash = sha256(new URL(origin).hostname);
  let userHandle;
  let counter = 0;

  function clientData(type, challenge) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  return {
    register(options) {
      userHandle = options.user.id;
      const data = clientData("webauthn.create", options.challenge);
      const key = encodeCBOR(new Map([
        [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x, "base64url")], [-3, Buffer.from(y, "base64url")],
      ]));
      const authData = Buffer.concat([
        rpHash, Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), Buffer.from([0, id.length]), id, key,
      ]);
      return {
        id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {},
        response: {
          clientDataJSON: b64(data),
          attestationObject: b64(encodeCBOR(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))),
        },
      };
    },
    assert(options) {
      const data = clientData("webauthn.get", options.challenge);
      const count = Buffer.alloc(4);
      count.writeUInt32BE(++counter);
      const authData = Buffer.concat([rpHash, Buffer.from([0x05]), count]);
      return {
        id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {},
        response: {
          clientDataJSON: b64(data), authenticatorData: b64(authData), userHandle,
          signature: b64(sign("sha256", Buffer.concat([authData, sha256(data)]), privateKey)),
        },
      };
    },
  };
}
