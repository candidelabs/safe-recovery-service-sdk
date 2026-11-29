# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is the Safe Recovery Service SDK by Candidelabs, a TypeScript SDK for interacting with Safe's social recovery module. The SDK enables account recovery through guardian-based mechanisms, including the service's own guardian (it signs after email/SMS verification), with support for alert subscriptions and SIWE (Sign-In With Ethereum) authentication.

**Naming.** Never call the service's guardian "custodial" (code, docs, tests, comments): the service holds one guardian key, never the account, and is meant as one guardian among the owner's others (friends, family, devices), so a recovery it signs still waits out the grace period and the owner can cancel it. Say "the guardian", or "the service's guardian" where other guardians are in play (as next to `RecoveryByGuardian`), as the guardian service does (`../safe-recovery-guardian/CLAUDE.md`). The wire names stay: `/v1/auth/signature/*` answers `signer` / `signature`, which `submitGuardianSignatureChallenge` returns as `guardianAddress` / `guardianSignature`. The one place the 0.x names appear is the migration table in `CHANGELOG.md`.

**Versioning.** `CHANGELOG.md` has one section per release, with its breaking changes first. 1.0.0 is the first version for the service's recovery modules ([candidelabs/safe-recovery-service#20](https://github.com/candidelabs/safe-recovery-service/pull/20)) and later; `RecoveryByGuardian` always sends `moduleAddress`, which older services refuse. `examples/package.json` pins the SDK's own version: bump it with each release, and run `yarn install` in `examples/` once the release is published to refresh `examples/yarn.lock`. Before that, try the examples against the local build with `yarn add safe-recovery-service-sdk@link:..` in `examples/` (after `yarn build`), without committing that change.

## Commands

### Build and Development
- **Build**: `yarn build` - Compiles TypeScript to JavaScript using microbundle, outputs to `dist/`
- **Clean**: `yarn clean` - Removes the `dist/` directory
- **Test**: `yarn test` - Runs all Jest tests with verbose output (the integration suites need a live service, a chain and Mailpit)
- **Unit tests**: `yarn test:unit` - Runs `test/unit/` (mocked `fetch`) and `test/siwe.test.ts`; no service or chain needed

### Package Management
- Uses Yarn as the package manager
- Main dependencies: `abstractionkit`, `ethers` (v6); requests use the global `fetch` (Node >= 20)
- Dev dependencies include TypeScript, Jest, and microbundle

## Architecture and Core Components

### Main Services

1. **RecoveryByGuardian** (`src/recoveryByGuardian.ts`)
   - Handles recovery requests through guardian signatures, bound to the recovery module given to the constructor (v0.1.0 or v0.2.0), sent as `moduleAddress`
   - Supports different grace periods (3 minutes, 3 days, 7 days, 14 days)
   - Manages recovery request lifecycle: PENDING → EXECUTED → FINALIZED
   - Key methods: `createRecoveryRequest()`, `getRecoveryRequestsForLatestNonce()`, `listRecoveryRequests()`, `getRecoveryRequestById()`, `getRecoveryHash()`

2. **RecoveryByServiceGuardian** (`src/recoveryByServiceGuardian.ts`)
   - Manages the service's guardian: the channels it checks and the recoveries it signs
   - Handles registration/authentication via multiple channels (email, SMS), with optional account metadata, or at once with a verified-target token
   - Uses SIWE for secure authentication
   - Sponsored deployment of an account that registered before it was deployed
   - Key methods: `getRegistrations()`, `getRegistrationsWithMetadata()`, `createRegistrationToRecoveryWithVerifiedTarget()`, `updateAccountMetadata()`, `requestGuardianSignatureChallenge()` (optional `moduleAddress`), `createAndExecuteRecoveryRequest()` (optional `moduleAddress`), `requestSponsoredDeployment()`, `getSponsoredDeployment()`, `waitForSponsoredDeployment()`

3. **Alerts** (`src/alerts.ts`)
   - Manages alert subscriptions for recovery events
   - Supports email and SMS notifications
   - Uses off-chain EOA signatures (plain `signMessage()` on a SIWE message) for authentication
   - Key methods: `createEmailSubscription()`, `createSubscriptionWithVerifiedTarget()`, `activateSubscription()`, `getActiveSubscriptions()`

4. **TargetVerification** (`src/targetVerification.ts`)
   - Verifies an email address or phone number once (`/v1/auth/verification/*`) for a `verifiedTargetToken` (10 minutes, a bearer secret)
   - Looks up the accounts registered with the target (`lookupAccounts()`, every enabled chain)
   - Key methods: `requestVerification()`, `submitVerification()`, `lookupAccounts()`

### Utility Components

- **Error Handling** (`src/errors.ts`): Custom `SafeRecoveryServiceSdkError` class with structured error codes, the service's `details` (`reason`), and `isAccountNotDeployedError()`
- **Utils** (`src/utils.ts`): `ServiceClient` (URLs, authentication headers, redacted error contexts), `sendHttpRequest`, `getNetworkConfig` and the `NetworkConfig` type, the v0.1.0 / v0.2.0 module tables
- **SIWE** (`src/siwe.ts`): message generation, with optional `expirationTime` (at most 24 hours ahead)
- **ERC-6492** (`src/erc6492.ts`): `wrapSignatureErc6492()` for accounts that are not deployed yet
- **Account metadata** (`src/accountMetadata.ts`): `getAppAccountMetadata()` (strips the service's `_` keys), `getAccountInitData()` (`_factory` / `_factoryData`)
- **Social Recovery Module Variants**: `SocialRecoveryModuleGracePeriodSelector` (v0.1.0) and `SocialRecoveryModuleV0_2_0GracePeriodSelector` (v0.2.0), `SUPPORTED_RECOVERY_MODULES`

### Network Configuration

`getNetworkConfig()` returns, per network:
- `modules`: every module requests can name (`{address, version, recoveryPeriod}`); `moduleAddress` is the deprecated fallback, absent on networks without one
- `guardianAddress` and `counterfactualAccounts` (`erc6492`, `storeInitData`)
- Sponsorship settings for execution, finalization and deployment (`sponsorships.deployment.factories`)
- Configurable alert channels per network

## Key Patterns

### Authentication Patterns

Two distinct signature patterns are used across the SDK:

**Off-chain EOA signature** (used by `Alerts`):
- Plain `signMessage()` on a SIWE statement string
- Simpler — no EIP-712 envelope needed
- Used by: `createEmailSubscription()`, `createSubscription()`, `getActiveSubscriptions()`

**EIP-1271 contract signature** (used by `RecoveryByServiceGuardian`):
- The Safe contract validates off-chain messages via its own EIP-712-based scheme
- Flow: `getSafeMessageEip712Data()` → `signTypedData()` → `buildSignaturesFromSingerSignaturePairs()`
- Required because the service verifies the signature against the Safe contract (not just the EOA)
- Used by: `createRegistrationToEmailRecovery()`, `createRegistrationToSmsRecovery()`, `getRegistrations()`, `updateAccountMetadata()`, `deleteRegistration()`

Both accept an ERC-6492-wrapped signature (`wrapSignatureErc6492()`) for an account that is not deployed yet; on the alerts endpoints the deployment data describes the account, not the signer. The recovery endpoints never accept one.

**Verified-target token** (`TargetVerification`): one OTP proves control of an email address or phone number; the token replaces the second code of a registration or subscription and unlocks the account lookup and the sponsored deployment. It never appears in an error: `sendHttpRequest` redacts `verifiedTargetToken`, the `Authorization` header and the API key segment from error contexts.

**Service authentication** (`options.authentication` on the service): every class takes `authentication: {apiKey}` (path segment) or `{bearerToken}` (header), never both, through `ServiceClient`. It goes only to an `https://` endpoint, or `http://` on loopback, unless `allowInsecureTransport` is set, like verified-target tokens (`request(..., { secret: true })`); requests that carry either never follow a redirect, and transport errors kept as causes have the credentials redacted.

### Recovery Process
0. Pick the recovery module the Safe has enabled and holds its guardians on (`getNetworkConfig().modules`); every flow is bound to it
1. Create recovery request with new owners/threshold
2. Collect required guardian signatures
3. Execute recovery (optionally sponsored)
4. Wait for grace period (security window for original owner to cancel)
5. Finalize recovery (optionally sponsored)

### Error Handling
- All service methods throw `SafeRecoveryServiceSdkError` with structured error codes
- Common error codes: `SIWE_ERROR`, `BAD_DATA`, `TIMEOUT`, `UNKNOWN_ERROR`, and `HTTP_*` for the service's HTTP status (`HTTP_BAD_REQUEST`, `HTTP_FORBIDDEN`, `HTTP_CONFLICT`, ...)
- `details` carries the service's machine-readable fields; branch on `details.reason` (`error.reason`), e.g. `account-not-deployed` or the sponsored deployment's refusals, never on the message
- Errors include context for debugging, with secrets redacted

## Examples Overview

| # | Directory | Purpose | Prerequisites |
|---|---|---|---|
| 01 | `01-enable-email-sms-recovery/` | Deploy Safe, register email/SMS, add guardian on-chain | No prior setup — generates `OWNER_PRIVATE_KEY` automatically |
| 02 | `02-alerts-setup/` | Subscribe email/SMS to recovery event notifications | Example 01 complete; `SAFE_ACCOUNT_ADDRESS` in `.env` |
| 03 | `03-recovery-flow/` | Trigger, wait grace period, finalize recovery | Example 01 complete; `SAFE_ACCOUNT_ADDRESS` in `.env` |

### Developer Flow (ASCII)

```
Setup (Example 01):                    Recovery (Example 03):
  Deploy Safe                            requestGuardianSignatureChallenge()
      ↓                                           ↓
  Register email/SMS (OTP verify)        Verify channels via OTP
      ↓                                           ↓
  Add guardian on-chain                  createAndExecuteRecoveryRequest()
      ↓                                           ↓
  [Example 02] Set up alerts             Wait grace period → finalizeRecoveryRequest()
                                                  ↓
                                         Verify new owners on-chain
```

### Running Examples

```bash
cd examples
yarn install
cp .env.example .env
# Fill in CHAIN_ID, RECOVERY_SERVICE_URL, NODE_URL, BUNDLER_URL, PAYMASTER_URL,
# SPONSORSHIP_POLICY_ID, USER_EMAIL (and USER_PHONE for SMS)

# Run in order:
yarn dev:enable-email-sms-recovery   # → generates and prints OWNER_PRIVATE_KEY + SAFE_ACCOUNT_ADDRESS; copy both into .env
yarn dev:alerts-setup
yarn dev:recovery-flow
```

### Environment Variables Reference

| Variable | Example 01 | Example 02 | Example 03 | Description |
|---|---|---|---|---|
| `CHAIN_ID` | required | required | required | Network chain ID |
| `RECOVERY_SERVICE_URL` | required | required | required | Candide Recovery Service URL |
| `NODE_URL` | required | — | required | RPC node URL |
| `BUNDLER_URL` | required | — | — | ERC-4337 bundler URL |
| `PAYMASTER_URL` | required | — | — | Paymaster URL |
| `SPONSORSHIP_POLICY_ID` | required | — | — | Gas sponsorship policy |
| `OWNER_PRIVATE_KEY` | optional (auto-generated) | required | — | Safe owner private key |
| `SAFE_ACCOUNT_ADDRESS` | — | required | required | From Example 01 output |
| `USER_EMAIL` | required | required | — | Email for recovery channels/alerts |
| `USER_PHONE` | optional (SMS only) | optional (SMS only) | — | Phone number for SMS |

## Key Types Quick Reference

| Type | Location | Description |
|---|---|---|
| `RecoveryByGuardianRequest` | `src/recoveryByGuardian.ts` | Recovery request with status, emoji, execute/finalize data |
| `Registration` | `src/recoveryByServiceGuardian.ts` | A registered recovery channel (email or SMS) |
| `SignatureRequest` | `src/recoveryByServiceGuardian.ts` | A request for the guardian's signature, with its OTP challenges (auth list) |
| `AlertsSubscription` | `src/alerts.ts` | An active alert subscription (channel, target, id) |
| `NetworkConfig` | `src/utils.ts` | `getNetworkConfig()` answer: modules, guardian, counterfactual accounts, sponsorships |
| `VerifiedTarget` / `RegisteredAccount` | `src/targetVerification.ts` | A verified-target token; an account found by the lookup (with metadata) |
| `AccountMetadata` | `src/accountMetadata.ts` | String-to-string object per account and chain; `_` keys are the service's |
| `SponsoredDeployment` / `SponsoredDeploymentState` | `src/recoveryByServiceGuardian.ts` | The answer and the recorded state of a sponsored deployment |

## Testing

- Uses Jest with TypeScript support
- `test/unit/`: unit tests with a mocked `fetch` (`test/unit/mockFetch.ts`), covering request shapes, authentication, error details and redaction, module binding, verification, metadata, sponsored deployment, ERC-6492 and SIWE options. Run with `yarn test:unit`
- `test/*.test.ts` (except `siwe.test.ts`): integration suites against a live service, a chain (bundler, paymaster) and Mailpit on `localhost:8025`, configured from `.env`
- Run everything with `yarn test`
