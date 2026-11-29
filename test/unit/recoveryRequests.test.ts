import { mockFetch, restoreFetch, SERVICE, ACCOUNT, NEW_OWNER, GUARDIAN } from "./mockFetch";
import { RecoveryByGuardian } from "../../src/recoveryByGuardian";
import { RecoveryByServiceGuardian } from "../../src/recoveryByServiceGuardian";
import {
    SocialRecoveryModuleGracePeriodSelector,
    SocialRecoveryModuleV0_2_0GracePeriodSelector,
} from "../../src/utils";

const V2_MODULE = SocialRecoveryModuleV0_2_0GracePeriodSelector.After3Minutes;
const V1_MODULE = SocialRecoveryModuleGracePeriodSelector.After3Minutes;

const recoveryRequest = (overrides: Record<string, unknown> = {}) => ({
    id: "r1",
    emoji: "🙂",
    account: ACCOUNT,
    newOwners: [NEW_OWNER],
    newThreshold: 1,
    chainId: 11155111,
    nonce: "0",
    signatures: [],
    executeData: { sponsored: false, transactionHash: "" },
    finalizeData: { sponsored: false, transactionHash: "" },
    status: "PENDING",
    discoverable: true,
    moduleAddress: V2_MODULE.toLowerCase(),
    recoveryHash: "0x" + "ab".repeat(32),
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    ...overrides,
});

afterEach(restoreFetch);

describe("RecoveryByGuardian binds requests to its module", () => {
    const recovery = new RecoveryByGuardian(SERVICE, 11155111n, V2_MODULE);

    it("sends moduleAddress to create and parses the nonce", async () => {
        const calls = mockFetch({ body: recoveryRequest({ nonce: "5" }) });
        const request = await recovery.createRecoveryRequest(ACCOUNT, [NEW_OWNER], 1, GUARDIAN, "0x");
        expect(calls[0].url).toBe(`${SERVICE}/v1/recoveries/create`);
        expect(calls[0].body).toEqual({
            account: ACCOUNT,
            newOwners: [NEW_OWNER],
            newThreshold: 1,
            chainId: 11155111,
            moduleAddress: V2_MODULE,
            signer: GUARDIAN,
            signature: "0x",
        });
        expect(request.nonce).toBe(5n);
        expect(request.moduleAddress).toBe(V2_MODULE.toLowerCase());
        expect(request.recoveryHash).toBe("0x" + "ab".repeat(32));
    });

    it("reads one module's requests by nonce", async () => {
        const calls = mockFetch({ body: [recoveryRequest({ nonce: "2" })] });
        const requests = await recovery.getRecoveryRequests(ACCOUNT, 2n);
        expect(calls[0].query).toEqual({
            account: ACCOUNT,
            chainId: "11155111",
            moduleAddress: V2_MODULE,
            nonce: "0x2",
        });
        expect(requests[0].nonce).toBe(2n);
    });

    it("lists with filters, leaving out the ones not given", async () => {
        const calls = mockFetch({ body: [recoveryRequest({ status: "EXECUTED" })] });
        await recovery.listRecoveryRequests(ACCOUNT, {
            nonce__gte: 1n,
            createdAt__lt: new Date("2026-11-21T00:00:00.000Z"),
            executed: true,
            orderBy: "nonce",
            order: "asc",
            limit: 5,
            offset: undefined,
        });
        expect(calls[0].url.startsWith(`${SERVICE}/v1/recoveries/listByAddress?`)).toBe(true);
        expect(calls[0].query).toEqual({
            account: ACCOUNT,
            chainId: "11155111",
            moduleAddress: V2_MODULE,
            nonce__gte: "0x1",
            createdAt__lt: "2026-11-21T00:00:00.000Z",
            executed: "true",
            orderBy: "nonce",
            order: "asc",
            limit: "5",
        });
    });

    it("fetches a request by id, and answers null when there is none", async () => {
        mockFetch({ body: recoveryRequest({ nonce: "3" }) });
        const request = await recovery.getRecoveryRequestById("r1");
        expect(request?.nonce).toBe(3n);

        mockFetch({ status: 404, body: { code: 404, message: "Recovery request not found" } });
        expect(await recovery.getRecoveryRequestById("missing")).toBeNull();
    });

    it("rethrows other errors of fetchById", async () => {
        mockFetch({ status: 503, body: { code: 503, message: "unavailable" } });
        await expect(recovery.getRecoveryRequestById("r1")).rejects.toMatchObject({ code: "HTTP_SERVICE_UNAVAILABLE" });
    });

    it("accepts a plain address as the module", () => {
        const custom = new RecoveryByGuardian(SERVICE, 1n, V1_MODULE as string);
        expect(custom.recoveryModuleAddress).toBe(V1_MODULE);
    });
});

describe("RecoveryByServiceGuardian module selection", () => {
    const guardian = new RecoveryByServiceGuardian(SERVICE, 11155111n);
    const signatureRequest = { requestId: "s1", requiredVerifications: 1, auths: [] };

    it("sends moduleAddress to signature/request when given", async () => {
        const calls = mockFetch({ body: signatureRequest }, { body: signatureRequest });
        await guardian.requestGuardianSignatureChallenge(ACCOUNT, [NEW_OWNER], 1, V2_MODULE);
        expect(calls[0].body.moduleAddress).toBe(V2_MODULE);
        await guardian.requestGuardianSignatureChallenge(ACCOUNT, [NEW_OWNER], 1);
        expect("moduleAddress" in calls[1].body).toBe(false);
    });

    it("returns the service's signer and signature as guardianAddress and guardianSignature", async () => {
        const calls = mockFetch(
            { body: { success: true } },
            { body: { success: true, signer: GUARDIAN, signature: "0xsig" } },
        );
        expect(await guardian.submitGuardianSignatureChallenge("s1", "c1", "123456")).toEqual({
            success: true, guardianAddress: undefined, guardianSignature: undefined,
        });
        expect(await guardian.submitGuardianSignatureChallenge("s1", "c2", "654321")).toEqual({
            success: true, guardianAddress: GUARDIAN, guardianSignature: "0xsig",
        });
        expect(calls[1].url).toBe(`${SERVICE}/v1/auth/signature/submit`);
        expect(calls[1].body).toEqual({ requestId: "s1", challengeId: "c2", challenge: "654321" });
    });

    it("creates and executes on the module given, without reading the network config", async () => {
        const calls = mockFetch({ body: recoveryRequest() }, { body: { success: true } });
        await guardian.createAndExecuteRecoveryRequest(ACCOUNT, [NEW_OWNER], 1, GUARDIAN, "0xsig", V2_MODULE);
        expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
            "/v1/recoveries/create",
            "/v1/recoveries/execute",
        ]);
        expect(calls[0].body.moduleAddress).toBe(V2_MODULE);
        expect(calls[1].body).toEqual({ id: "r1" });
    });

    it("falls back to the network's fallback module", async () => {
        const calls = mockFetch(
            { body: { name: "sepolia", chainId: 11155111, moduleAddress: V1_MODULE, modules: [], sponsorships: {} } },
            { body: recoveryRequest({ moduleAddress: V1_MODULE.toLowerCase() }) },
            { body: { success: true } },
        );
        await guardian.createAndExecuteRecoveryRequest(ACCOUNT, [NEW_OWNER], 1, GUARDIAN, "0xsig");
        expect(new URL(calls[0].url).pathname).toBe("/v1/config/getNetworkConfig");
        expect(calls[1].body.moduleAddress).toBe(V1_MODULE);
    });

    it("passes allowInsecureTransport to the recovery it creates", async () => {
        const insecure = new RecoveryByServiceGuardian("http://recovery.internal", 11155111n, {
            authentication: { bearerToken: "bearer-0123456789abcdef" },
            allowInsecureTransport: true,
        });
        const calls = mockFetch({ body: recoveryRequest() }, { body: { success: true } });
        await insecure.createAndExecuteRecoveryRequest(ACCOUNT, [NEW_OWNER], 1, GUARDIAN, "0xsig", V2_MODULE);
        expect(calls.map((call) => call.url)).toEqual([
            "http://recovery.internal/v1/recoveries/create",
            "http://recovery.internal/v1/recoveries/execute",
        ]);
    });

    it("asks for moduleAddress on a network without a fallback", async () => {
        mockFetch({
            body: {
                name: "sepolia",
                chainId: 11155111,
                modules: [{ address: V2_MODULE, version: "0.2.0", recoveryPeriod: 180 }],
                sponsorships: {},
            },
        });
        await expect(
            guardian.createAndExecuteRecoveryRequest(ACCOUNT, [NEW_OWNER], 1, GUARDIAN, "0xsig")
        ).rejects.toMatchObject({ code: "BAD_DATA", message: expect.stringContaining("pass moduleAddress") });
    });
});
