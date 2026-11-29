import { mockFetch, restoreFetch, SERVICE, TOKEN, ACCOUNT } from "./mockFetch";
import {
    getNetworkConfig,
    ServiceClient,
    getRecoveryModuleInfo,
    SocialRecoveryModuleV0_2_0GracePeriodSelector,
} from "../../src/utils";
import { SafeRecoveryServiceSdkError, isAccountNotDeployedError } from "../../src/errors";
import { TargetVerification } from "../../src/targetVerification";
import { RecoveryByServiceGuardian } from "../../src/recoveryByServiceGuardian";
import { RecoveryByGuardian } from "../../src/recoveryByGuardian";
import { Alerts } from "../../src/alerts";

const API_KEY = "k3y-0123456789abcdef";
const BEARER = "bearer-0123456789abcdef";

afterEach(restoreFetch);

describe("service authentication", () => {
    it("sends no credential to an open service", async () => {
        const calls = mockFetch({ body: { name: "sepolia", chainId: 11155111, sponsorships: {} } });
        await getNetworkConfig(SERVICE, 11155111n);
        expect(calls[0].url).toBe(`${SERVICE}/v1/config/getNetworkConfig?chainId=11155111`);
        expect(calls[0].headers.Authorization).toBeUndefined();
    });

    it("puts an API key in the first path segment", async () => {
        const calls = mockFetch({ body: { challengeId: "c1" } });
        const verification = new TargetVerification(`${SERVICE}/`, { authentication: { apiKey: API_KEY } });
        await verification.requestVerification("email", "user@example.com");
        expect(calls[0].url).toBe(`${SERVICE}/${API_KEY}/v1/auth/verification/request`);
        expect(calls[0].headers.Authorization).toBeUndefined();
    });

    it("sends a bearer token in the Authorization header", async () => {
        const calls = mockFetch({ body: { name: "sepolia", chainId: 1, sponsorships: {} } });
        await getNetworkConfig(SERVICE, 1n, { authentication: { bearerToken: BEARER } });
        expect(calls[0].url).toBe(`${SERVICE}/v1/config/getNetworkConfig?chainId=1`);
        expect(calls[0].headers.Authorization).toBe(`Bearer ${BEARER}`);
    });

    it("refuses both an API key and a bearer token", () => {
        expect(() => new ServiceClient(SERVICE, { authentication: { apiKey: API_KEY, bearerToken: BEARER } as any }))
            .toThrow("either apiKey or bearerToken");
    });

    it("keeps the API key and the bearer token out of error contexts", async () => {
        mockFetch({ status: 401, body: { code: 401, message: "Invalid API key" } });
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n, { authentication: { apiKey: API_KEY } });
        const error = await guardian.getSponsoredDeployment(ACCOUNT).catch((e) => e);
        expect(error).toBeInstanceOf(SafeRecoveryServiceSdkError);
        expect(error.code).toBe("HTTP_UNAUTHORIZED");
        expect(error.stringify()).not.toContain(API_KEY);
        expect(error.context.url).toBe(`${SERVICE}/:apiKey/v1/auth/accounts/deployment`);

        mockFetch({ status: 401, body: { code: 401, message: "Invalid bearer token" } });
        const withBearer = new TargetVerification(SERVICE, { authentication: { bearerToken: BEARER } });
        const bearerError = await withBearer.requestVerification("sms", "+15555550123").catch((e) => e);
        expect(bearerError.code).toBe("HTTP_UNAUTHORIZED");
        expect(bearerError.stringify()).not.toContain(BEARER);
    });
});

describe("credential transport", () => {
    const withKey = { authentication: { apiKey: API_KEY } };
    const withBearer = { authentication: { bearerToken: BEARER } };

    it("refuses to send credentials over http:// to a host other than loopback", async () => {
        for (const options of [withKey, withBearer]) {
            let error: any;
            try {
                new TargetVerification("http://recovery.example", options);
            } catch (e) {
                error = e;
            }
            expect(error).toBeInstanceOf(SafeRecoveryServiceSdkError);
            expect(error.code).toBe("BAD_DATA");
            expect(error.message).toContain("allowInsecureTransport");
            expect(error.stringify()).not.toContain(API_KEY);
            expect(error.stringify()).not.toContain(BEARER);
        }
        expect(() => new RecoveryByServiceGuardian("http://10.0.0.5:3004", 1n, withBearer)).toThrow("https://");
        expect(() => new Alerts("http://recovery.internal", 1n, withKey)).toThrow("https://");
        expect(() => new RecoveryByGuardian("http://recovery.internal", 1n, ACCOUNT, withKey)).toThrow("https://");
        await expect(getNetworkConfig("http://recovery.example", 1n, withBearer)).rejects.toThrow("https://");
    });

    it("sends credentials over https://, or http:// on loopback", () => {
        for (const endpoint of [
            SERVICE,
            "http://localhost:3004",
            "http://LOCALHOST:3004/",
            "http://app.localhost",
            "http://127.0.0.1:3004",
            "http://[::1]:3004",
        ]) {
            expect(() => new ServiceClient(endpoint, withKey)).not.toThrow();
            expect(() => new ServiceClient(endpoint, withBearer)).not.toThrow();
        }
    });

    it("sends credentials over http:// with allowInsecureTransport", async () => {
        const calls = mockFetch({ body: { name: "sepolia", chainId: 1, sponsorships: {} } });
        await getNetworkConfig("http://recovery.internal:3004", 1n, { ...withBearer, allowInsecureTransport: true });
        expect(calls[0].url).toBe("http://recovery.internal:3004/v1/config/getNetworkConfig?chainId=1");
        expect(calls[0].headers.Authorization).toBe(`Bearer ${BEARER}`);
    });

    it("leaves an open service on http:// alone", () => {
        expect(() => new ServiceClient("http://recovery.example")).not.toThrow();
    });

    it("refuses credentials with an endpoint that is not an absolute http(s) URL", () => {
        for (const endpoint of ["recovery.example", "ftp://recovery.example"]) {
            let error: any;
            try {
                new ServiceClient(endpoint, withKey);
            } catch (e) {
                error = e;
            }
            expect(error.code).toBe("BAD_DATA");
            expect(error.message).toContain("absolute http(s) URL");
            expect(error.stringify()).not.toContain(API_KEY);
        }
    });

    it("sends a verified-target token only over https://, or http:// on loopback", async () => {
        const insecure = new TargetVerification("http://recovery.example");
        const calls = mockFetch();
        for (const attempt of [
            () => insecure.lookupAccounts(TOKEN),
            () => insecure.submitVerification("c1", "123456"),
            () => new RecoveryByServiceGuardian("http://recovery.example", 1n).requestSponsoredDeployment(ACCOUNT, TOKEN),
            () => new RecoveryByServiceGuardian("http://recovery.example", 1n)
                .createRegistrationToRecoveryWithVerifiedTarget(ACCOUNT, "email", "user@example.com", "siwe", "0xsig", TOKEN),
            () => new Alerts("http://recovery.example", 1n)
                .createSubscriptionWithVerifiedTarget(ACCOUNT, ACCOUNT, "email", "user@example.com", "siwe", "0xsig", TOKEN),
        ]) {
            const error = await attempt().then(() => undefined, (e) => e);
            expect(error).toBeInstanceOf(SafeRecoveryServiceSdkError);
            expect(error.code).toBe("BAD_DATA");
            expect(error.message).toContain("verified-target token is sent only to an https://");
            expect(error.stringify()).not.toContain(TOKEN);
        }
        expect(calls).toHaveLength(0);

        // requests without a token, loopback, and the explicit opt-in still go out
        mockFetch({ body: { challengeId: "c1" } });
        await expect(insecure.requestVerification("email", "user@example.com")).resolves.toBe("c1");
        mockFetch({ body: { accounts: [] } });
        await expect(new TargetVerification("http://localhost:3004").lookupAccounts(TOKEN)).resolves.toEqual([]);
        mockFetch({ body: { accounts: [] } });
        await expect(
            new TargetVerification("http://recovery.internal", { allowInsecureTransport: true }).lookupAccounts(TOKEN)
        ).resolves.toEqual([]);
    });

    it("does not take the API key from https:// to an http:// redirect", async () => {
        const urls: string[] = [];
        globalThis.fetch = jest.fn(async (input: any, init: RequestInit = {}) => {
            const url = String(input);
            const downgrade = url.replace("https://", "http://");
            urls.push(url);
            if (url.startsWith("https://") && init.redirect !== "manual") {
                // what fetch does when it follows: the next request goes to the Location, key included
                urls.push(downgrade);
                return new Response(JSON.stringify({ account: ACCOUNT, chainId: 1, status: "deployed" }), { status: 200 });
            }
            return new Response("", { status: 302, headers: { Location: downgrade } });
        }) as unknown as typeof fetch;
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n, withKey);
        const error = await guardian.getSponsoredDeployment(ACCOUNT).catch((e) => e);
        expect(error.code).toBe("UNKNOWN_ERROR");
        expect(error.errno).toBe(302);
        expect(urls).toEqual([`${SERVICE}/${API_KEY}/v1/auth/accounts/deployment?account=${ACCOUNT}&chainId=1`]);
        expect(error.stringify()).not.toContain(API_KEY);
    });

    it("releases the body of a redirect it does not follow", async () => {
        const response = new Response("<html>moved</html>", { status: 302, headers: { Location: "http://recovery.example/" } });
        // a failing cancel does not replace the redirect error
        const cancel = jest.spyOn(response.body!, "cancel").mockRejectedValue(new Error("cancel failed"));
        globalThis.fetch = jest.fn(async () => response) as unknown as typeof fetch;
        const error = await new TargetVerification(SERVICE).lookupAccounts(TOKEN).catch((e) => e);
        expect(error.code).toBe("UNKNOWN_ERROR");
        expect(error.errno).toBe(302);
        expect(error.message).toContain("redirect");
        expect(cancel).toHaveBeenCalledTimes(1);
    });

    it("does not follow redirects with a secret", async () => {
        mockFetch({ status: 307, body: "" });
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n, withKey);
        const error = await guardian.getSponsoredDeployment(ACCOUNT).catch((e) => e);
        expect(error.code).toBe("UNKNOWN_ERROR");
        expect(error.errno).toBe(307);
        expect(error.message).toContain("redirect");
        expect((globalThis.fetch as jest.Mock).mock.calls[0][1].redirect).toBe("manual");

        mockFetch({ body: { accounts: [] } });
        await new TargetVerification(SERVICE).lookupAccounts(TOKEN);
        expect((globalThis.fetch as jest.Mock).mock.calls[0][1].redirect).toBe("manual");

        // an open service, without a token: redirects are followed
        mockFetch({ body: { challengeId: "c1" } });
        await new TargetVerification(SERVICE).requestVerification("email", "user@example.com");
        expect((globalThis.fetch as jest.Mock).mock.calls[0][1].redirect).toBe("follow");
    });

    it("redacts the credentials from transport errors", async () => {
        globalThis.fetch = jest.fn(async (input: any) => {
            const url = String(input);
            const invalidUrl = Object.assign(new TypeError("Invalid URL"), { code: "ERR_INVALID_URL", input: url });
            throw new TypeError(`Failed to parse URL from ${url}`, { cause: invalidUrl });
        }) as unknown as typeof fetch;
        // a key with a space: the URL carries it percent-encoded
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n, { authentication: { apiKey: "k3y with space" } });
        const error = await guardian.getSponsoredDeployment(ACCOUNT).catch((e) => e);
        expect(error.code).toBe("UNKNOWN_ERROR");
        expect(error.message).toContain(`${SERVICE}/[redacted]/v1/auth/accounts/deployment`);
        expect(error.stringify()).not.toContain("k3y");
        expect(String(error.cause.stack)).not.toContain("k3y");
        expect(error.cause.cause.code).toBe("ERR_INVALID_URL");
        expect(error.cause.cause.input).toBeUndefined();
    });
});

describe("local errors", () => {
    const SIGNATURE = "0x" + "ab".repeat(65);

    it("keep signatures out of the contexts of malformed answers", async () => {
        mockFetch({ body: {} });
        const recovery = new RecoveryByGuardian(SERVICE, 1n, SocialRecoveryModuleV0_2_0GracePeriodSelector.After3Minutes);
        const signError = await recovery.submitGuardianSignatureForRecoveryRequest("r1", ACCOUNT, SIGNATURE).catch((e) => e);
        expect(signError.code).toBe("BAD_DATA");
        expect(signError.context).toEqual({ id: "r1", signer: ACCOUNT });

        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n);
        mockFetch({ body: {} });
        const registerError = await guardian
            .createRegistrationToRecovery(ACCOUNT, "email", "user@example.com", "siwe", SIGNATURE)
            .catch((e) => e);
        expect(registerError.code).toBe("BAD_DATA");
        expect(registerError.stringify()).not.toContain(SIGNATURE);

        mockFetch({ body: { registrationId: "reg1", verifiedTargetToken: TOKEN } });
        const tokenError = await guardian
            .createRegistrationToRecoveryWithVerifiedTarget(ACCOUNT, "email", "user@example.com", "siwe", SIGNATURE, TOKEN)
            .catch((e) => e);
        expect(tokenError.code).toBe("BAD_DATA");
        expect(tokenError.cause).toBeUndefined();
        expect(tokenError.stringify()).not.toContain(TOKEN);

        mockFetch({ body: {} });
        const deleteError = await guardian.deleteRegistration("reg1", "siwe", SIGNATURE).catch((e) => e);
        expect(deleteError.code).toBe("BAD_DATA");
        expect(deleteError.stringify()).not.toContain(SIGNATURE);

        mockFetch({ body: {} });
        const alerts = new Alerts(SERVICE, 1n);
        const subscribeError = await alerts
            .createSubscription(ACCOUNT, ACCOUNT, "email", "user@example.com", "siwe", SIGNATURE)
            .catch((e) => e);
        expect(subscribeError.code).toBe("BAD_DATA");
        expect(subscribeError.stringify()).not.toContain(SIGNATURE);
    });
});

describe("service errors", () => {
    it("carries details.reason and context", async () => {
        mockFetch({
            status: 400,
            body: {
                code: 400,
                message: `Account ${ACCOUNT} is not deployed on this network (1)`,
                details: { reason: "account-not-deployed", sponsoredDeployment: true },
            },
        });
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n);
        const error = await guardian
            .requestGuardianSignatureChallenge(ACCOUNT, ["0x3333333333333333333333333333333333333333"], 1)
            .catch((e) => e);
        expect(error.code).toBe("HTTP_BAD_REQUEST");
        expect(error.errno).toBe(400);
        expect(error.reason).toBe("account-not-deployed");
        expect(error.details).toEqual({ reason: "account-not-deployed", sponsoredDeployment: true });
        expect(isAccountNotDeployedError(error)).toBe(true);
        const stringified = JSON.parse(error.stringify());
        expect(stringified.details.sponsoredDeployment).toBe(true);
        expect(stringified.context.url).toBe(`${SERVICE}/v1/auth/signature/request`);
    });

    it("never puts a verified-target token in an error", async () => {
        mockFetch({ status: 403, body: { code: 403, message: "Invalid or expired verifiedTargetToken" } });
        const verification = new TargetVerification(SERVICE);
        const error = await verification.lookupAccounts(TOKEN).catch((e) => e);
        expect(error.code).toBe("HTTP_FORBIDDEN");
        expect(error.stringify()).not.toContain(TOKEN);
        expect(error.stringify()).toContain("[redacted]");
    });

    it("never puts a one-time code or a signature in an error", async () => {
        mockFetch({ status: 403, body: { code: 403, message: "Invalid challenge" } });
        const verification = new TargetVerification(SERVICE);
        const error = await verification.submitVerification("c1", "987654").catch((e) => e);
        expect(error.code).toBe("HTTP_FORBIDDEN");
        expect(error.stringify()).not.toContain("987654");
        expect(error.stringify()).toContain("c1");

        const signature = "0x" + "5a".repeat(65);
        mockFetch({ status: 403, body: { code: 403, message: "SIWE Message: invalid signature" } });
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n);
        const siweError = await guardian.updateAccountMetadata(ACCOUNT, { label: "x" }, "siwe", signature).catch((e) => e);
        expect(siweError.stringify()).not.toContain(signature);
    });

    it("answers a response that is not JSON by its HTTP status", async () => {
        mockFetch({ status: 502, body: "<html>Bad Gateway</html>" });
        const error = await getNetworkConfig(SERVICE, 1n).catch((e) => e);
        expect(error.code).toBe("HTTP_BAD_GATEWAY");
        expect(error.errno).toBe(502);
    });

    it("keeps the body out of the error of a 2xx answer that is not JSON", async () => {
        mockFetch({ body: "challenge 123456 accepted" });
        const error = await new TargetVerification(SERVICE).submitVerification("c1", "123456").catch((e) => e);
        expect(error.code).toBe("UNKNOWN_ERROR");
        expect(error.message).toBe(`${SERVICE}/v1/auth/verification/submit answered a body that is not JSON`);
        expect(error.cause).toBeUndefined();
        expect(error.stringify()).not.toContain("123456");
    });

    it("takes errno and the code from the HTTP status, not the body's code", async () => {
        mockFetch({ status: 503, body: { code: 404, message: "Not found" } });
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n);
        // a 503 is not "no deployment was requested"
        const error = await guardian.getSponsoredDeployment(ACCOUNT).catch((e) => e);
        expect(error).toBeInstanceOf(SafeRecoveryServiceSdkError);
        expect(error.code).toBe("HTTP_SERVICE_UNAVAILABLE");
        expect(error.errno).toBe(503);

        // a 200 with an error body is an error, but neither a 404 nor "no deployment was requested"
        mockFetch({ body: { code: 404, message: "Not found" } });
        const ok404 = await guardian.getSponsoredDeployment(ACCOUNT).catch((e) => e);
        expect(ok404).toBeInstanceOf(SafeRecoveryServiceSdkError);
        expect(ok404.code).toBe("UNKNOWN_ERROR");
        expect(ok404.errno).toBe(200);
        expect(ok404.message).toBe("Not found");

        mockFetch({ body: { code: 400, message: "Bad request" } });
        const ok400 = await getNetworkConfig(SERVICE, 1n).catch((e) => e);
        expect(ok400.code).toBe("UNKNOWN_ERROR");
        expect(ok400.errno).toBe(200);

        // only an HTTP 404 is "no deployment was requested"
        mockFetch({ status: 404, body: { code: 404, message: "No sponsored deployment was requested for this account on this chain" } });
        await expect(guardian.getSponsoredDeployment(ACCOUNT)).resolves.toBeNull();
    });

    it("treats a JSON error without a code by its HTTP status", async () => {
        mockFetch({ status: 429, body: { error: "slow down" } });
        const error = await getNetworkConfig(SERVICE, 1n).catch((e) => e);
        expect(error.code).toBe("HTTP_TOO_MANY_REQUESTS");
    });

    it("is not an account-not-deployed error without the reason", () => {
        expect(isAccountNotDeployedError(new SafeRecoveryServiceSdkError("HTTP_BAD_REQUEST", "x"))).toBe(false);
        expect(isAccountNotDeployedError(new Error("x"))).toBe(false);
    });
});

describe("recovery modules", () => {
    it("knows the version and grace period of every supported module", () => {
        expect(getRecoveryModuleInfo(SocialRecoveryModuleV0_2_0GracePeriodSelector.After7Days.toLowerCase()))
            .toEqual({ address: SocialRecoveryModuleV0_2_0GracePeriodSelector.After7Days, version: "0.2.0", recoveryPeriod: 604800 });
        expect(getRecoveryModuleInfo("0x949d01d424bE050D09C16025dd007CB59b3A8c66")?.version).toBe("0.1.0");
        expect(getRecoveryModuleInfo(ACCOUNT)).toBeUndefined();
    });
});
