import { SiweMessage } from "siwe";
import { mockFetch, restoreFetch, SERVICE, TOKEN, ACCOUNT } from "./mockFetch";
import { RecoveryByServiceGuardian } from "../../src/recoveryByServiceGuardian";
import { getAccountInitData, getAppAccountMetadata } from "../../src/accountMetadata";

const FACTORY = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";

afterEach(() => {
    restoreFetch();
    jest.useRealTimers();
});

describe("account metadata", () => {
    const guardian = new RecoveryByServiceGuardian(SERVICE, 11155111n);

    it("signs the service's metadata statement", () => {
        const message = new SiweMessage(guardian.updateAccountMetadataSiweStatementToSign(ACCOUNT));
        expect(message.statement).toBe(
            "I request to update the metadata stored for my account with Safe Recovery Service"
        );
        expect(message.chainId).toBe(11155111);
    });

    it("updates the metadata and returns it as stored", async () => {
        const stored = { label: "Savings", _factory: FACTORY, _factoryData: "0x1688f0b9" };
        const calls = mockFetch({ body: { metadata: stored } });
        const metadata = await guardian.updateAccountMetadata(ACCOUNT, { label: "Savings" }, "siwe", "0xsig");
        expect(calls[0].url).toBe(`${SERVICE}/v1/auth/metadata`);
        expect(calls[0].body).toEqual({
            account: ACCOUNT,
            chainId: 11155111,
            metadata: { label: "Savings" },
            message: "siwe",
            signature: "0xsig",
        });
        expect(metadata).toEqual(stored);
    });

    it("reads registrations with metadata, and {} from a service without it", async () => {
        const registrations = [{ id: "reg1", channel: "email", target: "u***@example.com" }];
        mockFetch({ body: { registrations, metadata: { label: "Savings" } } }, { body: { registrations } });
        expect(await guardian.getRegistrationsWithMetadata(ACCOUNT, "siwe", "0xsig"))
            .toEqual({ registrations, metadata: { label: "Savings" } });
        expect(await guardian.getRegistrationsWithMetadata(ACCOUNT, "siwe", "0xsig"))
            .toEqual({ registrations, metadata: {} });
    });

    it("keeps getRegistrations returning the list only", async () => {
        const registrations = [{ id: "reg1", channel: "email", target: "u***@example.com" }];
        mockFetch({ body: { registrations, metadata: {} } });
        expect(await guardian.getRegistrations(ACCOUNT, "siwe", "0xsig")).toEqual(registrations);
    });

    it("splits the app's keys from the service's init data", () => {
        const metadata = { label: "Spending", _factory: FACTORY, _factoryData: "0x1688f0b9" };
        expect(getAppAccountMetadata(metadata)).toEqual({ label: "Spending" });
        expect(getAccountInitData(metadata)).toEqual({ factory: FACTORY, factoryData: "0x1688f0b9" });
        expect(getAccountInitData({ label: "Savings" })).toBeUndefined();
        expect(getAccountInitData({ _factory: "nope", _factoryData: "0x" })).toBeUndefined();
        expect(getAccountInitData({ _factory: FACTORY, _factoryData: "0x123" })).toBeUndefined();
        expect(getAppAccountMetadata(undefined)).toEqual({});
    });
});

describe("sponsored deployment", () => {
    const guardian = new RecoveryByServiceGuardian(SERVICE, 11155111n);

    it("asks for the deployment with the token", async () => {
        const calls = mockFetch({ status: 202, body: { account: ACCOUNT, chainId: 11155111, status: "pending" } });
        const deployment = await guardian.requestSponsoredDeployment(ACCOUNT, TOKEN);
        expect(deployment.status).toBe("pending");
        expect(calls[0].url).toBe(`${SERVICE}/v1/auth/accounts/deploy`);
        expect(calls[0].body).toEqual({ account: ACCOUNT, chainId: 11155111, verifiedTargetToken: TOKEN });
    });

    it("throws a refusal with its details.reason", async () => {
        mockFetch({
            status: 409,
            body: { code: 409, message: "No init data is stored for this account on this chain", details: { reason: "no-init-data" } },
        });
        const error = await guardian.requestSponsoredDeployment(ACCOUNT, TOKEN).catch((e) => e);
        expect(error.code).toBe("HTTP_CONFLICT");
        expect(error.reason).toBe("no-init-data");
        expect(error.stringify()).not.toContain(TOKEN);
    });

    it("reads the deployment state, null when none was requested", async () => {
        const state = {
            account: ACCOUNT, chainId: 11155111, status: "failed", failureReason: "would-revert",
            attempts: 1, requestedAt: "2026-11-25T10:00:00.000Z",
        };
        const calls = mockFetch(
            { body: state },
            { status: 404, body: { code: 404, message: "No sponsored deployment was requested for this account on this chain" } },
        );
        expect(await guardian.getSponsoredDeployment(ACCOUNT)).toEqual(state);
        expect(calls[0].method).toBe("GET");
        expect(calls[0].query).toEqual({ account: ACCOUNT, chainId: "11155111" });
        expect(await guardian.getSponsoredDeployment(ACCOUNT)).toBeNull();
    });

    it("waits until the deployment is no longer pending", async () => {
        const pending = { account: ACCOUNT, chainId: 11155111, status: "pending", attempts: 1, requestedAt: "2026-11-25T10:00:00.000Z" };
        const deployed = { ...pending, status: "deployed", transactionHash: "0x" + "cd".repeat(32) };
        const calls = mockFetch({ body: pending }, { body: pending }, { body: deployed });
        const result = await guardian.waitForSponsoredDeployment(ACCOUNT, { pollIntervalMs: 1, timeoutMs: 5000 });
        expect(result).toEqual(deployed);
        expect(calls).toHaveLength(3);
    });

    it("times out on a deployment that stays pending", async () => {
        const pending = { account: ACCOUNT, chainId: 11155111, status: "pending", attempts: 1, requestedAt: "2026-11-25T10:00:00.000Z" };
        mockFetch(...Array.from({ length: 50 }, () => ({ body: pending })));
        await expect(
            guardian.waitForSponsoredDeployment(ACCOUNT, { pollIntervalMs: 5, timeoutMs: 30 })
        ).rejects.toMatchObject({ code: "TIMEOUT" });
    });

    it("bounds each read by the time left", async () => {
        const signals: AbortSignal[] = [];
        globalThis.fetch = jest.fn((_input: any, init: RequestInit = {}) => new Promise<Response>((_resolve, reject) => {
            // a request that never answers until it is aborted
            signals.push(init.signal as AbortSignal);
            init.signal?.addEventListener("abort", () => reject(new Error("This operation was aborted")));
        })) as unknown as typeof fetch;
        const error = await guardian
            .waitForSponsoredDeployment(ACCOUNT, { pollIntervalMs: 5, timeoutMs: 40 })
            .catch((e) => e);
        expect(error.code).toBe("TIMEOUT");
        expect(error.message).toBe("the sponsored deployment could not be read within 40 ms");
        expect(error.cause.code).toBe("TIMEOUT");
        expect(signals).toHaveLength(1);
        expect(signals[0].aborted).toBe(true);
    });

    it("starts no read once the time is up", async () => {
        const pending = { account: ACCOUNT, chainId: 11155111, status: "pending", attempts: 2, requestedAt: "2026-11-25T10:00:00.000Z" };
        const calls = mockFetch({ body: pending }, { body: { ...pending, status: "deployed" } });
        // the clock: the deadline, the check before the first read, the time left after it, then past the deadline
        const realNow = Date.now.bind(Date);
        const start = realNow();
        const clock = [start, start, start + 10];
        const now = jest.spyOn(Date, "now").mockImplementation(() => clock.shift() ?? realNow() + 1000);
        try {
            const error = await guardian
                .waitForSponsoredDeployment(ACCOUNT, { pollIntervalMs: 1000, timeoutMs: 40 })
                .catch((e) => e);
            expect(error.code).toBe("TIMEOUT");
            expect(error.message).toBe("the sponsored deployment is still pending after 40 ms");
            expect(error.context.attempts).toBe(2);
            expect(calls).toHaveLength(1);
        } finally {
            now.mockRestore();
        }
    });

    it("gives a later read only the time left, its body included", async () => {
        const pending = { account: ACCOUNT, chainId: 11155111, status: "pending", attempts: 1, requestedAt: "2026-11-25T10:00:00.000Z" };
        const starts: number[] = [];
        let abortedAt = 0;
        globalThis.fetch = jest.fn(async (_input: any, init: RequestInit = {}) => {
            starts.push(Date.now());
            if (starts.length === 1) return new Response(JSON.stringify(pending), { status: 200 });
            // the second read answers its headers, and its body only fails on the abort
            const body = new ReadableStream({
                start(controller) {
                    init.signal?.addEventListener("abort", () => {
                        abortedAt = Date.now();
                        controller.error(new Error("This operation was aborted"));
                    });
                },
            });
            return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
        }) as unknown as typeof fetch;
        const error = await guardian
            .waitForSponsoredDeployment(ACCOUNT, { pollIntervalMs: 100, timeoutMs: 200 })
            .catch((e) => e);
        expect(error.code).toBe("TIMEOUT");
        expect(error.message).toBe("the sponsored deployment could not be read within 200 ms");
        expect(starts).toHaveLength(2);
        // aborted at the wait's deadline (about 100 ms after the second read), not 200 ms after it
        expect(abortedAt).toBeGreaterThan(0);
        expect(abortedAt - starts[1]).toBeLessThan(170);
    });

    it("reads without a deadline from getSponsoredDeployment", async () => {
        mockFetch({ body: { account: ACCOUNT, chainId: 11155111, status: "deployed", attempts: 1, requestedAt: "2026-11-25T10:00:00.000Z" } });
        await guardian.getSponsoredDeployment(ACCOUNT);
        expect((globalThis.fetch as jest.Mock).mock.calls[0][1].signal).toBeUndefined();
    });

    it("fails the wait when no deployment was requested", async () => {
        mockFetch({ status: 404, body: { code: 404, message: "No sponsored deployment was requested for this account on this chain" } });
        await expect(guardian.waitForSponsoredDeployment(ACCOUNT)).rejects.toMatchObject({ code: "HTTP_NOT_FOUND" });
    });
});
