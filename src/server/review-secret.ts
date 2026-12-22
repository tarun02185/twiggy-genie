import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function key() {
  const raw = process.env.PREVIEW_KEY ?? "";
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length !== 32 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new Error("Configure a 32-byte PREVIEW_KEY.");
  return decoded;
}

export function sealConfirmation(value: string, ownerId: string, reviewId: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  cipher.setAAD(Buffer.from(`${ownerId}:${reviewId}`));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

export function openConfirmation(value: Buffer, ownerId: string, reviewId: string) {
  const decipher = createDecipheriv("aes-256-gcm", key(), value.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${ownerId}:${reviewId}`));
  decipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString("utf8");
}
