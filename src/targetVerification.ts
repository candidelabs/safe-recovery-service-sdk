import { SafeRecoveryServiceSdkError } from "./errors";
import { ServiceClient, ServiceOptions } from "./utils";
import { AccountMetadata } from "./accountMetadata";

export type VerificationChannel = "email" | "sms";

/**
 * A proof that the user controls an email address or phone number, from
 * `submitVerification`. The token is a bearer secret: keep it in memory, never
 * in a URL, a log or storage.
 */
export type VerifiedTarget = {
    /** 43 base64url characters, valid until `verifiedTargetTokenExpiresAt` and usable several times until then. */
    verifiedTargetToken: string;
    /** ISO 8601; 10 minutes after the code was submitted. */
    verifiedTargetTokenExpiresAt: string;
};

/** An account registered with a verified target, from `lookupAccounts`. */
export type RegisteredAccount = {
    /** Lower case. */
    account: string;
    chainId: number;
    /** When the target was registered for the account on that chain (the earliest registration), ISO 8601. */
    registeredAt: string;
    /**
     * The account's metadata on that chain, `{}` when there is none. It may
     * hold `_factory` / `_factoryData` for an account that registered before it
     * was deployed (see `getAccountInitData`).
     */
    metadata: AccountMetadata;
};

const VERIFIED_TARGET_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Verifies an email address or phone number once, with a one-time code, for a
 * short-lived `verifiedTargetToken`. The token then replaces the second code of:
 * - `RecoveryByServiceGuardian.createRegistrationToRecoveryWithVerifiedTarget`
 *   (the registration is created at once);
 * - `Alerts.createSubscriptionWithVerifiedTarget` (the subscription is created active);
 * - `lookupAccounts` (the accounts registered with the target, e.g. for a user who lost the owner key);
 * - `RecoveryByServiceGuardian.requestSponsoredDeployment` (an account registered before it was deployed).
 *
 * The recovery endpoints never accept a token: a recovery always needs codes of
 * its own.
 *
 * @example
 * ```ts
 * const verification = new TargetVerification("https://service.endpoint");
 * const challengeId = await verification.requestVerification("email", "user@example.com");
 * const { verifiedTargetToken } = await verification.submitVerification(challengeId, otpCode);
 * const accounts = await verification.lookupAccounts(verifiedTargetToken);
 * ```
 *
 * @throws {SafeRecoveryServiceSdkError}
 */
export class TargetVerification {
    readonly serviceEndpoint;
    private readonly client: ServiceClient;

    /**
     * @param serviceEndpoint - Base URL of the recovery service.
     * @param options.authentication - The service's API key or bearer token, if it requires one.
     * @param options.allowInsecureTransport - Send it over `http://` to a host other than loopback (off by default).
     */
    constructor(serviceEndpoint: string, options: ServiceOptions = {}) {
        this.serviceEndpoint = serviceEndpoint;
        this.client = new ServiceClient(serviceEndpoint, options);
    }

    /**
     * Sends a one-time code to an email address or phone number.
     *
     * Every valid target gets a code, registered or not. A request within 60
     * seconds of the previous one for the same target returns the same
     * `challengeId` and sends no new code; a target gets at most 10 codes per 24
     * hours, after which the latest `challengeId` is returned and nothing is sent.
     * @param channel - "email" or "sms".
     * @param target - The email address, or the phone number in E.164 format.
     * @returns The challenge ID to submit the code with.
     */
    async requestVerification(channel: VerificationChannel, target: string): Promise<string> {
        const path = "/v1/auth/verification/request";
        const response = await this.client.request(path, { channel, target });
        if (
            typeof response !== "object" || response === null || Array.isArray(response) ||
            typeof response["challengeId"] !== "string"
        ) {
            throw new SafeRecoveryServiceSdkError("BAD_DATA", `${this.client.displayUrl(path)} failed`, {
                context: { channel },
            });
        }
        return response["challengeId"];
    }

    /** Sends a one-time code to an email address. See `requestVerification`. */
    async requestEmailVerification(email: string): Promise<string> {
        return this.requestVerification("email", email);
    }

    /** Sends a one-time code to a phone number (E.164). See `requestVerification`. */
    async requestSmsVerification(phoneNumber: string): Promise<string> {
        return this.requestVerification("sms", phoneNumber);
    }

    /**
     * Submits the one-time code for a `verifiedTargetToken`.
     *
     * A code is valid for 10 minutes and once. A challenge is dead after 5 wrong
     * codes, and a target is locked for the day after 10 wrong codes.
     * @param challengeId - From `requestVerification`.
     * @param otpChallenge - The code the user received.
     */
    async submitVerification(challengeId: string, otpChallenge: string): Promise<VerifiedTarget> {
        const path = "/v1/auth/verification/submit";
        // the answer carries the token
        const response = await this.client.request(path, { challengeId, challenge: otpChallenge }, "post", { secret: true });
        if (
            typeof response !== "object" || response === null || Array.isArray(response) ||
            typeof response["verifiedTargetToken"] !== "string" ||
            typeof response["verifiedTargetTokenExpiresAt"] !== "string"
        ) {
            // the response is not quoted: it may hold the token
            throw new SafeRecoveryServiceSdkError("BAD_DATA", `${this.client.displayUrl(path)} failed`, {
                context: { challengeId },
            });
        }
        return {
            verifiedTargetToken: response["verifiedTargetToken"],
            verifiedTargetTokenExpiresAt: response["verifiedTargetTokenExpiresAt"],
        };
    }

    /**
     * Lists the accounts registered with the token's target, on every chain the
     * service has enabled: one entry per account and chain, sorted by account
     * then chain ID. Registrations are read as stored, with no on-chain check,
     * so check the guardian on chain before starting a recovery. It can be called
     * again while the token is valid.
     * @param verifiedTargetToken - From `submitVerification`.
     */
    async lookupAccounts(verifiedTargetToken: string): Promise<RegisteredAccount[]> {
        assertVerifiedTargetToken(verifiedTargetToken);
        const path = "/v1/auth/accounts";
        const response = await this.client.request(path, { verifiedTargetToken }, "post", { secret: true });
        const accounts =
            typeof response === "object" && response !== null && !Array.isArray(response)
                ? response["accounts"]
                : undefined;
        if (!Array.isArray(accounts) || !accounts.every(isRegisteredAccount)) {
            throw new SafeRecoveryServiceSdkError("BAD_DATA", `${this.client.displayUrl(path)} failed`);
        }
        return accounts;
    }
}

function isRegisteredAccount(value: unknown): value is RegisteredAccount {
    if (typeof value !== "object" || value === null) return false;
    const entry = value as Record<string, unknown>;
    return typeof entry["account"] === "string" &&
        typeof entry["chainId"] === "number" &&
        typeof entry["registeredAt"] === "string" &&
        typeof entry["metadata"] === "object" && entry["metadata"] !== null && !Array.isArray(entry["metadata"]);
}

/**
 * Fails fast, without a request, on a value that cannot be a token. The message
 * never quotes the value: it is a bearer secret.
 */
export function assertVerifiedTargetToken(verifiedTargetToken: unknown): asserts verifiedTargetToken is string {
    if (typeof verifiedTargetToken !== "string" || !VERIFIED_TARGET_TOKEN.test(verifiedTargetToken)) {
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            "verifiedTargetToken must be the 43-character token returned by submitVerification",
        );
    }
}
