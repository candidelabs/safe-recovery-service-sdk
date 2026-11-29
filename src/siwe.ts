import { getAddress } from "ethers";
import { ensureError, SafeRecoveryServiceSdkError } from "./errors";

const NONCE_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const NONCE_LENGTH = 17;

/**
 * How long the service accepts a signed SIWE message that sets no
 * `expirationTime`: 5 minutes after its `issuedAt`.
 */
export const SIWE_MESSAGE_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * The longest the service accepts a signed SIWE message, whatever its
 * `expirationTime`: 24 hours after its `issuedAt`. Time for the owners of a
 * multisig Safe to sign it.
 */
export const SIWE_MESSAGE_MAX_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Optional fields of a generated SIWE message. */
export type SiweMessageOptions = {
  /**
   * When the message stops being accepted. Without one, the service accepts
   * the message for 5 minutes after it is generated; with one, until then, but
   * at most 24 hours after it is generated. Set it when the signature takes
   * long to collect, e.g. a Safe whose owners sign over hours.
   */
  expirationTime?: Date | string;
  /** When the message starts being accepted. */
  notBefore?: Date | string;
};

// Control chars (C0 + DEL) break the single-line EIP-4361 grammar. The old
// `new SiweMessage(...)` path round-trip-parsed and threw on these; preserve
// that so invalid input fails fast as SIWE_ERROR rather than producing a
// message the backend parser rejects later.
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

function validateSiweFields(
  statement: string,
  siweDomain: string,
  siweUri: string,
): void {
  if (CONTROL_CHARS.test(statement)) {
    throw new Error("invalid SIWE statement: control characters not allowed");
  }
  if (siweDomain === "" || /\s/.test(siweDomain) || CONTROL_CHARS.test(siweDomain)) {
    throw new Error(`invalid SIWE domain: ${JSON.stringify(siweDomain)}`);
  }
  try {
    new URL(siweUri);
  } catch {
    throw new Error(`invalid SIWE URI: ${JSON.stringify(siweUri)}`);
  }
}

function toTimestamp(field: string, value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`invalid SIWE ${field}: ${JSON.stringify(String(value))}`);
  }
  return date;
}

function generateNonce(): string {
  const out: string[] = [];
  const buf = new Uint8Array(1);
  // Rejection sampling to avoid modulo bias (256 % 62 != 0).
  const limit = 256 - (256 % NONCE_ALPHABET.length);
  while (out.length < NONCE_LENGTH) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      out.push(NONCE_ALPHABET[buf[0] % NONCE_ALPHABET.length]);
    }
  }
  return out.join("");
}

export function generateSIWEMessage(
  accountAddress: string,
  statement: string,
  chainId: bigint,
  siweDomain: string,
  siweUri: string,
  options: SiweMessageOptions = {},
): string {
  try {
    const address = getAddress(accountAddress);
    validateSiweFields(statement, siweDomain, siweUri);
    const issuedAt = new Date();
    const optionalLines: string[] = [];
    if (options.expirationTime !== undefined) {
      const expirationTime = toTimestamp("expirationTime", options.expirationTime);
      if (expirationTime.getTime() <= issuedAt.getTime()) {
        throw new Error("invalid SIWE expirationTime: it must be in the future");
      }
      if (expirationTime.getTime() - issuedAt.getTime() > SIWE_MESSAGE_MAX_LIFETIME_MS) {
        throw new Error(
          "invalid SIWE expirationTime: the service accepts a message for at most 24 hours after it is issued",
        );
      }
      optionalLines.push(`Expiration Time: ${expirationTime.toISOString()}`);
    }
    if (options.notBefore !== undefined) {
      const notBefore = toTimestamp("notBefore", options.notBefore);
      optionalLines.push(`Not Before: ${notBefore.toISOString()}`);
    }
    const nonce = generateNonce();
    return (
      `${siweDomain} wants you to sign in with your Ethereum account:\n` +
      `${address}\n` +
      `\n` +
      `${statement}\n` +
      `\n` +
      `URI: ${siweUri}\n` +
      `Version: 1\n` +
      `Chain ID: ${Number(chainId)}\n` +
      `Nonce: ${nonce}\n` +
      `Issued At: ${issuedAt.toISOString()}` +
      optionalLines.map((line) => `\n${line}`).join("")
    );
  } catch (err) {
    const error = ensureError(err);
    throw new SafeRecoveryServiceSdkError("SIWE_ERROR", error.message, {
      cause: error,
      context: {
        accountAddress,
        statement,
      },
    });
  }
}
