import { mockFetch, restoreFetch, SERVICE, TOKEN, ACCOUNT, OWNER } from "./mockFetch";
import { TargetVerification } from "../../src/targetVerification";
import { RecoveryByServiceGuardian } from "../../src/recoveryByServiceGuardian";
import { Alerts } from "../../src/alerts";
import { SafeRecoveryServiceSdkError } from "../../src/errors";

afterEach(restoreFetch);

describe("TargetVerification", () => {
    const verification = new TargetVerification(SERVICE);

    it("requests a code and submits it for a token", async () => {
        const calls = mockFetch(
            { body: { challengeId: "c1" } },
            { body: { verifiedTargetToken: TOKEN, verifiedTargetTokenExpiresAt: "2026-11-19T12:10:00.000Z" } },
        );
        expect(await verification.requestEmailVerification("user@example.com")).toBe("c1");
        expect(calls[0].body).toEqual({ channel: "email", target: "user@example.com" });

        const verified = await verification.submitVerification("c1", "123456");
        expect(calls[1].url).toBe(`${SERVICE}/v1/auth/verification/submit`);
        expect(calls[1].body).toEqual({ challengeId: "c1", challenge: "123456" });
        expect(verified).toEqual({
            verifiedTargetToken: TOKEN,
            verifiedTargetTokenExpiresAt: "2026-11-19T12:10:00.000Z",
        });
    });

    it("looks up the accounts registered with the target", async () => {
        const accounts = [
            { account: ACCOUNT, chainId: 11155111, registeredAt: "2026-11-20T10:00:00.000Z", metadata: { label: "Savings" } },
        ];
        const calls = mockFetch({ body: { accounts } });
        expect(await verification.lookupAccounts(TOKEN)).toEqual(accounts);
        expect(calls[0].method).toBe("POST");
        expect(calls[0].url).toBe(`${SERVICE}/v1/auth/accounts`);
        expect(calls[0].body).toEqual({ verifiedTargetToken: TOKEN });
    });

    it("refuses a malformed token without a request, and without quoting it", async () => {
        const calls = mockFetch();
        const error = await verification.lookupAccounts("not-a-token").catch((e) => e);
        expect(error).toBeInstanceOf(SafeRecoveryServiceSdkError);
        expect(error.code).toBe("BAD_DATA");
        expect(error.message).not.toContain("not-a-token");
        expect(calls).toHaveLength(0);
    });

    it("rejects a lookup answer of the wrong shape", async () => {
        mockFetch({ body: { accounts: [{ account: ACCOUNT }] } });
        await expect(verification.lookupAccounts(TOKEN)).rejects.toMatchObject({ code: "BAD_DATA" });
    });
});

describe("registering and subscribing with a verified-target token", () => {
    it("registers at once, with metadata", async () => {
        const guardian = new RecoveryByServiceGuardian(SERVICE, 11155111n);
        const calls = mockFetch({ body: { registrationId: "reg1", guardianAddress: "0xguardian" } });
        const result = await guardian.createRegistrationToRecoveryWithVerifiedTarget(
            ACCOUNT, "email", "user@example.com", "siwe", "0xsig", TOKEN, { metadata: { label: "Savings" } }
        );
        expect(result).toEqual({ registrationId: "reg1", guardianAddress: "0xguardian" });
        expect(calls[0].url).toBe(`${SERVICE}/v1/auth/register`);
        expect(calls[0].body).toEqual({
            account: ACCOUNT,
            chainId: 11155111,
            channel: "email",
            target: "user@example.com",
            message: "siwe",
            signature: "0xsig",
            verifiedTargetToken: TOKEN,
            metadata: { label: "Savings" },
        });
    });

    it("keeps the code path, with optional metadata", async () => {
        const guardian = new RecoveryByServiceGuardian(SERVICE, 1n);
        const calls = mockFetch({ body: { challengeId: "c1" } }, { body: { challengeId: "c2" } });
        expect(await guardian.createRegistrationToSmsRecovery(ACCOUNT, "+15555550123", "siwe", "0xsig")).toBe("c1");
        expect("metadata" in calls[0].body).toBe(false);
        expect("verifiedTargetToken" in calls[0].body).toBe(false);
        await guardian.createRegistrationToEmailRecovery(ACCOUNT, "user@example.com", "siwe", "0xsig", { metadata: {} });
        expect(calls[1].body.metadata).toEqual({});
    });

    it("subscribes active", async () => {
        const alerts = new Alerts(SERVICE, 11155111n);
        const calls = mockFetch({ body: { subscriptionId: "sub1", active: true } });
        const result = await alerts.createSubscriptionWithVerifiedTarget(
            ACCOUNT, OWNER, "sms", "+15555550123", "siwe", "0xsig", TOKEN
        );
        expect(result).toEqual({ subscriptionId: "sub1", active: true });
        expect(calls[0].url).toBe(`${SERVICE}/v1/alerts/subscribe`);
        expect(calls[0].body.verifiedTargetToken).toBe(TOKEN);
        expect(calls[0].body.owner).toBe(OWNER);
    });
});
