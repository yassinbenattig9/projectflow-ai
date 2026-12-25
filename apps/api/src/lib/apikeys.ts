import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

/** Secrets of the developer platform: API keys are compared by hash, webhook addresses and signing secrets are sealed at rest. */

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** The shape create_api_key() gives a key: anything else is refused without a database call. */
export const KEY = /^pfk_[A-Za-z0-9_-]{43}$/;

/** WEBHOOK_SECRET_KEY: 32+ random characters, the same on every API instance. Losing it means every webhook must be entered again. */
function sealKey() {
  const k = process.env.WEBHOOK_SECRET_KEY ?? "";
  if (k.length < 32) throw new Error("WEBHOOK_SECRET_KEY is missing or shorter than 32 characters");
  return Buffer.from(hkdfSync("sha256", k, "", "projectflow-webhooks", 32));
}
export const canSeal = () => (process.env.WEBHOOK_SECRET_KEY ?? "").length >= 32;

/** AES-256-GCM: "v1." + base64(iv, tag, ciphertext). */
export function seal(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(), iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), data]).toString("base64")}`;
}
export function unseal(sealed: string) {
  const b = Buffer.from(sealed.replace(/^v1\./, ""), "base64");
  const d = createDecipheriv("aes-256-gcm", sealKey(), b.subarray(0, 12), { authTagLength: 16 });
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

export const newWebhookSecret = () => `whsec_${randomBytes(32).toString("base64")}`;

/** Signature headers of the Standard Webhooks spec (standardwebhooks.com), so receivers can use its ready-made libraries. */
export function signWebhook(secret: string, id: string, timestamp: number, body: string) {
  const mac = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${timestamp}.${body}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": String(timestamp), "webhook-signature": `v1,${mac}` };
}
