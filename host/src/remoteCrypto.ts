import { createCipheriv, createDecipheriv, createECDH, createPrivateKey, randomBytes, sign } from "node:crypto";
import type { PacketCrypto } from "@learnt/protocol";

export const packetCrypto: PacketCrypto = {
  async nonce() {
    return randomBytes(32).toString("base64url");
  },
  async seal(key, context, plain) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), nonce);
    cipher.setAAD(Buffer.from(context));
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, data, cipher.getAuthTag()]).toString("base64");
  },
  async open(key, context, encrypted) {
    const packet = Buffer.from(encrypted, "base64");
    if (packet.length < 28) throw new Error("Invalid encrypted frame");
    const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64url"), packet.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(packet.subarray(-16));
    return Buffer.concat([cipher.update(packet.subarray(12, -16)), cipher.final()]).toString("utf8");
  },
};

export async function relaySign(privateKey: string, message: string) {
  const key = createECDH("prime256v1");
  key.setPrivateKey(Buffer.from(privateKey, "base64url"));
  const publicKey = key.getPublicKey();
  return sign("sha256", Buffer.from(message), {
    key: createPrivateKey({ format: "jwk", key: {
      kty: "EC", crv: "P-256", d: privateKey,
      x: publicKey.subarray(1, 33).toString("base64url"), y: publicKey.subarray(33).toString("base64url"),
    } }),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
}

export function relayKey() {
  const key = createECDH("prime256v1");
  const publicKey = key.generateKeys().toString("base64url");
  const privateKey = Buffer.from(key.getPrivateKey().toString("hex").padStart(64, "0"), "hex").toString("base64url");
  return { publicKey, privateKey };
}
