import { AbiCoder, concat, dataSlice, getAddress, hexlify, isAddress, isHexString } from "ethers";
import { SafeRecoveryServiceSdkError } from "./errors";

/** The 32-byte suffix that marks an ERC-6492 signature. */
export const ERC6492_MAGIC_SUFFIX =
    "0x6492649264926492649264926492649264926492649264926492649264926492";

const WRAPPER_TYPES = ["address", "bytes", "bytes"];

/**
 * A BAD_DATA error with a fixed message. The errors of ethers quote their input
 * (the signature, the account's init data), so none is kept as the cause: the
 * context keeps only its code (e.g. `BUFFER_OVERRUN`).
 */
function badData(message: string, err?: unknown): SafeRecoveryServiceSdkError {
    const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
    return new SafeRecoveryServiceSdkError("BAD_DATA", message, {
        ...(typeof code === "string" ? { context: { ethersCode: code } } : {}),
    });
}

/** The deployment call of an account that is not deployed yet, and the signature it wraps. */
export type Erc6492Signature = {
    /** The factory that deploys the account (for a Safe, its SafeProxyFactory). */
    factory: string;
    /** The calldata of the factory call (for a Safe, `createProxyWithNonce`). */
    factoryCalldata: string;
    /** The signature the deployed account would give. */
    signature: string;
};

/** Whether a signature ends with the ERC-6492 magic suffix. */
export function isErc6492Signature(signature: string): boolean {
    return typeof signature === "string" &&
        signature.toLowerCase().endsWith(ERC6492_MAGIC_SUFFIX.slice(2));
}

/**
 * Wraps a signature with ERC-6492, so that the service can verify it for an
 * account that is not deployed yet: `abi.encode(factory, factoryCalldata,
 * signature)` followed by the magic suffix. The service deploys the account in
 * simulation (nothing is broadcast) and checks the signature against it.
 *
 * Accepted by the auth endpoints (register, registrations, delete, metadata),
 * where `signature` is the Safe signature over the SIWE message, and by the
 * alerts endpoints (subscribe, subscriptions, unsubscribe), where `signature`
 * is the owner's SIWE signature and the deployment data describes the
 * **account**. Not accepted by the recovery endpoints.
 *
 * For a Safe made with abstractionkit:
 * ```ts
 * const [factory, factoryCalldata] = SafeAccountV0_3_0.createFactoryAddressAndData(owners, { threshold });
 * const wrapped = wrapSignatureErc6492(factory, factoryCalldata, signature);
 * ```
 * Once the account has code, the service ignores the deployment data, so a
 * wallet may keep sending wrapped signatures after deployment.
 */
export function wrapSignatureErc6492(
    factory: string,
    factoryCalldata: string,
    signature: string,
): string {
    if (typeof factory !== "string" || !isAddress(factory)) {
        throw badData("invalid ERC-6492 input: factory must be an address");
    }
    if (!isHexString(factoryCalldata, true) || !isHexString(signature, true)) {
        throw badData("invalid ERC-6492 input: factoryCalldata and signature must be 0x-prefixed hex strings of whole bytes");
    }
    if (isErc6492Signature(signature)) {
        throw badData("invalid ERC-6492 input: the signature is already wrapped with ERC-6492");
    }
    try {
        const encoded = AbiCoder.defaultAbiCoder().encode(
            WRAPPER_TYPES,
            [getAddress(factory), factoryCalldata, signature],
        );
        return hexlify(concat([encoded, ERC6492_MAGIC_SUFFIX]));
    } catch (err) {
        throw badData("invalid ERC-6492 input", err);
    }
}

/**
 * Decodes an ERC-6492 signature into its deployment call and inner signature.
 * @returns `undefined` for a signature without the magic suffix.
 * @throws {SafeRecoveryServiceSdkError} BAD_DATA when the suffix is there but the wrapper does not decode.
 */
export function unwrapSignatureErc6492(signature: string): Erc6492Signature | undefined {
    if (!isErc6492Signature(signature)) return undefined;
    if (!isHexString(signature, true)) {
        throw badData("malformed ERC-6492 signature: not a 0x-prefixed hex string of whole bytes");
    }
    try {
        const body = dataSlice(signature, 0, (signature.length - 2) / 2 - 32);
        const [factory, factoryCalldata, inner] = AbiCoder.defaultAbiCoder().decode(WRAPPER_TYPES, body);
        return { factory: getAddress(factory), factoryCalldata, signature: inner };
    } catch (err) {
        throw badData("malformed ERC-6492 signature", err);
    }
}
