# Safe Recovery Service SDK

TypeScript SDK by [Candidelabs](https://candide.dev) for interacting with the [Safe Social Recovery Module](https://github.com/safe-global/safe-modules/tree/main/modules/recovery). Enables guardian-based account recovery, a service guardian that signs after email/SMS verification, and alert subscriptions for recovery events.

Looking for runnable code? Jump to the **[examples →](./examples/README.md)**

## Installation

```bash
npm install safe-recovery-service-sdk
# or
yarn add safe-recovery-service-sdk
```

Version 1.0 needs Node.js 20+ and a Safe Recovery Service with recovery-module support ([candidelabs/safe-recovery-service#20](https://github.com/candidelabs/safe-recovery-service/pull/20)) or later. Upgrading from 0.x? See the breaking changes in the [changelog](./CHANGELOG.md).

## Overview

The SDK exposes four main classes:

| Class | Purpose |
|---|---|
| `RecoveryByGuardian` | Manage recovery requests with your own guardian keys |
| `RecoveryByServiceGuardian` | Add the service's guardian: register email/SMS channels, recover with OTPs, sponsored deployment |
| `Alerts` | Subscribe to email/SMS notifications for recovery events |
| `TargetVerification` | Verify an email address or phone number once, look up the accounts registered with it |

---

## Service authentication

A service configured with `options.authentication` requires a secret on every request. Pass it to any class (and to `getNetworkConfig`) as `authentication`, with one of:

- `apiKey`: sent as the first path segment (`https://service/<apiKey>/v1/...`).
- `bearerToken`: sent as `Authorization: Bearer <token>`. Prefer it when you can set headers: proxies log URLs, and with them the API key.

```ts
const auth = { authentication: { bearerToken: process.env.RECOVERY_SERVICE_TOKEN! } };

const guardian = new RecoveryByServiceGuardian(serviceUrl, chainId, auth);
const alerts = new Alerts(serviceUrl, chainId, auth);
const recovery = new RecoveryByGuardian(serviceUrl, chainId, moduleAddress, auth);
const verification = new TargetVerification(serviceUrl, auth);
const config = await getNetworkConfig(serviceUrl, chainId, auth);
```

Setting both is refused. Neither secret ever appears in an error's message or context (the key segment reads `:apiKey`).

The secret is sent only to an `https://` service URL, or to `http://` on a loopback host (`localhost`, `127.0.0.0/8`, `[::1]`) for local development; any other URL is refused when the class is built. Verified-target tokens follow the same rule, on each request that carries one. For a service on a private network or behind a VPN you trust, set `allowInsecureTransport: true` next to `authentication`. Requests that carry a secret never follow a redirect.

---

## Recovery modules

A network can serve several recovery modules, v0.1.0 and v0.2.0, and a Safe can have more than one enabled while it moves its guardians. A recovery hash, and every guardian signature over it, is valid on one module only, so each recovery flow is bound to one module:

- `RecoveryByGuardian` sends its module as `moduleAddress` to `create`, `fetchByAddress` and `listByAddress`. The later steps (`sign`, `execute`, `finalize`) use the module saved on the request.
- `requestGuardianSignatureChallenge` and `createAndExecuteRecoveryRequest` take an optional `moduleAddress`. Pass the module the Safe has enabled and holds the guardian on, the same to both.
- `getNetworkConfig(...).modules` lists every module the network serves (`{address, version, recoveryPeriod}`, `recoveryPeriod` in seconds). Its `moduleAddress` is the network's fallback, used when a request names no module. The fallback is deprecated and absent on some networks; there, a request without `moduleAddress` fails with a 400.

| Selector | v0.1.0 (`SocialRecoveryModuleGracePeriodSelector`) | v0.2.0 (`SocialRecoveryModuleV0_2_0GracePeriodSelector`) | Use |
|---|---|---|---|
| `After3Minutes` | `0x949d01d424bE050D09C16025dd007CB59b3A8c66` | `0x4dF6081A82E07A7cD99aEf91C72d12a5138e468B` | Testnets only |
| `After3Days` | `0x38275826E1933303E508433dD5f289315Da2541c` | `0x00480F5ecC008995469fA7e12c70Ef3DC9FEe7fD` | Production |
| `After7Days` | `0x088f6cfD8BB1dDb1BB069CCb3fc1A98927D233f2` | `0xEaC444E2F28469E641215F129874Aff8294cAfE0` | Production |
| `After14Days` | `0x9BacD92F4687Db306D7ded5d4513a51EA05df25b` | `0x4d92D03a47468d9FC62495d85E3F205b4616FC5c` | Production |

The grace period is the window during which the original owner can cancel an unauthorized recovery before it finalizes. `getRecoveryModuleInfo(address)` and `SUPPORTED_RECOVERY_MODULES` give each module's version and grace period.

The service checks, when a flow starts, that the account is a deployed Safe, that the module is enabled on it and holds its guardians, and that no new owner is the zero address, `0x…0001`, the Safe itself or one of its guardians.

---

## RecoveryByGuardian

Use this when you control your own guardian wallets. Guardians sign recovery requests off-chain; the service handles on-chain execution.

```ts
import {
    RecoveryByGuardian,
    SocialRecoveryModuleV0_2_0GracePeriodSelector,
} from "safe-recovery-service-sdk";

const recoveryService = new RecoveryByGuardian(
    "https://recovery.candide.dev",
    84532n, // Base Sepolia
    SocialRecoveryModuleV0_2_0GracePeriodSelector.After7Days
);

// The hash guardians sign, read from the module on chain (valid on this module only)
const recoveryHash = await recoveryService.getRecoveryHash(nodeUrl, safeAddress, [newOwnerAddress], 1);
const guardian1Signature = await guardian1Account.sign({ hash: recoveryHash });

// Create a recovery request with the first guardian signature
const request = await recoveryService.createRecoveryRequest(
    safeAddress,
    [newOwnerAddress],
    1,               // new threshold
    guardian1Address,
    guardian1Signature
);
// request.emoji — share with other guardians to verify request authenticity

// Collect additional guardian signatures until threshold is met
await recoveryService.submitGuardianSignatureForRecoveryRequest(
    request.id,
    guardian2Address,
    guardian2Signature
);

// Execute, wait grace period, then finalize
await recoveryService.executeRecoveryRequest(request.id);
// ... wait grace period ...
await recoveryService.finalizeRecoveryRequest(request.id);
```

Signing the recovery hash with an EOA is the same as signing the module's EIP-712 typed data. abstractionkit's `getRecoveryRequestEip712Data` builds the v0.1.0 domain, so use `getRecoveryHash` for v0.2.0 modules. An empty signature (`0x`) is accepted on v0.2.0 only, for a contract guardian that approved the hash.

Reads:

- `getRecoveryRequestsForLatestNonce(rpcNode, account, status)` and its `Pending` / `Executed` / `Finalized` variants.
- `getRecoveryRequests(account, nonce)`: one module's requests at a nonce (every module starts each account's nonce at 0).
- `listRecoveryRequests(account, filters)`: nonce and `createdAt` comparisons (`nonce__gte`, `createdAt__lt`, ...), `status`, `executed`, `finalized`, `orderBy`, `order`, `limit` (1 to 50), `offset`.
- `getRecoveryRequestById(id)`: one request with its `moduleAddress` and `recoveryHash`, or `null`.

Recovery requests follow the lifecycle: `PENDING` → `EXECUTED` → `FINALIZED`

---

## RecoveryByServiceGuardian

Use this to add the service's guardian to a Safe and register the email addresses and phone numbers it checks. The service holds one guardian key, never the account: it signs a recovery request once you prove control of the registered channels with one-time codes.

It is meant as one guardian among the owner's others (friends, family, devices), not a replacement for them. A recovery it signs counts toward the module's guardian threshold like any other guardian's, and still waits out the module's grace period, during which the owner can cancel it.

```ts
import { RecoveryByServiceGuardian } from "safe-recovery-service-sdk";
import {
    getSafeMessageEip712Data,
    SAFE_MESSAGE_PRIMARY_TYPE,
    SafeAccountV0_3_0,
} from "abstractionkit";

const guardian = new RecoveryByServiceGuardian(
    "https://recovery.candide.dev",
    84532n
);

// 1. Generate and sign the registration SIWE message (EIP-1271 Safe message format)
const siweMessage = guardian.createRegistrationToEmailRecoverySiweStatementToSign(
    safeAddress,
    "user@example.com"
);
const typedData = getSafeMessageEip712Data(safeAddress, chainId, siweMessage);
const ownerSig = await ownerAccount.signTypedData({
    ...typedData,
    primaryType: SAFE_MESSAGE_PRIMARY_TYPE
});
const signature = SafeAccountV0_3_0.buildSignaturesFromSingerSignaturePairs([
    { signer: ownerAccount.address, signature: ownerSig }
]);

// 2. Register and verify via OTP (metadata is optional)
const challengeId = await guardian.createRegistrationToEmailRecovery(
    safeAddress, "user@example.com", siweMessage, signature,
    { metadata: { label: "Savings" } }
);
await guardian.submitRegistrationChallenge(challengeId, otpCode);

// 3. Trigger recovery on the module the guardian is on — verify identity via OTP on each registered channel
const signatureRequest = await guardian.requestGuardianSignatureChallenge(
    safeAddress, [newOwnerAddress], 1, moduleAddress
);
const result = await guardian.submitGuardianSignatureChallenge(
    signatureRequest.requestId,
    signatureRequest.auths[0].challengeId,
    otpCode
);

// 4. Execute recovery with the guardian signature, on the same module
await guardian.createAndExecuteRecoveryRequest(
    safeAddress,
    [newOwnerAddress],
    1,
    result.guardianAddress,
    result.guardianSignature,
    moduleAddress
);
```

`getRegistrations` lists the registrations; `getRegistrationsWithMetadata` also returns the account's metadata.

---

## Verifying an email address or phone number

`TargetVerification` proves, with one code, that the user controls an email address or phone number, and returns a short-lived `verifiedTargetToken` (10 minutes, usable several times). The token replaces the second code of a registration and of a subscription, and unlocks the account lookup and the sponsored deployment. It never replaces the codes of a recovery.

```ts
import { TargetVerification } from "safe-recovery-service-sdk";

const verification = new TargetVerification(serviceUrl);
const challengeId = await verification.requestEmailVerification("user@example.com");
const { verifiedTargetToken, verifiedTargetTokenExpiresAt } =
    await verification.submitVerification(challengeId, otpCode);

// Register at once: no second code. The SIWE signature is still required, with the usual statement.
const { registrationId, guardianAddress } = await guardian.createRegistrationToRecoveryWithVerifiedTarget(
    safeAddress, "email", "user@example.com", siweMessage, signature, verifiedTargetToken,
    { metadata: { label: "Savings" } }
);

// Subscribe active: no activateSubscription
const { subscriptionId } = await alerts.createSubscriptionWithVerifiedTarget(
    safeAddress, ownerAddress, "email", "user@example.com", alertsSiweMessage, ownerSignature, verifiedTargetToken
);

// The accounts registered with this email address, on every enabled chain
const accounts = await verification.lookupAccounts(verifiedTargetToken);
// [{ account, chainId, registeredAt, metadata: { label: "Savings" } }]
```

The token is a bearer secret: keep it in memory, never in a URL, a log or storage. The SDK never puts it in an error. The service checks the token before the SIWE message, so a refused token (403 `Invalid or expired verifiedTargetToken`) leaves the message's nonce unused. Collect a slow signature first and verify last, so the token is still valid when the request arrives.

`lookupAccounts` reads registrations as stored, with no on-chain check: check the guardian on chain before starting a recovery.

---

## Account metadata

An app can store a small object with an account when it registers it (`metadata` on `createRegistrationTo*Recovery` and `createRegistrationToRecoveryWithVerifiedTarget`), so that a user who lost the owner key can tell their accounts apart in the lookup. It is a flat object of string values, shared by the account's registrations on one chain. `label` is the documented key for the account's name; prefix your app's other keys (`myapp.profileId`).

```ts
const message = guardian.updateAccountMetadataSiweStatementToSign(safeAddress);
// sign `message` as for a registration (EIP-1271), then:
const stored = await guardian.updateAccountMetadata(safeAddress, { label: "Spending" }, message, signature);
```

- A write replaces the app's keys whole; `{}` removes them. A registration without `metadata` keeps the stored object.
- Keys starting with `_` are the service's: refused on writes, returned on reads, kept on writes. Use `getAppAccountMetadata(metadata)` before writing an object back.
- The service enforces the limits (10 entries, 32-character keys, 256-character values with a visible character, 2048 bytes) and answers a 400 that never quotes the value.
- It is deleted with the account's last registration on the chain.
- Treat values as untrusted text and never store a secret in them.

---

## Counterfactual accounts (ERC-6492)

A Safe can register auth methods and subscribe to alerts before it is deployed: wrap the request's signature with ERC-6492. Nothing else changes.

```ts
import { wrapSignatureErc6492 } from "safe-recovery-service-sdk";
import { SafeAccountV0_3_0 } from "abstractionkit";

const [factory, factoryCalldata] = SafeAccountV0_3_0.createFactoryAddressAndData(owners, { threshold });

// Auth (register, registrations, delete, metadata): the inner signature is the Safe signature
const authSignature = wrapSignatureErc6492(factory, factoryCalldata, safeSignature);

// Alerts (subscribe, subscriptions, unsubscribe): the inner signature is the owner's SIWE signature,
// and the deployment data describes the account
const alertsSignature = wrapSignatureErc6492(factory, factoryCalldata, ownerSignature);
```

The service deploys the account in simulation and checks the signature against it; once the account has code, the deployment data is ignored. The recovery endpoints do not accept wrapped signatures. `getNetworkConfig(...).counterfactualAccounts.erc6492` says whether the network accepts them.

### Init data

When `counterfactualAccounts.storeInitData` is `"with-guardian"` or `"always"`, a registration made with a wrapped signature keeps the deployment call as the reserved metadata keys `_factory` / `_factoryData`. The account lookup returns them, so a user who lost the wallet can still deploy the account:

```ts
import { getAccountInitData } from "safe-recovery-service-sdk";

const initData = getAccountInitData(account.metadata); // { factory, factoryData } | undefined
```

Under `"with-guardian"` they are kept only when the deployment itself installs the network's guardian (`getNetworkConfig(...).guardianAddress`) on a configured module. Read `eth_getCode` before using them and ignore them once the account has code; match `factory` against the factories you know.

---

## Sponsored deployment

A user who lost the wallet before the account's first transaction cannot start a recovery: the account has no code, and the new key has no funds to deploy it. When a network sponsors deployments (`getNetworkConfig(...).sponsorships.deployment.enabled`), the service pays for the stored deployment call, for the holder of a `verifiedTargetToken` whose target is registered for the account:

```ts
import { isAccountNotDeployedError, getAccountInitData } from "safe-recovery-service-sdk";

// 1. Verify the email address, then look the account up
const accounts = await verification.lookupAccounts(verifiedTargetToken);
const account = accounts.find((entry) => entry.chainId === 84532 && getAccountInitData(entry.metadata));

// 2. Ask for the deployment and wait for it
const guardian = new RecoveryByServiceGuardian(serviceUrl, 84532n);
let deployment = await guardian.requestSponsoredDeployment(account.account, verifiedTargetToken);
if (deployment.status === "pending") {
    deployment = await guardian.waitForSponsoredDeployment(account.account); // polls getSponsoredDeployment
}

// 3. Recover as for any deployed account
await guardian.requestGuardianSignatureChallenge(account.account, [newOwnerAddress], 1, moduleAddress);
```

- A recovery on an account with no code fails with `details.reason === "account-not-deployed"`; `isAccountNotDeployedError(error)` detects it and `error.details.sponsoredDeployment` says whether the service can deploy it.
- A refused deployment throws with `details.reason`: `sponsorship-disabled`, `not-registered`, `attempts-exhausted`, `no-init-data`, `factory-not-sponsored`, `limit-target`, `limit-total`, `deployment-would-fail`, `no-guardian`, `gas-limit` or `sponsorship-unavailable`.
- `getSponsoredDeployment(account)` returns the state (`pending`, `deployed`, or `failed` with its `failureReason`, `attempts`, `requestedAt`), or `null` when none was requested. It needs no credential. Calling `requestSponsoredDeployment` again after a failure starts the next attempt.
- Choose a factory from `sponsorships.deployment.factories` before registering: init data with another factory is never deployed by the service.

---

## Alerts

Subscribe to email or SMS notifications when recovery events occur on a Safe.

```ts
import { Alerts } from "safe-recovery-service-sdk";

const alerts = new Alerts("https://recovery.candide.dev", 84532n);

// 1. Sign a SIWE message with a plain EOA signMessage (no EIP-712 needed)
const siweMessage = alerts.createEmailSubscriptionSiweStatementToSign(
    safeAddress, ownerAddress, "user@example.com"
);
const signature = await ownerAccount.signMessage({ message: siweMessage });

// 2. Create and activate the subscription
const subscriptionId = await alerts.createEmailSubscription(
    safeAddress, ownerAddress, "user@example.com", siweMessage, signature
);
await alerts.activateSubscription(subscriptionId, otpCode);

// 3. List active subscriptions
const authMessage = alerts.getSubscriptionsSiweStatementToSign(ownerAddress);
const authSig = await ownerAccount.signMessage({ message: authMessage });
const active = await alerts.getActiveSubscriptions(
    safeAddress, ownerAddress, authMessage, authSig
);
```

With a `verifiedTargetToken`, `createSubscriptionWithVerifiedTarget` creates the subscription active (see [Verifying an email address or phone number](#verifying-an-email-address-or-phone-number)).

Alerts are triggered when a recovery request is initiated, executed, or finalized.

---

## SIWE messages

Every `*SiweStatementToSign` method takes optional `siweOptions`. The service accepts a signed message for 5 minutes after it is generated; with an `expirationTime`, until then, but at most 24 hours after it is generated. Set one when the signature takes long to collect, e.g. a Safe whose owners sign over hours:

```ts
const message = guardian.createRegistrationToEmailRecoverySiweStatementToSign(
    safeAddress, "user@example.com",
    { expirationTime: new Date(Date.now() + 12 * 60 * 60 * 1000) }
);
```

An `expirationTime` in the past or more than 24 hours ahead is refused with `SIWE_ERROR`. Each message has its own nonce and can be used once: a request sent again needs a new message.

---

## Error Handling

All methods throw `SafeRecoveryServiceSdkError` on failure:

```ts
import { SafeRecoveryServiceSdkError, isAccountNotDeployedError } from "safe-recovery-service-sdk";

try {
    await recoveryService.createRecoveryRequest(/* ... */);
} catch (error) {
    if (isAccountNotDeployedError(error)) {
        // error.details.sponsoredDeployment: whether requestSponsoredDeployment can deploy it
    } else if (error instanceof SafeRecoveryServiceSdkError) {
        console.error(error.code, error.reason, error.stringify()); // structured output with code, details and context
    }
}
```

- `code`: `SIWE_ERROR`, `BAD_DATA`, `TIMEOUT`, `UNKNOWN_ERROR`, or the HTTP status of a service error: `HTTP_BAD_REQUEST`, `HTTP_UNAUTHORIZED`, `HTTP_FORBIDDEN`, `HTTP_NOT_FOUND`, `HTTP_CONFLICT`, `HTTP_TOO_MANY_REQUESTS`, `HTTP_INTERNAL_ERROR`, `HTTP_BAD_GATEWAY`, `HTTP_SERVICE_UNAVAILABLE`, `HTTP_GATEWAY_TIMEOUT`.
- `details`: the service's machine-readable fields, with `reason`, on the errors a client is expected to act on (`error.reason` is a shortcut). Tell errors apart by `reason`, not by the message.
- `errno`: the HTTP status.

---

## Examples

The [`examples/`](./examples) directory contains three runnable examples that walk through the full flow in order:

| # | Example | What it does |
|---|---|---|
| 01 | [`01-enable-email-sms-recovery`](./examples/01-enable-email-sms-recovery) | Deploy a Safe, register email/SMS with Candide Guardian, add guardian on-chain |
| 02 | [`02-alerts-setup`](./examples/02-alerts-setup) | Subscribe to email/SMS recovery event notifications |
| 03 | [`03-recovery-flow`](./examples/03-recovery-flow) | Trigger a recovery via OTP, wait grace period, finalize |

```bash
cd examples
yarn install
cp .env.example .env
# Fill in .env, then run in order:
yarn dev:enable-email-sms-recovery   # prints OWNER_PRIVATE_KEY + SAFE_ACCOUNT_ADDRESS — copy into .env
yarn dev:alerts-setup
yarn dev:recovery-flow
```

See [`examples/README.md`](./examples/README.md) for full setup instructions.

---

## Development

```bash
yarn install
yarn build      # compile to dist/
yarn test:unit  # unit tests (no service or chain needed)
yarn test       # all tests, including the integration suites (needs a service, a chain and Mailpit, see .env.example)
yarn clean      # remove dist/
```

---

## Links

- [GitHub](https://github.com/candidelabs/safe-recovery-sdk)
- [Candidelabs](https://candide.dev)
- [Safe Documentation](https://docs.safe.global)

## License

MIT
