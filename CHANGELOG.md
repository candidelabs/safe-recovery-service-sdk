# Changelog

## 1.0.0

Supports the Safe Recovery Service features of [candidelabs/safe-recovery-service#20](https://github.com/candidelabs/safe-recovery-service/pull/20) to [#27](https://github.com/candidelabs/safe-recovery-service/pull/27): recovery modules v0.1.0 and v0.2.0, service authentication, ERC-6492 signatures, verified-target tokens, account metadata, init data of undeployed accounts and their sponsored deployment.

### Service compatibility

Requires a service with recovery-module support ([#20](https://github.com/candidelabs/safe-recovery-service/pull/20)) or later. `RecoveryByGuardian` now always sends `moduleAddress`, which older services refuse with 400 `"moduleAddress" is not allowed`. The other new parameters (`metadata`, `verifiedTargetToken`) are only sent when used, and need [#24](https://github.com/candidelabs/safe-recovery-service/pull/24) / [#25](https://github.com/candidelabs/safe-recovery-service/pull/25).

### Breaking changes

**The service's guardian is no longer called custodial.** The service holds one guardian key, never the account, and is one guardian among the owner's others. Only names change; the requests and responses on the wire are the same.

| 0.x | 1.0 |
|---|---|
| `RecoveryByCustodialGuardian` | `RecoveryByServiceGuardian` |
| `requestCustodialGuardianSignatureChallenge(account, newOwners, newThreshold)` | `requestGuardianSignatureChallenge(account, newOwners, newThreshold, moduleAddress?)` |
| `submitCustodialGuardianSignatureChallenge(...)` | `submitGuardianSignatureChallenge(...)` |
| its result's `custodianGuardianAddress` / `custodianGuardianSignature` | `guardianAddress` / `guardianSignature` |

JavaScript callers that read the old result fields get `undefined`, not an error: search for them.

**Recoveries are bound to a recovery module.**

- `RecoveryByGuardian` sends its constructor's module as `moduleAddress` to `create`, `fetchByAddress` and `listByAddress`. Reads now return that module's requests only, and a module the network does not serve is refused with a 400.
- `RecoveryByGuardian`'s constructor takes `recoveryModuleAddress: string` (any `SocialRecoveryModuleGracePeriodSelector` or `SocialRecoveryModuleV0_2_0GracePeriodSelector` value, or an address from `getNetworkConfig().modules`), and `recoveryModuleAddress` is typed `string`.
- `createAndExecuteRecoveryRequest` takes an optional `moduleAddress`. Without one it uses the network's fallback module, and throws `BAD_DATA` on a network that has none.

**Types.**

- `RecoveryByGuardianRequest.status` adds `"EXECUTION-IN-PROGRESS"` and `"FINALIZATION-IN-PROGRESS"`, and the request gains `moduleAddress` and `recoveryHash`.
- `NetworkConfig.moduleAddress` is an optional `string` (absent on networks without a fallback module), and the sponsorships' `rateLimit` is optional.

**Errors.**

- A response with an error HTTP status now always throws, also when its body has no `code` (it used to be returned as data). A body that is not JSON throws the `HTTP_*` code of its status. `errno` and the `HTTP_*` code now come from the HTTP status, not the body's `code` (the service sends the same value); a 2xx response with an error body throws `UNKNOWN_ERROR`.
- Error contexts no longer carry signatures, one-time codes, verified-target tokens, the `Authorization` header or the API key. `stringify()` now prints the whole `context` and the new `details` (it used to drop the context's fields).

### Added

- **Recovery modules:** `SocialRecoveryModuleV0_2_0GracePeriodSelector`, `SUPPORTED_RECOVERY_MODULES`, `getRecoveryModuleInfo()`. `RecoveryByGuardian.getRecoveryHash()` (the digest guardians sign, for v0.1.0 and v0.2.0), `listRecoveryRequests()` (filters, order, paging) and `getRecoveryRequestById()`.
- **Service authentication:** every class and `getNetworkConfig` take `authentication: { apiKey }` (sent as the first path segment) or `{ bearerToken }` (sent as `Authorization: Bearer`). It is sent only to an `https://` endpoint, or `http://` on loopback, unless `allowInsecureTransport` is set, and so are verified-target tokens. Requests that carry either never follow a redirect.
- **`getNetworkConfig`** is exported, and `NetworkConfig` gains `modules`, `guardianAddress`, `counterfactualAccounts` and `sponsorships.deployment`.
- **SIWE:** every `*SiweStatementToSign` method takes optional `{ expirationTime, notBefore }`. The service accepts a message for 5 minutes, or until its `expirationTime` but at most 24 hours; `SIWE_MESSAGE_MAX_AGE_MS`, `SIWE_MESSAGE_MAX_LIFETIME_MS`.
- **ERC-6492:** `wrapSignatureErc6492()`, `unwrapSignatureErc6492()`, `isErc6492Signature()`, for accounts that register or subscribe before they are deployed.
- **Verified-target tokens:** `TargetVerification` (`requestVerification`, `requestEmailVerification`, `requestSmsVerification`, `submitVerification`, `lookupAccounts`). `RecoveryByServiceGuardian.createRegistrationToRecoveryWithVerifiedTarget()` registers at once, and `Alerts.createSubscriptionWithVerifiedTarget()` subscribes active.
- **Account metadata:** an optional `metadata` on registrations, `RecoveryByServiceGuardian.updateAccountMetadata()` (and its SIWE statement), `getRegistrationsWithMetadata()`, `getAppAccountMetadata()`.
- **Init data:** `getAccountInitData()` reads the `_factory` / `_factoryData` the service keeps for an account that registered before it was deployed.
- **Sponsored deployment:** `RecoveryByServiceGuardian.requestSponsoredDeployment()`, `getSponsoredDeployment()` and `waitForSponsoredDeployment()`.
- **Error details:** `SafeRecoveryServiceSdkError.details` and `.reason` carry the service's machine-readable `details`; `isAccountNotDeployedError()` detects `account-not-deployed`.
- `yarn test:unit`: unit tests with a mocked `fetch`, no service or chain needed.

### Changed

- The examples use 1.0: the service's guardian under its new names, and the recovery module on every step of a recovery. Example 01 checks that the service serves the module before deploying.
