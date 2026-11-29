import {
    ensureError,
    HttpErrorCodeDict,
    SafeRecoveryServiceErrorDetails,
    SafeRecoveryServiceSdkError,
} from "./errors";

/**
 * SocialRecoveryModule v0.1.0 deployments (the same as abstractionkit's
 * `SocialRecoveryModuleGracePeriodSelector`). Each variant has the same address
 * on every network.
 */
export enum SocialRecoveryModuleGracePeriodSelector {
	After3Minutes = "0x949d01d424bE050D09C16025dd007CB59b3A8c66",
	After3Days = "0x38275826E1933303E508433dD5f289315Da2541c",
	After7Days = "0x088f6cfD8BB1dDb1BB069CCb3fc1A98927D233f2",
	After14Days = "0x9BacD92F4687Db306D7ded5d4513a51EA05df25b",
}

/**
 * SocialRecoveryModule v0.2.0 deployments. Each variant has the same address on
 * every network.
 */
export enum SocialRecoveryModuleV0_2_0GracePeriodSelector {
	After3Minutes = "0x4dF6081A82E07A7cD99aEf91C72d12a5138e468B",
	After3Days = "0x00480F5ecC008995469fA7e12c70Ef3DC9FEe7fD",
	After7Days = "0xEaC444E2F28469E641215F129874Aff8294cAfE0",
	After14Days = "0x4d92D03a47468d9FC62495d85E3F205b4616FC5c",
}

export type RecoveryModuleVersion = "0.1.0" | "0.2.0";

/** A recovery module, as `getNetworkConfig` lists it in `modules`. */
export type RecoveryModuleInfo = {
    address: string;
    version: RecoveryModuleVersion;
    /** The grace period, in seconds. */
    recoveryPeriod: number;
};

const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;

/** Every recovery module deployment the service supports. The 3-minute variants are for testnets only. */
export const SUPPORTED_RECOVERY_MODULES: readonly RecoveryModuleInfo[] = [
    { address: SocialRecoveryModuleGracePeriodSelector.After3Minutes, version: "0.1.0", recoveryPeriod: 3 * MINUTE },
    { address: SocialRecoveryModuleGracePeriodSelector.After3Days, version: "0.1.0", recoveryPeriod: 3 * DAY },
    { address: SocialRecoveryModuleGracePeriodSelector.After7Days, version: "0.1.0", recoveryPeriod: 7 * DAY },
    { address: SocialRecoveryModuleGracePeriodSelector.After14Days, version: "0.1.0", recoveryPeriod: 14 * DAY },
    { address: SocialRecoveryModuleV0_2_0GracePeriodSelector.After3Minutes, version: "0.2.0", recoveryPeriod: 3 * MINUTE },
    { address: SocialRecoveryModuleV0_2_0GracePeriodSelector.After3Days, version: "0.2.0", recoveryPeriod: 3 * DAY },
    { address: SocialRecoveryModuleV0_2_0GracePeriodSelector.After7Days, version: "0.2.0", recoveryPeriod: 7 * DAY },
    { address: SocialRecoveryModuleV0_2_0GracePeriodSelector.After14Days, version: "0.2.0", recoveryPeriod: 14 * DAY },
];

/** The version and grace period of a supported recovery module, or `undefined` for any other address. */
export function getRecoveryModuleInfo(moduleAddress: string): RecoveryModuleInfo | undefined {
    const address = moduleAddress.toLowerCase();
    return SUPPORTED_RECOVERY_MODULES.find((module) => module.address.toLowerCase() === address);
}

/**
 * The secret a service configured with `options.authentication` requires: an
 * API key, sent as the first path segment (`/<apiKey>/v1/...`), or a bearer
 * token, sent as `Authorization: Bearer <token>`. Set one, never both.
 */
export type ServiceAuthentication =
    | { apiKey: string; bearerToken?: undefined }
    | { bearerToken: string; apiKey?: undefined };

/** Options shared by every class that calls the service. */
export type ServiceOptions = {
    /** The secret of a service that sets `options.authentication`. Omit for an open service. */
    authentication?: ServiceAuthentication;
};

export type JsonRpcResult = Record<string, unknown> | unknown[];

export type JsonRpcParam = string | bigint | boolean | object | JsonRpcParam[];

/**
 * Body fields replaced by `[redacted]` in error contexts, which `stringify()`
 * prints and apps log: the verified-target token (a bearer secret), the
 * one-time code and the signature (a short-lived credential, and for ERC-6492
 * the account's init data). The service never logs them either.
 */
const SENSITIVE_BODY_FIELDS = ["verifiedTargetToken", "challenge", "signature"];
const REDACTED = "[redacted]";

/** How a request is described in the context of an error, with its secrets left out. */
type RequestDescription = {
    /** The URL to show, with an API key replaced by `:apiKey`. */
    displayUrl?: string;
};

function redactedRequestOptions(requestOptions: RequestInit): string {
    const headers: Record<string, string> = { ...(requestOptions.headers as Record<string, string> | undefined) };
    for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === "authorization") headers[name] = REDACTED;
    }
    let body = requestOptions.body;
    if (typeof body === "string") {
        try {
            const parsed = JSON.parse(body);
            if (typeof parsed === "object" && parsed !== null) {
                for (const field of SENSITIVE_BODY_FIELDS) {
                    if (field in parsed) parsed[field] = REDACTED;
                }
                body = JSON.stringify(parsed);
            }
        } catch {
            /* not JSON: kept as is */
        }
    }
    return JSON.stringify({ ...requestOptions, headers, ...(body !== undefined ? { body } : {}) });
}

function toDetails(value: unknown): SafeRecoveryServiceErrorDetails | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    return value as SafeRecoveryServiceErrorDetails;
}

export async function sendHttpRequest(
	rpcUrl: string,
    body: JsonRpcParam,
    method: "post" | "get" = "post",
    headers: Record<string, string> = { "Content-Type": "application/json" },
    description: RequestDescription = {},
): Promise<JsonRpcResult> {
    let response;
    let requestOptions: RequestInit;
    let params;
    const displayUrl = description.displayUrl ?? rpcUrl;
    const rawBody = JSON.stringify(
        body,
        (_key, value) =>
            // change all bigint values to "0x" prefixed hex strings
            // eslint-disable-next-line @typescript-eslint/no-unsafe-return
            typeof value === "bigint" ? "0x" + value.toString(16) : value,
    );
    if(method == "post"){
        params = rpcUrl;
        requestOptions = {
            method: "POST",
            headers,
            body: rawBody,
            redirect: "follow",
        };
    }else{
        // optional parameters left out are not sent (URLSearchParams would send "undefined")
        const query: Record<string, string> = {};
        for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
            if (value === undefined || value === null) continue;
            query[key] = typeof value === "bigint" ? "0x" + value.toString(16) : String(value);
        }
        const getParams = new URLSearchParams(query);
        params = `${rpcUrl}?${getParams.toString()}`
        requestOptions = {
            method: "GET",
            headers,
            redirect: "follow",
        };
    }

    const errorContext = () => ({
        url: displayUrl,
        requestOptions: redactedRequestOptions(requestOptions),
    });

    let fetchResult: Response;
    try{
        fetchResult = await fetch(params, requestOptions);
    }catch(err){
        const error = ensureError(err);
        throw new SafeRecoveryServiceSdkError(
            "UNKNOWN_ERROR",
            error.message,
            {
                cause: error,
                context: errorContext(),
            }
        );
    }
    try{
        response = await fetchResult.json();
    }catch(err){
        // not JSON (e.g. a proxy's error page): answered by the HTTP status
        const error = ensureError(err);
        const statusCode = String(fetchResult.status);
        throw new SafeRecoveryServiceSdkError(
            !fetchResult.ok && statusCode in HttpErrorCodeDict ? HttpErrorCodeDict[statusCode] : "UNKNOWN_ERROR",
            fetchResult.ok ? error.message : `HTTP ${fetchResult.status} ${fetchResult.statusText}`.trim(),
            {
                cause: error,
                errno: fetchResult.ok ? undefined : fetchResult.status,
                context: errorContext(),
            }
        );
    }

    const isErrorBody =
        typeof response === "object" && response !== null && !Array.isArray(response) && "code" in response;
	if (isErrorBody || !fetchResult.ok) {
        const err = (isErrorBody ? response : {}) as { code?: unknown; message?: unknown; details?: unknown };
		const errno = typeof err.code === "number" ? err.code : fetchResult.status;
		const codeString = String(errno);
        const message = typeof err.message === "string"
            ? err.message
            : `HTTP ${fetchResult.status} ${fetchResult.statusText}`.trim();

		throw new SafeRecoveryServiceSdkError(
            codeString in HttpErrorCodeDict ? HttpErrorCodeDict[codeString] : "UNKNOWN_ERROR",
            message,
            {
                errno,
                context: errorContext(),
                details: toDetails(err.details),
            },
        );
	} else {
		return response;
	}
}

/**
 * Builds the URLs and headers of requests to one service, with its
 * authentication. Used by every class of the SDK.
 */
export class ServiceClient {
    readonly serviceEndpoint: string;
    private readonly base: string;
    private readonly apiKey?: string;
    private readonly bearerToken?: string;

    constructor(serviceEndpoint: string, authentication?: ServiceAuthentication) {
        this.serviceEndpoint = serviceEndpoint;
        this.base = serviceEndpoint.replace(/\/+$/, "");
        const { apiKey, bearerToken } = (authentication ?? {}) as { apiKey?: string; bearerToken?: string };
        if (apiKey !== undefined && bearerToken !== undefined) {
            throw new SafeRecoveryServiceSdkError(
                "BAD_DATA",
                "authentication takes either apiKey or bearerToken, not both",
            );
        }
        if (apiKey !== undefined && (typeof apiKey !== "string" || apiKey.length === 0 || apiKey.includes("/"))) {
            throw new SafeRecoveryServiceSdkError(
                "BAD_DATA",
                "authentication.apiKey must be a non-empty string without '/'",
            );
        }
        if (bearerToken !== undefined && (typeof bearerToken !== "string" || bearerToken.length === 0)) {
            throw new SafeRecoveryServiceSdkError(
                "BAD_DATA",
                "authentication.bearerToken must be a non-empty string",
            );
        }
        this.apiKey = apiKey;
        this.bearerToken = bearerToken;
    }

    /** The full URL of a service path (`/v1/...`), with the API key segment when one is set. */
    url(path: string): string {
        return this.apiKey === undefined
            ? `${this.base}${path}`
            : `${this.base}/${encodeURIComponent(this.apiKey)}${path}`;
    }

    /** The URL as error messages and contexts show it: the API key segment reads `:apiKey`. */
    displayUrl(path: string): string {
        return this.apiKey === undefined ? `${this.base}${path}` : `${this.base}/:apiKey${path}`;
    }

    headers(): Record<string, string> {
        return {
            "Content-Type": "application/json",
            ...(this.bearerToken !== undefined ? { Authorization: `Bearer ${this.bearerToken}` } : {}),
        };
    }

    request(path: string, body: JsonRpcParam, method: "post" | "get" = "post"): Promise<JsonRpcResult> {
        return sendHttpRequest(this.url(path), body, method, this.headers(), {
            displayUrl: this.displayUrl(path),
        });
    }
}

export type RecoveryRateLimit = {
    maxPerAccount: number,
    period: number
};

/** What `GET /v1/config/getNetworkConfig` answers for a network. */
export type NetworkConfig = {
    name: string,
    chainId: number,
    /**
     * The address of the network's guardian (the address registrations are bound
     * to), checksummed. Absent on a network without a guardian.
     */
    guardianAddress?: string,
    /** What the service does with accounts that are not deployed yet (ERC-6492 signatures, init data). */
    counterfactualAccounts?: {
        erc6492: boolean,
        storeInitData: "never" | "with-guardian" | "always"
    },
    /**
     * The fallback module, used by requests that name no `moduleAddress`.
     * Deprecated: absent on a network without a fallback. Prefer `modules`.
     */
    moduleAddress?: string,
    /** Every module a request can name with `moduleAddress` (`recoveryPeriod` in seconds). */
    modules?: RecoveryModuleInfo[],
    sponsorships: {
        execution: {
            enabled: boolean,
            rateLimit?: RecoveryRateLimit | null
        },
        finalization: {
            enabled: boolean,
            rateLimit?: RecoveryRateLimit | null
        },
        /** The sponsored deployment of undeployed accounts (`requestSponsoredDeployment`). */
        deployment?: {
            enabled: boolean,
            /** Checksummed: init data with another factory is never deployed by the service. */
            factories?: string[],
            requireGuardian?: boolean,
            /** `period` in seconds; absent without a limit. */
            rateLimit?: {
                maxPerTarget?: number,
                maxTotal?: number,
                period: number
            }
        }
    },
    alertChannels?: ("email" | "sms")[]
}

/**
 * Fetches the configuration of one network from the service.
 * @param serviceEndpoint - Base URL of the recovery service.
 * @param chainId - Chain ID of the network.
 * @param options.authentication - The service's API key or bearer token, if it requires one.
 */
export async function getNetworkConfig(
    serviceEndpoint: string, chainId: bigint, options: ServiceOptions = {}
): Promise<NetworkConfig> {
    const client = new ServiceClient(serviceEndpoint, options.authentication);
    const networkConfig = await client.request(
        "/v1/config/getNetworkConfig",
        {
            chainId: parseInt(chainId.toString()),
        },
        "get"
    ) as NetworkConfig;
    return networkConfig;
}

/**
 * The module a flow should use when the caller names none: the network's
 * fallback module (`moduleAddress` in its config).
 * @throws {SafeRecoveryServiceSdkError} BAD_DATA when the network has no fallback.
 */
export function fallbackRecoveryModule(networkConfig: NetworkConfig): string {
    if (typeof networkConfig.moduleAddress === "string" && networkConfig.moduleAddress.length > 0) {
        return networkConfig.moduleAddress;
    }
    throw new SafeRecoveryServiceSdkError(
        "BAD_DATA",
        `network ${networkConfig.chainId} has no fallback recovery module: pass moduleAddress (one of getNetworkConfig().modules)`,
        {
            context: {
                chainId: networkConfig.chainId,
                modules: (networkConfig.modules ?? []).map((module) => module.address),
            },
        },
    );
}
