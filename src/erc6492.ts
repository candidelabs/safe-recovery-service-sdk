import { AbiCoder, concat, dataSlice, getAddress, hexlify, isHexString } from "ethers";
import { ensureError, SafeRecoveryServiceSdkError } from "./errors";

/** The 32-byte suffix that marks an ERC-6492 signature. */
export const ERC6492_MAGIC_SUFFIX =
    "0x6492649264926492649264926492649264926492649264926492649264926492";

const WRAPPER_TYPES = ["address", "bytes", "bytes"];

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
    try {
        if (!isHexString(factoryCalldata) || !isHexString(signature)) {
            throw new Error("factoryCalldata and signature must be 0x-prefixed hex strings");
        }
        if (isErc6492Signature(signature)) {
            throw new Error("the signature is already wrapped with ERC-6492");
        }
        const encoded = AbiCoder.defaultAbiCoder().encode(
            WRAPPER_TYPES,
            [getAddress(factory), factoryCalldata, signature],
        );
        return hexlify(concat([encoded, ERC6492_MAGIC_SUFFIX]));
    } catch (err) {
        const error = ensureError(err);
        throw new SafeRecoveryServiceSdkError("BAD_DATA", `invalid ERC-6492 input: ${error.message}`, {
            cause: error,
        });
    }
}

/**
 * Decodes an ERC-6492 signature into its deployment call and inner signature.
 * @returns `undefined` for a signature without the magic suffix.
 * @throws {SafeRecoveryServiceSdkError} BAD_DATA when the suffix is there but the wrapper does not decode.
 */
export function unwrapSignatureErc6492(signature: string): Erc6492Signature | undefined {
    if (!isErc6492Signature(signature)) return undefined;
    try {
        const body = dataSlice(signature, 0, (signature.length - 2) / 2 - 32);
        const [factory, factoryCalldata, inner] = AbiCoder.defaultAbiCoder().decode(WRAPPER_TYPES, body);
        return { factory: getAddress(factory), factoryCalldata, signature: inner };
    } catch (err) {
        const error = ensureError(err);
        throw new SafeRecoveryServiceSdkError("BAD_DATA", "malformed ERC-6492 signature", {
            cause: error,
        });
    }
}
