---
name: integrate-safe-recovery
description: Generate integration code for safe-recovery-service-sdk. Use when a developer wants to add guardian recovery, registration of email/SMS channels with the service's guardian, alert subscriptions, manual guardian recovery, or the lost-wallet flow (account lookup and sponsored deployment) to their Safe account application.
argument-hint: registration|alerts|recovery|manual-recovery|lost-wallet
---

## Step 1 — Identify scenario

Check `$ARGUMENTS`. If it is one of `registration`, `alerts`, `recovery`, `manual-recovery`, or `lost-wallet`, use it directly and skip to Step 2.

Otherwise present this menu and wait for the developer to choose:

```
Which scenario do you want to integrate?
  1. registration    — Register email/SMS channels + add Candide Guardian on-chain
  2. alerts          — Subscribe to recovery event notifications
  3. recovery        — Trigger a recovery via Candide Guardian (OTP-verified)
  4. manual-recovery — Collect your own guardian signatures and run recovery
  5. lost-wallet     — Find a user's accounts by email/phone, deploy an undeployed one, then recover
```

Map the response to the scenario name (`1` → `registration`, `2` → `alerts`, `3` → `recovery`, `4` → `manual-recovery`, `5` → `lost-wallet`).

---

## Step 2 — Explore the developer's project

Before writing any code, read the project to understand the context. Look for:

- **Language**: TypeScript or JavaScript? Check for `tsconfig.json`, `.ts` source files, or `.js` source files.
- **Existing Safe account setup**: Is there already a `SafeAccountV0_3_0` instance? How is it constructed (from env vars, a config object, constructor params)?
- **Config patterns**: Do they use `process.env`, a config module, dependency injection, or something else?
- **Runtime context**: Node.js script, Express/Fastify backend service, browser app, or a test file?
- **Existing imports from `abstractionkit`**: Are any already present? Which ones?
- **Package manager**: `yarn`, `npm`, or `pnpm`?
- **Service authentication**: Does the service require an API key or a bearer token (`options.authentication` on the service)? If so, pass `{ authentication: { apiKey } }` or `{ authentication: { bearerToken } }` to every SDK class and to `getNetworkConfig`, loaded from config, never hard-coded. Prefer the bearer token when the client can set headers. The SDK sends it, and verified-target tokens, only to an `https://` service URL (or `http://` on localhost); for a service reached over `http://` on a private network the app trusts, add `allowInsecureTransport: true`.
- **Recovery module**: Which module does the Safe enable, v0.1.0 (`SocialRecoveryModuleGracePeriodSelector`) or v0.2.0 (`SocialRecoveryModuleV0_2_0GracePeriodSelector`, both exported by `safe-recovery-service-sdk`)? `getNetworkConfig(serviceUrl, chainId).modules` lists the ones the network serves. Every recovery flow must name it.
- **Deployed or not**: Is the Safe deployed before it registers? If not, signatures must be wrapped with `wrapSignatureErc6492(factory, factoryCalldata, signature)` (factory data from `SafeAccountV0_3_0.createFactoryAddressAndData(owners, { threshold })`).

Adapt all generated code to match the project's existing patterns. For example:
- If they use a config object instead of `process.env`, use that pattern.
- If they already have a `SafeAccountV0_3_0` instance, reference it rather than re-constructing it.
- If they are in a browser context, omit `readline` and note that OTP collection must come from a UI input.

---

## Step 3 — Generate integration code

Produce one self-contained code block per scenario. Add inline comments on any non-obvious step. Do not add comments to lines that are self-explanatory.

Never call the service's guardian "custodial" in generated code, names or comments: it holds one guardian key, never the account. Name it the guardian (e.g. `guardianService`), or the service's guardian when the Safe has other guardians too.

### Scenario: `registration`

**What it does**: Registers email and/or SMS channels with the Candide Guardian Service (OTP-verified), then adds the Candide Guardian address on-chain as a guardian of the Safe.

**Key classes**: `RecoveryByServiceGuardian` (from `safe-recovery-service-sdk`), `SocialRecoveryModule`, `getSafeMessageEip712Data`, `SAFE_MESSAGE_PRIMARY_TYPE`, `SafeAccountV0_3_0` (from `abstractionkit`)

**Auth pattern — EIP-1271 contract signature**:
The Candide service verifies the registration signature *against the Safe contract* (not just the EOA), so a plain `signMessage` is not enough. The correct sequence is:
1. Get the SIWE statement string from `createRegistrationToEmailRecoverySiweStatementToSign()` or `createRegistrationToSmsRecoverySiweStatementToSign()`
2. Wrap it in the Safe EIP-712 envelope: `getSafeMessageEip712Data(safeAddress, chainId, siweStatement)`
3. Sign the typed data: `ownerAccount.signTypedData({ domain, types, primaryType: SAFE_MESSAGE_PRIMARY_TYPE, message })`
4. Format as Safe signature: `SafeAccountV0_3_0.buildSignaturesFromSingerSignaturePairs([{ signer, signature }])`
5. Pass the formatted signature to `createRegistrationToEmailRecovery()` / `createRegistrationToSmsRecovery()`

**Canonical method sequence**:
```
guardianService.createRegistrationToEmailRecoverySiweStatementToSign(safeAddress, email)
  → getSafeMessageEip712Data(safeAddress, chainId, siweStatement)
  → ownerAccount.signTypedData(...)
  → SafeAccountV0_3_0.buildSignaturesFromSingerSignaturePairs([...])
  → guardianService.createRegistrationToEmailRecovery(safeAddress, email, siweStatement, signature)
  → [collect OTP]
  → guardianService.submitRegistrationChallenge(challengeId, otpCode)
    → returns { guardianAddress }

// Same pattern for SMS using createRegistrationToSmsRecoverySiweStatementToSign / createRegistrationToSmsRecovery

srm.createAddGuardianWithThresholdMetaTransaction(guardianAddress, threshold)
  → smartAccount.createUserOperation([addGuardianTx], nodeUrl, bundlerUrl)
  → smartAccount.sendUserOperation(userOperation, bundlerUrl)
```

**Options worth offering**:
- `{ metadata: { label: "..." } }` as the last argument of `createRegistrationTo*Recovery()`: a name the account is found by in the account lookup. App keys only; never `_`-prefixed keys, never secrets.
- If the app already verified the target with `TargetVerification` (see `lost-wallet`), `createRegistrationToRecoveryWithVerifiedTarget(safeAddress, channel, target, siweStatement, signature, verifiedTargetToken, { metadata })` registers at once and returns `{ registrationId, guardianAddress }`, with no second OTP. Same SIWE statement.
- Undeployed Safe: wrap `signature` with `wrapSignatureErc6492()`. When `getNetworkConfig().counterfactualAccounts.storeInitData` is not `"never"`, the service keeps the deployment call for the lost-wallet flow.
- Slow multisig signing: pass `{ expirationTime }` (at most 24 hours ahead) to the `*SiweStatementToSign()` call; otherwise the message is accepted for 5 minutes only.

**Reference file**: `examples/01-enable-email-sms-recovery/index.ts`

---

### Scenario: `alerts`

**What it does**: Subscribes email and/or SMS addresses to receive notifications when recovery events (initiated, executed, finalized) occur on a Safe.

**Key class**: `Alerts` (from `safe-recovery-service-sdk`)

**Auth pattern — plain `signMessage` on SIWE string**:
Alerts authentication is EOA-only (no Safe contract involvement), so a simple off-chain signature suffices:
1. Get the SIWE statement from `createEmailSubscriptionSiweStatementToSign()` or `createSubscriptionSiweStatementToSign()`
2. Sign it directly: `ownerAccount.signMessage({ message: siweStatement })`
3. Pass both the statement and signature to `createEmailSubscription()` / `createSubscription()`

**Canonical method sequence**:
```
// Email
alertsService.createEmailSubscriptionSiweStatementToSign(safeAddress, ownerAddress, email)
  → ownerAccount.signMessage({ message: siweStatement })
  → alertsService.createEmailSubscription(safeAddress, ownerAddress, email, siweStatement, signature)
  → [collect OTP]
  → alertsService.activateSubscription(subscriptionId, otpCode)

// SMS
alertsService.createSubscriptionSiweStatementToSign(safeAddress, ownerAddress, "sms", phone)
  → ownerAccount.signMessage({ message: siweStatement })
  → alertsService.createSubscription(safeAddress, ownerAddress, "sms", phone, siweStatement, signature)
  → [collect OTP]
  → alertsService.activateSubscription(subscriptionId, otpCode)

// List existing
alertsService.getSubscriptionsSiweStatementToSign(ownerAddress)
  → ownerAccount.signMessage({ message: siweStatement })
  → alertsService.getActiveSubscriptions(safeAddress, ownerAddress, siweStatement, signature)
```

**With a verified-target token** (from `TargetVerification.submitVerification()` for the same target): `alertsService.createSubscriptionWithVerifiedTarget(safeAddress, ownerAddress, channel, target, siweStatement, signature, verifiedTargetToken)` creates the subscription active, with no `activateSubscription()`.

**Reference file**: `examples/02-alerts-setup/index.ts`

---

### Scenario: `recovery`

**What it does**: Initiates a recovery for a Safe that already has the Candide Guardian registered. The developer specifies new owners/threshold, verifies identity via OTP on each registered channel, and the service handles the guardian signature and on-chain execution.

**Key classes**: `RecoveryByServiceGuardian`, `RecoveryByGuardian` (from `safe-recovery-service-sdk`)

**Auth pattern — OTP challenge flow** (no signing by the app's EOA):
1. `requestGuardianSignatureChallenge(safeAddress, newOwners, threshold, moduleAddress)` — returns `{ requestId, auths: [{ challengeId, channel, target }] }`
2. For each auth: `submitGuardianSignatureChallenge(requestId, challengeId, otpCode)` — returns `{ success, guardianAddress, guardianSignature }` on the last verification
3. `createAndExecuteRecoveryRequest(safeAddress, newOwners, threshold, guardianAddress, guardianSignature, moduleAddress)` — returns recovery request with `{ id, status }`. Use the same `moduleAddress` as step 1: the guardian signed that module's recovery hash.
4. Wait for grace period
5. `finalizeRecoveryRequest(requestId)` — completes ownership transfer

**Canonical method sequence**:
```
guardianService.requestGuardianSignatureChallenge(safeAddress, newOwners, newThreshold, moduleAddress)
  → for each auth: guardianService.submitGuardianSignatureChallenge(requestId, challengeId, otpCode)
    → last auth returns { guardianAddress, guardianSignature }
  → guardianService.createAndExecuteRecoveryRequest(safeAddress, newOwners, newThreshold, guardianAddress, guardianSignature, moduleAddress)
    → returns { id, status: "EXECUTED" }
  → [wait grace period]
  → recoveryService.finalizeRecoveryRequest(recoveryRequest.id)
  → smartAccount.getOwners(nodeUrl)  // verify
```

**Note on `moduleAddress`**: omitting it falls back to the network's fallback module, which is deprecated and absent on some networks (the request then fails with a 400). Always pass it.

**Note on `RecoveryByGuardian` constructor**: requires `(serviceUrl, chainId, moduleAddress, { authentication }?)` where `moduleAddress` is a `SocialRecoveryModuleGracePeriodSelector` (v0.1.0) or `SocialRecoveryModuleV0_2_0GracePeriodSelector` (v0.2.0) value — it must match the module the Safe enabled and holds its guardians on.

**Not deployed**: an account with no code fails with `details.reason === "account-not-deployed"`. Catch it with `isAccountNotDeployedError(error)`; when `error.details.sponsoredDeployment` is `true`, continue with the `lost-wallet` scenario.

**Reference file**: `examples/03-recovery-flow/index.ts`

---

### Scenario: `manual-recovery`

**What it does**: Collects EIP-712 guardian signatures from EOA guardian wallets that the developer controls, then submits them to the recovery service and finalizes.

**Key class**: `RecoveryByGuardian` (from `safe-recovery-service-sdk`), `SocialRecoveryModule` (from `abstractionkit`)

**Auth pattern — EIP-712 `signTypedData` with `EXECUTE_RECOVERY_PRIMARY_TYPE`**:
1. `srm.getRecoveryRequestEip712Data(nodeUrl, chainId, safeAddress, newOwners, threshold)` — returns typed data to sign
2. Each guardian: `guardianAccount.signTypedData({ primaryType: EXECUTE_RECOVERY_PRIMARY_TYPE, ...eip712Data })`

For a **v0.2.0 module**, abstractionkit's `getRecoveryRequestEip712Data` builds the wrong domain version: read the digest with `recoveryService.getRecoveryHash(nodeUrl, safeAddress, newOwners, threshold)` and have each EOA guardian sign it directly (`guardianAccount.sign({ hash })` in viem). This works for v0.1.0 too.
3. First guardian creates the request: `recoveryService.createRecoveryRequest(safeAddress, newOwners, threshold, guardian1Address, sig1)`
   - Note the `request.emoji` field — all guardians should verify it matches via a secure out-of-band channel before signing
4. Additional guardians: `recoveryService.submitGuardianSignatureForRecoveryRequest(requestId, guardianNAddress, sigN)`
5. Once threshold met: `recoveryService.executeRecoveryRequest(requestId)`
6. Wait grace period, then: `recoveryService.finalizeRecoveryRequest(requestId)`

**Canonical method sequence**:
```
srm.getRecoveryRequestEip712Data(nodeUrl, chainId, safeAddress, newOwners, threshold)
  → guardian1Account.signTypedData({ primaryType: EXECUTE_RECOVERY_PRIMARY_TYPE, ...eip712Data })
  → recoveryService.createRecoveryRequest(safeAddress, newOwners, threshold, guardian1.address, sig1)
    → returns { id, emoji, status: "PENDING" }
  // Guardian 2..N verify the emoji matches, then sign and submit:
  → guardian2Account.signTypedData({ primaryType: EXECUTE_RECOVERY_PRIMARY_TYPE, ...eip712Data })
  → recoveryService.submitGuardianSignatureForRecoveryRequest(requestId, guardian2.address, sig2)
  → recoveryService.executeRecoveryRequest(requestId)
  → [wait grace period]
  → recoveryService.finalizeRecoveryRequest(requestId)
  → smartAccount.getOwners(nodeUrl)  // verify
```

**Query helpers** (useful for dashboards / monitoring), all on the instance's module:
- `recoveryService.getRecoveryRequestsForLatestNonce(nodeUrl, safeAddress, status)` — requests for the current nonce
- `recoveryService.getPendingRecoveryRequestsForLatestNonce(nodeUrl, safeAddress)` — only PENDING requests
- `recoveryService.listRecoveryRequests(safeAddress, { status, executed, nonce__gte, orderBy, limit, ... })` — filtered, paged list
- `recoveryService.getRecoveryRequestById(id)` — one request with its `moduleAddress` and `recoveryHash`, or `null`

**Reference file**: comment block at the bottom of `examples/03-recovery-flow/index.ts`

---

### Scenario: `lost-wallet`

**What it does**: For a user who lost the owner key (and maybe the Safe address): verifies their email/phone once, lists the accounts registered with it, has the service deploy an account that registered before it was deployed, then runs the `recovery` scenario.

**Key classes**: `TargetVerification`, `RecoveryByServiceGuardian`, helpers `getAccountInitData`, `isAccountNotDeployedError` (from `safe-recovery-service-sdk`)

**Auth pattern — verified-target token** (no wallet signature): one OTP yields a `verifiedTargetToken`, valid 10 minutes and reusable until then. It is a bearer secret: keep it in memory only, never in a URL, a log, or storage.

**Canonical method sequence**:
```
verification.requestEmailVerification(email)            // or requestSmsVerification(phone)
  → [collect OTP]
  → verification.submitVerification(challengeId, otpCode)
    → returns { verifiedTargetToken, verifiedTargetTokenExpiresAt }
  → verification.lookupAccounts(verifiedTargetToken)
    → returns [{ account, chainId, registeredAt, metadata }]   // show metadata.label as plain text
  // for the chosen account, if eth_getCode is empty and getAccountInitData(metadata) is defined:
  → guardianService.requestSponsoredDeployment(account, verifiedTargetToken)
    → { status: "pending" | "deployed" }
  → guardianService.waitForSponsoredDeployment(account)   // polls getSponsoredDeployment
  // then the `recovery` scenario, with the module the account enables
```

**Checks to generate**: `getNetworkConfig().sponsorships.deployment.enabled` and its `factories` (the init data's factory must be listed). Branch on `error.reason` for refusals (`no-init-data`, `factory-not-sponsored`, `limit-target`, `limit-total`, `attempts-exhausted`, ...), never on the message.

---

## Step 4 — Output format

After reading the project and selecting the scenario, produce:

1. **A single fenced code block** with the complete integration snippet, adapted to the project's language and existing patterns.

2. **Required config values** — a short bullet list of every variable or value the developer must supply (e.g. `serviceUrl`, `chainId`, `safeAddress`, `ownerPrivateKey`), with a one-line note on where each comes from.

3. **Auth pattern note** — one or two sentences explaining which signature scheme is used and why, so the developer understands the choice:
   - EIP-1271 (`getSafeMessageEip712Data` → `signTypedData` → `buildSignaturesFromSingerSignaturePairs`): required when the Candide service verifies the signature against the Safe contract.
   - Plain `signMessage`: sufficient when only the EOA identity needs to be proven (alerts), not the Safe contract.
   - EIP-712 `signTypedData` with `EXECUTE_RECOVERY_PRIMARY_TYPE`: required when submitting guardian signatures for an on-chain recovery module call.
   - OTP challenge flow: used by the `recovery` scenario — no app-side signing, the service's guardian signs after OTP verification. It is one guardian among the owner's others, and its recovery still waits out the grace period, so the owner can cancel it.
   - Verified-target token: one OTP proves control of an email/phone; used by the lookup, the sponsored deployment, and registrations/subscriptions that skip their second OTP.
   - ERC-6492 wrapping: added on top of the EIP-1271 or `signMessage` signature when the Safe is not deployed yet.
