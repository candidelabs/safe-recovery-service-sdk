import { SiweMessage } from "siwe";
import { AbiCoder, concat, getAddress, hexlify } from "ethers";
import {
    ERC6492_MAGIC_SUFFIX,
    isErc6492Signature,
    unwrapSignatureErc6492,
    wrapSignatureErc6492,
} from "../../src/erc6492";
import { generateSIWEMessage, SIWE_MESSAGE_MAX_LIFETIME_MS } from "../../src/siwe";
import { SafeRecoveryServiceSdkError } from "../../src/errors";

const FACTORY = "0x4e1dcf7ad4e460cfd30791ccc4f9c8a4f820ec67";
const CALLDATA = "0x1688f0b9" + "00".repeat(64);
const SIGNATURE = "0x" + "11".repeat(65);

describe("ERC-6492", () => {
    it("wraps as abi.encode(factory, calldata, signature) followed by the magic suffix", () => {
        const wrapped = wrapSignatureErc6492(FACTORY, CALLDATA, SIGNATURE);
        const expected = hexlify(concat([
            AbiCoder.defaultAbiCoder().encode(["address", "bytes", "bytes"], [getAddress(FACTORY), CALLDATA, SIGNATURE]),
            ERC6492_MAGIC_SUFFIX,
        ]));
        expect(wrapped).toBe(expected);
        expect(isErc6492Signature(wrapped)).toBe(true);
        expect(isErc6492Signature(SIGNATURE)).toBe(false);
    });

    it("round-trips through unwrap", () => {
        const wrapped = wrapSignatureErc6492(FACTORY, CALLDATA, SIGNATURE);
        expect(unwrapSignatureErc6492(wrapped)).toEqual({
            factory: getAddress(FACTORY),
            factoryCalldata: CALLDATA,
            signature: SIGNATURE,
        });
        expect(unwrapSignatureErc6492(SIGNATURE)).toBeUndefined();
    });

    it("refuses to wrap twice, or input that is not hex", () => {
        const wrapped = wrapSignatureErc6492(FACTORY, CALLDATA, SIGNATURE);
        expect(() => wrapSignatureErc6492(FACTORY, CALLDATA, wrapped)).toThrow(SafeRecoveryServiceSdkError);
        expect(() => wrapSignatureErc6492(FACTORY, "nothex", SIGNATURE)).toThrow("hex");
        expect(() => wrapSignatureErc6492("0x1234", CALLDATA, SIGNATURE)).toThrow(SafeRecoveryServiceSdkError);
    });

    it("rejects a malformed wrapper", () => {
        expect(() => unwrapSignatureErc6492("0x1234" + ERC6492_MAGIC_SUFFIX.slice(2))).toThrow("malformed");
    });

    it("keeps the signature and the init data out of its errors", () => {
        const errorOf = (fn: () => unknown): SafeRecoveryServiceSdkError => {
            try {
                fn();
            } catch (e) {
                return e as SafeRecoveryServiceSdkError;
            }
            throw new Error("did not throw");
        };
        const wrapped = wrapSignatureErc6492(FACTORY, CALLDATA, SIGNATURE);
        const secret = SIGNATURE.slice(2);

        // one nibble too many: the suffix is still there, the hex is not whole bytes
        const oddLength = errorOf(() => unwrapSignatureErc6492("0x0" + wrapped.slice(2)));
        expect(oddLength.code).toBe("BAD_DATA");
        expect(oddLength.message).toContain("malformed");
        expect(oddLength.cause).toBeUndefined();
        expect(oddLength.stringify()).not.toContain(secret);

        // a wrapper whose offsets point past its end
        const truncated = errorOf(() => unwrapSignatureErc6492(
            "0x" + wrapped.slice(2, 2 + 64 * 3) + secret + ERC6492_MAGIC_SUFFIX.slice(2),
        ));
        expect(truncated.message).toBe("malformed ERC-6492 signature");
        expect(truncated.cause).toBeUndefined();
        expect(truncated.stringify()).not.toContain(secret);

        const oddSignature = errorOf(() => wrapSignatureErc6492(FACTORY, CALLDATA, SIGNATURE + "1"));
        expect(oddSignature.message).toContain("whole bytes");
        expect(oddSignature.stringify()).not.toContain(secret);

        const badFactory = errorOf(() => wrapSignatureErc6492("0x4E1DCF7AD4E460CFD30791CCC4F9C8A4F820ec67", CALLDATA, SIGNATURE));
        expect(badFactory.message).toBe("invalid ERC-6492 input: factory must be an address");
        expect(badFactory.stringify()).not.toContain(CALLDATA.slice(2));
    });
});

describe("SIWE expirationTime", () => {
    const ACCOUNT = "0x388c818ca8b9251b393131c08a736a67ccb19297";
    const STATEMENT = "Sign in to Safe Recovery Service";
    const DOMAIN = "service://safe-recovery-service";

    it("adds an Expiration Time the SIWE parser reads", () => {
        const expirationTime = new Date(Date.now() + 12 * 60 * 60 * 1000);
        const msg = generateSIWEMessage(ACCOUNT, STATEMENT, 1n, DOMAIN, DOMAIN, { expirationTime });
        const parsed = new SiweMessage(msg);
        expect(parsed.expirationTime).toBe(expirationTime.toISOString());
        expect(msg.split("\n").pop()).toBe(`Expiration Time: ${expirationTime.toISOString()}`);

        const reference = new SiweMessage({
            version: "1",
            address: getAddress(ACCOUNT),
            domain: DOMAIN,
            uri: DOMAIN,
            statement: STATEMENT,
            chainId: 1,
            nonce: parsed.nonce,
            issuedAt: parsed.issuedAt,
            expirationTime: expirationTime.toISOString(),
        }).prepareMessage();
        expect(msg).toBe(reference);
    });

    it("accepts an ISO string and a notBefore", () => {
        const notBefore = new Date(Date.now() + 60 * 1000).toISOString();
        const expirationTime = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const parsed = new SiweMessage(
            generateSIWEMessage(ACCOUNT, STATEMENT, 1n, DOMAIN, DOMAIN, { expirationTime, notBefore })
        );
        expect(parsed.expirationTime).toBe(expirationTime);
        expect(parsed.notBefore).toBe(notBefore);
    });

    it.each([
        ["more than 24 hours ahead", new Date(Date.now() + SIWE_MESSAGE_MAX_LIFETIME_MS + 60 * 1000)],
        ["in the past", new Date(Date.now() - 1000)],
        ["not a date", "tomorrow"],
    ])("refuses an expirationTime %s", (_label, expirationTime) => {
        expect(() => generateSIWEMessage(ACCOUNT, STATEMENT, 1n, DOMAIN, DOMAIN, { expirationTime }))
            .toThrow(SafeRecoveryServiceSdkError);
    });

    it("keeps the layout without options", () => {
        const msg = generateSIWEMessage(ACCOUNT, STATEMENT, 1n, DOMAIN, DOMAIN);
        expect(msg.split("\n")).toHaveLength(10);
        expect(msg).not.toContain("Expiration Time");
    });
});
