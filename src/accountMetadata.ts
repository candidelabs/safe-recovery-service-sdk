/**
 * Account metadata: a flat object of string keys to string values that an app
 * stores with an account when it registers it (`createRegistrationToRecovery`,
 * `updateAccountMetadata`), returned by the account lookup so that a user who
 * lost the owner key can tell their accounts apart. It belongs to the account
 * on one chain, shared by all its registrations there.
 *
 * The service enforces the rules (at most 10 entries, keys of 1 to 32
 * characters of letters, digits, `_`, `.`, `:` or `-` starting with a letter or
 * a digit, values of 1 to 256 characters with a visible character and no
 * control characters, at most 2048 bytes as JSON) and answers a 400 that never
 * quotes the offending key or value. `label` is the documented key for the name
 * the user gave the account; prefix the app's other keys (`myapp.profileId`).
 *
 * Keys starting with `_` are reserved for the service: it refuses them on
 * writes, returns them on reads and keeps them when an app writes. The service
 * writes `_factory` and `_factoryData`, the deployment call of an account that
 * registered before it was deployed.
 *
 * Treat values as untrusted text (render as plain text, truncate), never store
 * a secret in them, and never use them to authorize anything.
 */
export type AccountMetadata = Record<string, string>;

/** The reserved key holding the factory of an undeployed account's deployment call (checksummed). */
export const ACCOUNT_METADATA_FACTORY_KEY = "_factory";
/** The reserved key holding the calldata of an undeployed account's deployment call (lower-case hex). */
export const ACCOUNT_METADATA_FACTORY_DATA_KEY = "_factoryData";

/** Whether a metadata key is reserved for the service (starts with `_`). */
export function isReservedAccountMetadataKey(key: string): boolean {
    return key.startsWith("_");
}

/**
 * The app's own keys of an account's metadata, with the service's reserved
 * keys (`_factory`, `_factoryData`, ...) left out. Use it before writing an
 * object read from the service back with `updateAccountMetadata`: the service
 * refuses reserved keys, and keeps the stored ones anyway.
 */
export function getAppAccountMetadata(metadata: AccountMetadata | undefined | null): AccountMetadata {
    const appMetadata: AccountMetadata = {};
    for (const [key, value] of Object.entries(metadata ?? {})) {
        if (!isReservedAccountMetadataKey(key)) appMetadata[key] = value;
    }
    return appMetadata;
}

/** The deployment call of an account that registered before it was deployed. */
export type AccountInitData = {
    /** The factory to call (checksummed as stored). */
    factory: string;
    /** The calldata of the factory call. For a Safe, it fits a UserOperation's `factoryData`. */
    factoryData: string;
};

/**
 * The init data the service kept for an account that registered before it was
 * deployed (`_factory` / `_factoryData`), from the metadata of the account
 * lookup or of `getRegistrationsWithMetadata`. `undefined` when it was not kept
 * (see `counterfactualAccounts.storeInitData` in `getNetworkConfig`).
 *
 * The data was verified once, at registration. Before using it, read the
 * account's code and ignore the init data once the account is deployed, and
 * match `factory` against the factories you know before calling it.
 */
export function getAccountInitData(metadata: AccountMetadata | undefined | null): AccountInitData | undefined {
    const factory = metadata?.[ACCOUNT_METADATA_FACTORY_KEY];
    const factoryData = metadata?.[ACCOUNT_METADATA_FACTORY_DATA_KEY];
    if (typeof factory !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(factory)) return undefined;
    if (typeof factoryData !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(factoryData)) return undefined;
    return { factory, factoryData };
}
