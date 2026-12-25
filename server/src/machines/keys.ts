import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  verify,
} from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

/** This side's Ed25519 key. The public half, as text, is how the other side knows it. */
export type Identity = { privateKey: KeyObject; publicKey: string };

/** A new key, as PEM text. */
export const newKey = () =>
  generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();

export function identityOf(pem: string): Identity {
  const privateKey = createPrivateKey(pem);
  return {
    privateKey,
    publicKey: createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64url"),
  };
}

/** The key in `file`, made there first (readable by its owner only) if there is none. */
export function loadIdentity(file: string): Identity {
  try {
    writeFileSync(file, newKey(), { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return identityOf(readFileSync(file, "utf8"));
}

/** What a pairing code carries of the server's key, for the client to know the server by before it has the key. */
export const fingerprint = (publicKey: string) => createHash("sha256").update(publicKey).digest("base64url");

export const signText = ({ privateKey }: Identity, text: string) =>
  sign(null, Buffer.from(text), privateKey).toString("base64url");

/** Whether `signature` is the key's over `text`; false for anything that isn't a key or a signature. */
export function verifyText(publicKey: string, text: string, signature: string): boolean {
  try {
    const der = Buffer.from(publicKey, "base64url");
    // Keys are compared as text, so each has only this one spelling.
    if (der.toString("base64url") !== publicKey) return false;
    const key = createPublicKey({ key: der, type: "spki", format: "der" });
    return (
      key.asymmetricKeyType === "ed25519" && verify(null, Buffer.from(text), key, Buffer.from(signature, "base64url"))
    );
  } catch {
    return false;
  }
}
