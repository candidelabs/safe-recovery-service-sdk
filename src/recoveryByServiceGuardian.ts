import { fallbackRecoveryModule, getNetworkConfig, ServiceClient, ServiceOptions } from "./utils";
import { generateSIWEMessage, SiweMessageOptions } from "./siwe";
import { SafeRecoveryServiceSdkError, ensureError } from "./errors";
import { RecoveryByGuardianRequest, RecoveryByGuardian } from "./recoveryByGuardian";
import { AccountMetadata } from "./accountMetadata";
import { assertVerifiedTargetToken } from "./targetVerification";

export type Registration = {
    id: string;
    channel: string;
    target: string;
}

/** The registrations of an account on a chain, and the account's metadata there. */
export type RegistrationsWithMetadata = {
    registrations: Registration[];
    /** `{}` when there is none. May hold the service's `_factory` / `_factoryData` (see `getAccountInitData`). */
    metadata: AccountMetadata;
}

export type SignatureRequest = {
    requestId: string;
    requiredVerifications: number;
    auths: {
        challengeId: string;
        channel: string;
        target: string;
    }[];
}

/** Options of a registration request. */
export type RegistrationOptions = {
    /**
     * The account's metadata on this chain (e.g. `{label: "Savings"}`), which
     * replaces the stored one whole (`{}` removes it; the service's reserved keys
     * stay). Left out, the stored metadata is kept. Without a verified-target
     * token it is stored when the code is submitted.
     */
    metadata?: AccountMetadata;
}

export type SponsoredDeploymentStatus = "pending" | "deployed" | "failed";

/** Why an attempt of a sponsored deployment failed. */
export type SponsoredDeploymentFailureReason =
    | "would-revert"
    | "retries-exhausted"
    | "expired"
    | "reverted"
    | "gas-limit-exceeded"
    | "interrupted"
    | "no-code"
    | "unconfirmed";

/** `details.reason` of a refused `requestSponsoredDeployment`. */
export type SponsoredDeploymentRefusalReason =
    | "sponsorship-disabled"
    | "not-registered"
    | "attempts-exhausted"
    | "no-init-data"
    | "factory-not-sponsored"
    | "limit-target"
    | "limit-total"
    | "deployment-would-fail"
    | "no-guardian"
    | "gas-limit"
    | "sponsorship-unavailable";

/** What `requestSponsoredDeployment` answers. */
export type SponsoredDeployment = {
    /** Lower case. */
    account: string;
    chainId: number;
    status: SponsoredDeploymentStatus;
    /** Present when this service's transaction deployed the account. */
    transactionHash?: string;
    failureReason?: SponsoredDeploymentFailureReason | string;
}

/** The recorded state of a sponsored deployment, from `getSponsoredDeployment`. */
export type SponsoredDeploymentState = SponsoredDeployment & {
    /** The number of attempts so far. */
    attempts: number;
    /** ISO 8601. */
    requestedAt: string;
}

const DEFAULT_DEPLOYMENT_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_DEPLOYMENT_POLL_INTERVAL_MS = 5 * 1000;

function isSponsoredDeployment(value: unknown): value is SponsoredDeployment {
    if (typeof value !== "object" || value === null) return false;
    const entry = value as Record<string, unknown>;
    return typeof entry["account"] === "string" &&
        typeof entry["chainId"] === "number" &&
        (entry["status"] === "pending" || entry["status"] === "deployed" || entry["status"] === "failed");
}

function isMetadataObject(value: unknown): value is AccountMetadata {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * RecoveryByServiceGuardian makes the Safe Recovery Service's guardian one of
 * an account's guardians. The service holds one guardian key, never the
 * account, and signs a recovery once the user proves control of the email
 * addresses and phone numbers registered for the account (one-time codes).
 * It is meant as one guardian among the owner's others (friends, family,
 * devices): a recovery it signs still waits out the module's grace period,
 * during which the owner can cancel it.
 *
 * It supports:
 * - Registering and removing recovery methods (email or SMS), with optional account metadata.
 * - Submitting OTP challenges to complete registration, or registering at once
 *   with a verified-target token (see `TargetVerification`).
 * - Requesting and executing account recovery flows, bound to a recovery module.
 * - The sponsored deployment of an account that registered before it was deployed.
 * - Managing SIWE (Sign-In With Ethereum) statements for all flows.
 *
 * @example
 * ```ts
 * const recovery = new RecoveryByServiceGuardian(
 *  "https://service.endpoint",
 *  1n //chainId
 * );
 *
 * // Create a SIWE statement for email registration
 * const siweMessage = recovery.createRegistrationToEmailRecoverySiweStatementToSign(
 *   "0xSafeAccount",
 *   "user@example.com"
 * );
 *
 * // Register an email recovery method
 * const challengeId = await recovery.createRegistrationToEmailRecovery(
 *   "0xSafeAccount",
 *   "user@example.com",
 *   siweMessage,
 *   "0xSignature"
 * );
 * ```
 *
 * @throws {SafeRecoveryServiceSdkError}
 */
export class RecoveryByServiceGuardian {
  readonly serviceEndpoint;
  readonly chainId;
  readonly siweDomain;
  readonly siweUri;
  private readonly client: ServiceClient;
  private readonly serviceOptions: ServiceOptions;

  /**
   * Creates a new RecoveryByServiceGuardian instance.
   * @param serviceEndpoint - Base URL of the recovery service.
   * @param chainId - Blockchain chain ID.
   * @param overrides - Optional overrides for SIWE domain and URI, and the
   *   service's API key or bearer token (`authentication`) if it requires one,
   *   with `allowInsecureTransport` to send it over `http://` to a host other
   *   than loopback (off by default).
   */
  constructor(
      serviceEndpoint: string,
      chainId: bigint,
      overrides: {
        siweDomain?: string,
        siweUri?: string
      } & ServiceOptions = {}
  ) {
      this.serviceEndpoint = serviceEndpoint;
      this.chainId = chainId;
      this.siweDomain = overrides.siweDomain?? "service://safe-recovery-service";
      this.siweUri = overrides.siweUri?? "service://safe-recovery-service";
      this.serviceOptions = {
          authentication: overrides.authentication,
          allowInsecureTransport: overrides.allowInsecureTransport,
      };
      this.client = new ServiceClient(serviceEndpoint, overrides);
  }

  private siweMessage(
      accountAddress: string, statement: string, siweOptions?: SiweMessageOptions
  ): string {
    return generateSIWEMessage(
        accountAddress,
        statement,
        this.chainId,
        this.siweDomain,
        this.siweUri,
        siweOptions
    );
  }

  /**
   * Generates a SIWE statement for retrieving all authentication methods.
   * @param accountAddress - a safe account address.
   * @param siweOptions - Optional `expirationTime` (at most 24 hours ahead) for a signature that takes long to collect.
   * @returns SIWE message string.
   */
  getRegistrationsSiweStatementToSign(
      accountAddress: string, siweOptions?: SiweMessageOptions
  ): string{
    let statement =
        "I request to retrieve all authentication methods currently registered to my account with Safe Recovery Service";
    try {
        return this.siweMessage(accountAddress, statement, siweOptions);
    } catch (err) {
        const error = ensureError(err);

        throw new SafeRecoveryServiceSdkError(
            "SIWE_ERROR",
            error.message,
            {
                cause: error,
                context:{
                    accountAddress,
                    statement,
                    chainId: parseInt(this.chainId.toString()),
                }
            }
        );
    }
  }

  /**
   * Retrieves all registered authentication methods for an account.
   * @param accountAddress - a safe account address.
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature for SIWE
   *   (ERC-6492-wrapped for an account that is not deployed yet).
   * @returns Array of Registration objects.
   */
  async getRegistrations(
      accountAddress: string,
      siweMessage: string,
      eip1271SiweContractSignature: string
  ): Promise<Registration[]> {
    const { registrations } = await this.getRegistrationsWithMetadata(
        accountAddress, siweMessage, eip1271SiweContractSignature
    );
    return registrations;
  }

  /**
   * Retrieves all registered authentication methods for an account, and the
   * account's metadata on this chain. Signed with the statement of
   * `getRegistrationsSiweStatementToSign`.
   * @param accountAddress - a safe account address.
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature for SIWE
   *   (ERC-6492-wrapped for an account that is not deployed yet).
   */
  async getRegistrationsWithMetadata(
      accountAddress: string,
      siweMessage: string,
      eip1271SiweContractSignature: string
  ): Promise<RegistrationsWithMetadata> {
    const path = "/v1/auth/registrations";

    const response = await this.client.request(
        path,
        {
            account: accountAddress,
            chainId: parseInt(this.chainId.toString()),
            message: siweMessage,
            signature: eip1271SiweContractSignature
        },
        "get"
    ) as {registrations: Registration[], metadata?: AccountMetadata};
    const registrations = response["registrations"];

    if (!Array.isArray(registrations)) {
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                context:{
                    response:JSON.stringify(response),
                }
            }
        );
    }
    for(const element of registrations){
        if (
            typeof element !== 'object' || element === null ||
            ! ("id" in element) || ! (typeof element["id"] === 'string') ||
            ! ("channel" in element) || ! (typeof element["channel"] === 'string') ||
            ! ("target" in element) || ! (typeof element["target"] === 'string')
        ){
            throw new SafeRecoveryServiceSdkError(
                "BAD_DATA",
                `${this.client.displayUrl(path)} failed`,
                {
                    context:{
                        response:JSON.stringify(response),
                    }
                }
            );
        }
    }
    // a service older than account metadata answers no metadata
    const metadata = isMetadataObject(response["metadata"]) ? response["metadata"] : {};
    return { registrations, metadata };
  }

  /**
   * Generates a SIWE statement for registering an email recovery method.
   * @param accountAddress - User's account address.
   * @param email - Email to register.
   * @param siweOptions - Optional `expirationTime` (at most 24 hours ahead) for a signature that takes long to collect.
   * @returns SIWE message string.
   */
   createRegistrationToEmailRecoverySiweStatementToSign(
    accountAddress: string,
    email: string,
    siweOptions?: SiweMessageOptions
  ): string{
      return this.createRegistrationToRecoverySiweStatementToSign(
          accountAddress, "email", email, siweOptions
      );
  }

  /**
   * Registers an email recovery method. A code is sent to the email address,
   * to submit with `submitRegistrationChallenge`.
   * @param accountAddress - User's account address.
   * @param email - Email to register.
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature.
   * @param options - Optional account `metadata`.
   * @returns Challenge ID string.
   */
   async createRegistrationToEmailRecovery(
      accountAddress: string,
      email: string,
      siweMessage: string,
      eip1271SiweContractSignature: string,
      options: RegistrationOptions = {}
  ): Promise<string>{
    return await this.createRegistrationToRecovery(
        accountAddress,
        "email",
        email,
        siweMessage,
        eip1271SiweContractSignature,
        options
    )
  }

  /**
   * Generates a SIWE statement for registering an SMS recovery method.
   * @param accountAddress - User's account address.
   * @param phoneNumber - Phone number to register.
   * @param siweOptions - Optional `expirationTime` (at most 24 hours ahead) for a signature that takes long to collect.
   * @returns SIWE message string.
   */
   createRegistrationToSmsRecoverySiweStatementToSign(
    accountAddress: string,
    phoneNumber: string,
    siweOptions?: SiweMessageOptions
  ): string{
      return this.createRegistrationToRecoverySiweStatementToSign(
          accountAddress, "sms", phoneNumber, siweOptions
      );
  }

  /**
   * Registers an SMS recovery method. A code is sent to the phone number, to
   * submit with `submitRegistrationChallenge`.
   * @param accountAddress - User's account address.
   * @param phoneNumber - Phone number to register.
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature.
   * @param options - Optional account `metadata`.
   * @returns Challenge ID string.
   */
  async createRegistrationToSmsRecovery(
      accountAddress: string,
      phoneNumber: string,
      siweMessage: string,
      eip1271SiweContractSignature: string,
      options: RegistrationOptions = {}
  ): Promise<string>{
    return await this.createRegistrationToRecovery(
        accountAddress,
        "sms",
        phoneNumber,
        siweMessage,
        eip1271SiweContractSignature,
        options
    )
  }

  /**
   * Generates a SIWE statement for registering a recovery method. The same
   * statement serves `createRegistrationToRecovery` and
   * `createRegistrationToRecoveryWithVerifiedTarget`.
   * @param accountAddress - User's account address.
   * @param channel - Recovery channel ("sms" or "email").
   * @param channelTarget - Target (email address or phone number).
   * @param siweOptions - Optional `expirationTime` (at most 24 hours ahead) for a signature that takes long to collect.
   * @returns SIWE message string.
   */
  createRegistrationToRecoverySiweStatementToSign(
    accountAddress: string,
    channel: "sms" | "email",
    channelTarget: string,
    siweOptions?: SiweMessageOptions
  ): string{
    let statement =
        "I authorize Safe Recovery Service to sign a recovery request for my account after I authenticate using {{target}} (via {{channel}})";
    statement = statement.replace(
          "{{target}}", channelTarget).replace("{{channel}}", channel);
    return this.siweMessage(accountAddress, statement, siweOptions);
  }

  /**
   * Registers a recovery method. A code is sent to the target, to submit with
   * `submitRegistrationChallenge`.
   * @param accountAddress - User's account address.
   * @param channel - Recovery channel ("sms" or "email").
   * @param channelTarget - Target (email address or phone number).
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature
   *   (ERC-6492-wrapped for an account that is not deployed yet).
   * @param options - Optional account `metadata`, stored when the code is submitted.
   * @returns Challenge ID string.
   */
  async createRegistrationToRecovery(
      accountAddress: string,
      channel: "sms" | "email",
      channelTarget: string,
      siweMessage: string,
      eip1271SiweContractSignature: string,
      options: RegistrationOptions = {}
  ): Promise<string>{
    const path = "/v1/auth/register";
    const response = await this.client.request(
        path,
        {
            account: accountAddress,
            chainId: parseInt(this.chainId.toString()),
            channel,
            target: channelTarget,
            message: siweMessage,
            signature: eip1271SiweContractSignature,
            ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
        }
    );

    if (
        typeof response !== 'object' || response === null ||
        ! ("challengeId" in response) || ! (typeof response["challengeId"] === 'string')
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                cause:ensureError(response),
                context:{
                    account: accountAddress,
                    chainId: parseInt(this.chainId.toString()),
                    channel,
                    channelTarget,
                    message: siweMessage,
                }
            }
        );
    }else{
        return response["challengeId"];
    }
  }

  /**
   * Registers a recovery method with a verified-target token, from
   * `TargetVerification.submitVerification` for the same channel and target:
   * the registration is created at once, with no code sent. The SIWE signature
   * is still required, with the statement of
   * `createRegistrationToRecoverySiweStatementToSign`.
   *
   * The token is checked before the SIWE message, so a refused token (403
   * `Invalid or expired verifiedTargetToken`) leaves the message's nonce unused:
   * it can be sent again with `createRegistrationToRecovery`. A target already
   * registered for the account answers 409, which still stores the init data of
   * an account that is not deployed yet.
   * @param accountAddress - User's account address.
   * @param channel - Recovery channel ("sms" or "email").
   * @param channelTarget - Target (email address or phone number).
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature
   *   (ERC-6492-wrapped for an account that is not deployed yet).
   * @param verifiedTargetToken - The token proving control of the target.
   * @param options - Optional account `metadata`, stored with the registration.
   * @returns Object containing registrationId and guardianAddress.
   */
  async createRegistrationToRecoveryWithVerifiedTarget(
      accountAddress: string,
      channel: "sms" | "email",
      channelTarget: string,
      siweMessage: string,
      eip1271SiweContractSignature: string,
      verifiedTargetToken: string,
      options: RegistrationOptions = {}
  ): Promise<{registrationId: string, guardianAddress: string}>{
    assertVerifiedTargetToken(verifiedTargetToken);
    const path = "/v1/auth/register";
    const response = await this.client.request(
        path,
        {
            account: accountAddress,
            chainId: parseInt(this.chainId.toString()),
            channel,
            target: channelTarget,
            message: siweMessage,
            signature: eip1271SiweContractSignature,
            verifiedTargetToken,
            ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
        },
        "post",
        { secret: true }
    );

    if (
        typeof response !== 'object' || response === null || Array.isArray(response) ||
        typeof response["registrationId"] !== 'string' ||
        typeof response["guardianAddress"] !== 'string'
    ){
        // the answer of a request that carries a token is not quoted
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                context:{
                    account: accountAddress,
                    chainId: parseInt(this.chainId.toString()),
                    channel,
                }
            }
        );
    }
    return {
        registrationId: response["registrationId"],
        guardianAddress: response["guardianAddress"],
    };
  }

  /**
   * Submits the OTP challenge for a registration. Submitting the same code
   * again answers with the registration already created.
   * @param challengeId - Challenge ID from registration.
   * @param otpChallenge - OTP value.
   * @returns Object containing registrationId and guardianAddress.
   */
  async submitRegistrationChallenge(
      challengeId: string, otpChallenge: string
  ) :Promise<{registrationId: string, guardianAddress: string}>{
    const path = "/v1/auth/submit";
    const response = await this.client.request(
        path,
        {
            challengeId,
            challenge: otpChallenge
        }
    );

    if (
        typeof response !== 'object' ||
        response === null ||
        ! ("registrationId" in response) ||
        ! (typeof response["registrationId"] === 'string') ||
        ! ("guardianAddress" in response) ||
        ! (typeof response["guardianAddress"] === 'string')
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                cause:ensureError(response),
                context:{
                    challengeId,
                }
            }
        );
    }else{
        return response as {registrationId: string, guardianAddress: string};
    }
  }

  /**
   * Generates a SIWE statement for updating the account's metadata.
   * @param accountAddress - Safe's account address.
   * @param siweOptions - Optional `expirationTime` (at most 24 hours ahead) for a signature that takes long to collect.
   * @returns SIWE message string.
   */
  updateAccountMetadataSiweStatementToSign(
      accountAddress: string, siweOptions?: SiweMessageOptions
  ): string{
    const statement =
        "I request to update the metadata stored for my account with Safe Recovery Service";
    return this.siweMessage(accountAddress, statement, siweOptions);
  }

  /**
   * Replaces the account's metadata on this chain, whole; `{}` removes it. The
   * service's reserved keys (starting with `_`) cannot be sent and are kept:
   * strip them with `getAppAccountMetadata` before writing back an object read
   * from the service. Fails with 404 when the account has no registration on
   * this chain.
   * @param accountAddress - Safe's account address.
   * @param metadata - The app's metadata (string keys to string values).
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature
   *   (ERC-6492-wrapped for an account that is not deployed yet).
   * @returns The metadata as stored, reserved keys included.
   */
  async updateAccountMetadata(
      accountAddress: string,
      metadata: AccountMetadata,
      siweMessage: string,
      eip1271SiweContractSignature: string
  ): Promise<AccountMetadata>{
    const path = "/v1/auth/metadata";
    const response = await this.client.request(
        path,
        {
            account: accountAddress,
            chainId: parseInt(this.chainId.toString()),
            metadata,
            message: siweMessage,
            signature: eip1271SiweContractSignature
        }
    );
    if (
        typeof response !== 'object' || response === null || Array.isArray(response) ||
        !isMetadataObject(response["metadata"])
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                context:{
                    account: accountAddress,
                    chainId: parseInt(this.chainId.toString()),
                }
            }
        );
    }
    return response["metadata"];
  }

  /**
   * Generates a SIWE statement for deleting a registration.
   * @param accountAddress - Safe's account address.
   * @param registrationId - Registration ID to remove.
   * @param siweOptions - Optional `expirationTime` (at most 24 hours ahead) for a signature that takes long to collect.
   * @returns SIWE message string.
   */
  deleteRegistrationSiweStatementToSign(
      accountAddress: string, registrationId: string, siweOptions?: SiweMessageOptions
  ): string{
    let statement =
        "I request to remove the authentication method with registration ID {{id}} from my account on Safe Recovery Service";

    statement = statement.replace("{{id}}", registrationId);
    return this.siweMessage(accountAddress, statement, siweOptions);
  }

  /**
   * Deletes a registration from the service. Deleting the account's last
   * registration on the chain also deletes its metadata there.
   * @param registrationId - Registration ID to remove.
   * @param siweMessage - SIWE message to sign by an owner.
   * @param eip1271SiweContractSignature - EIP-1271 contract signature.
   * @returns Boolean true if successful.
   */
  async deleteRegistration(
      registrationId: string,
      siweMessage: string,
      eip1271SiweContractSignature: string
  ): Promise<boolean>{
    const path = "/v1/auth/delete";
    const response = await this.client.request(
        path,
        {
            registrationId,
            message: siweMessage,
            signature: eip1271SiweContractSignature
        }
    );

    if (
        typeof response !== 'object' ||
        response === null ||
        ! ("success" in response) ||
        ! (typeof response["success"] === 'boolean')
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                cause:ensureError(response),
                context:{
                    registrationId,
                    message: siweMessage,
                }
            }
        );
    }else{
        return response["success"];
    }
  }

  /**
   * Asks the guardian to sign a recovery: a code is sent to every target
   * registered for the account, to submit with `submitGuardianSignatureChallenge`.
   *
   * The request is bound to a recovery module: the one given, else the
   * network's fallback module (deprecated, and refused on a network without
   * one). Pass the module the Safe has enabled and holds the guardian on, and
   * the same module to `createAndExecuteRecoveryRequest`.
   *
   * An account with no code fails with `details.reason === "account-not-deployed"`
   * (see `isAccountNotDeployedError`); `details.sponsoredDeployment` says
   * whether `requestSponsoredDeployment` can deploy it.
   * @param accountAddress - Safe's account address.
   * @param newOwners - List of new owners for the Safe.
   * @param newThreshold - New threshold value.
   * @param moduleAddress - The recovery module (one of `getNetworkConfig().modules`).
   * @returns SignatureRequest object.
   */
  async requestGuardianSignatureChallenge(
      accountAddress: string, newOwners: string[], newThreshold: number, moduleAddress?: string
  ) :Promise<SignatureRequest>{
    const path = "/v1/auth/signature/request";
    const response = await this.client.request(
        path,
        {
            account: accountAddress,
            newOwners,
            newThreshold,
            chainId: parseInt(this.chainId.toString()),
            ...(moduleAddress !== undefined ? { moduleAddress } : {}),
        }
    ) as SignatureRequest;
    if (
        typeof response !== 'object' || response === null ||
        ! ("requestId" in response) || ! (typeof response["requestId"] === 'string') ||
        ! ("requiredVerifications" in response) ||
        ! (typeof response["requiredVerifications"] === 'number')
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                cause:ensureError(response),
                context:{
                    account: accountAddress,
                    newOwners,
                    newThreshold,
                    chainId: parseInt(this.chainId.toString()),
                    moduleAddress: moduleAddress ?? null,
                }
            }
        );
    }else{
        return response;
    }
  }

  /**
   * Submits one code of a signature request. Once enough codes are verified
   * (`requiredVerifications`), the guardian signs the recovery hash of the
   * module saved on the signature request.
   * @param requestId - ID of the signature request.
   * @param challengeId - ID of the OTP challenge.
   * @param otpChallenge - OTP value.
   * @returns Object with success flag; guardianAddress and guardianSignature
   * (the service's `signer` and `signature`) are returned once
   * collectedVerifications >= signatureRequest.requiredVerifications
   */
  async submitGuardianSignatureChallenge(
      requestId: string, challengeId: string, otpChallenge: string
  ) :Promise<{
        success: boolean;
        guardianAddress?: string;
        guardianSignature?: string;
    }>
  {
    const response = await this.client.request(
        "/v1/auth/signature/submit",
        {
            requestId,
            challengeId,
            challenge: otpChallenge
        }
    )as {
        success: boolean,
        signer?: string,
        signature?: string
    };

    return {
        success: response.success,
        guardianAddress: response.signer,
        guardianSignature: response.signature
    };
  }

  /**
   * Creates and executes a recovery request for a Safe account with the
   * guardian's signature. The recovery then waits out the module's grace
   * period, during which the owner can cancel it, before it can be finalized.
   *
   * This function performs the following steps:
   * 1. Picks the recovery module: the one given, else the network's fallback
   *    (fetched with the network configuration).
   * 2. Initializes the `RecoveryByGuardian` on that module.
   * 3. Creates a recovery request with the provided account, owners, threshold, and guardian details.
   * 4. Executes the recovery request.
   *
   * If execution fails, it throws a `SafeRecoveryServiceSdkError`.
   *
   * @param accountAddress - The Safe account address to recover.
   * @param newOwners - An array of new owner addresses for the Safe.
   * @param newThreshold - The new threshold.
   * @param guardianAddress - The guardian's address, from `submitGuardianSignatureChallenge`.
   * @param guardianSignature - The guardian's signature, from `submitGuardianSignatureChallenge`.
   * @param moduleAddress - The module the signature request was made on. Omitted,
   *   the network's fallback module is used (it must be the module of the signature request).
   * @returns RecoveryByGuardianRequest - The created recovery request object.
   */
  async createAndExecuteRecoveryRequest(
      accountAddress: string,
      newOwners: string[],
      newThreshold: number,
      guardianAddress:string,
      guardianSignature:string,
      moduleAddress?: string
  ) :Promise<RecoveryByGuardianRequest>{
      const recoveryModuleAddress = moduleAddress ?? fallbackRecoveryModule(
          await getNetworkConfig(this.serviceEndpoint, this.chainId, this.serviceOptions)
      );
      const recoveryByGuardian = new RecoveryByGuardian(
          this.serviceEndpoint,
          this.chainId,
          recoveryModuleAddress,
          this.serviceOptions
      );

      const recoveryRequest = await recoveryByGuardian.createRecoveryRequest(
          accountAddress,
          newOwners,
          newThreshold,
          guardianAddress,
          guardianSignature
      )
      const success = await recoveryByGuardian.executeRecoveryRequest(
          recoveryRequest.id
      )

      if(!success){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            "executeRecoveryRequest failed",
            {
                context:{
                    recoveryRequestId: recoveryRequest.id
                }
            }
        );
      }

      return recoveryRequest;
  }

  /**
   * Asks the service to deploy an account that registered before it was
   * deployed, from the init data it kept (`_factory` / `_factoryData`), and to
   * pay for it. For a user who lost the wallet before the account's first
   * transaction: no wallet signature is needed, only a verified-target token
   * whose target is registered for the account on this chain.
   *
   * Answers `pending` (poll with `getSponsoredDeployment` or
   * `waitForSponsoredDeployment`) or `deployed`. Calling it again while a
   * deployment is pending sends nothing; after a failure it starts the next
   * attempt. A refusal throws a `SafeRecoveryServiceSdkError` whose
   * `details.reason` is a `SponsoredDeploymentRefusalReason` (e.g.
   * `no-init-data`, `factory-not-sponsored`, `limit-target`).
   *
   * Check `getNetworkConfig().sponsorships.deployment` first: the network must
   * sponsor deployments and list the account's factory.
   * @param accountAddress - The undeployed account (from `TargetVerification.lookupAccounts`).
   * @param verifiedTargetToken - From `TargetVerification.submitVerification`.
   */
  async requestSponsoredDeployment(
      accountAddress: string,
      verifiedTargetToken: string
  ): Promise<SponsoredDeployment> {
    assertVerifiedTargetToken(verifiedTargetToken);
    const path = "/v1/auth/accounts/deploy";
    const response = await this.client.request(
        path,
        {
            account: accountAddress,
            chainId: parseInt(this.chainId.toString()),
            verifiedTargetToken,
        },
        "post",
        { secret: true }
    );
    if (!isSponsoredDeployment(response)) {
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                context:{
                    account: accountAddress,
                    chainId: parseInt(this.chainId.toString()),
                }
            }
        );
    }
    return response;
  }

  /**
   * Reads the state of the sponsored deployment of an account on this chain.
   * Needs no credential.
   * @param accountAddress - The account.
   * @returns The deployment, or null when none was requested for the account on this chain.
   */
  async getSponsoredDeployment(
      accountAddress: string
  ): Promise<SponsoredDeploymentState | null> {
    return this.readSponsoredDeployment(accountAddress);
  }

  private async readSponsoredDeployment(
      accountAddress: string,
      timeoutMs?: number
  ): Promise<SponsoredDeploymentState | null> {
    const path = "/v1/auth/accounts/deployment";
    let response;
    try {
        response = await this.client.request(
            path,
            {
                account: accountAddress,
                chainId: parseInt(this.chainId.toString()),
            },
            "get",
            { timeoutMs }
        );
    } catch (err) {
        if (err instanceof SafeRecoveryServiceSdkError && err.code === "HTTP_NOT_FOUND") {
            return null;
        }
        throw err;
    }
    if (!isSponsoredDeployment(response)) {
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            {
                context:{
                    account: accountAddress,
                    chainId: parseInt(this.chainId.toString()),
                }
            }
        );
    }
    return response as SponsoredDeploymentState;
  }

  /**
   * Polls `getSponsoredDeployment` until the deployment is no longer pending.
   * Call it after `requestSponsoredDeployment` answered `pending`.
   * @param accountAddress - The account.
   * @param options.timeoutMs - How long to wait (default 10 minutes).
   * @param options.pollIntervalMs - The time between two reads (default 5 seconds).
   * @returns The deployment, `deployed` or `failed` (with its `failureReason`).
   * @throws {SafeRecoveryServiceSdkError} TIMEOUT when it is still pending after `timeoutMs`, or
   *   a read has not answered by then; HTTP_NOT_FOUND when no deployment was requested.
   */
  async waitForSponsoredDeployment(
      accountAddress: string,
      options: { timeoutMs?: number, pollIntervalMs?: number } = {}
  ): Promise<SponsoredDeploymentState> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_DEPLOYMENT_TIMEOUT_MS;
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_DEPLOYMENT_POLL_INTERVAL_MS;
    const deadline = Date.now() + timeoutMs;
    let attempts: number | undefined;
    for (;;) {
        // no read starts once the time is up
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            throw new SafeRecoveryServiceSdkError(
                "TIMEOUT",
                `the sponsored deployment is still pending after ${timeoutMs} ms`,
                {
                    context:{
                        account: accountAddress,
                        chainId: parseInt(this.chainId.toString()),
                        ...(attempts !== undefined ? { attempts } : {}),
                    }
                }
            );
        }
        let deployment: SponsoredDeploymentState | null;
        try {
            // each read is bounded by the time left, so a stalled request cannot outlast the wait
            deployment = await this.readSponsoredDeployment(accountAddress, remaining);
        } catch (err) {
            if (err instanceof SafeRecoveryServiceSdkError && err.code === "TIMEOUT") {
                throw new SafeRecoveryServiceSdkError(
                    "TIMEOUT",
                    `the sponsored deployment could not be read within ${timeoutMs} ms`,
                    {
                        cause: err,
                        context:{
                            account: accountAddress,
                            chainId: parseInt(this.chainId.toString()),
                        }
                    }
                );
            }
            throw err;
        }
        if (deployment === null) {
            throw new SafeRecoveryServiceSdkError(
                "HTTP_NOT_FOUND",
                "No sponsored deployment was requested for this account on this chain",
                {
                    context:{
                        account: accountAddress,
                        chainId: parseInt(this.chainId.toString()),
                    }
                }
            );
        }
        if (deployment.status !== "pending") {
            return deployment;
        }
        attempts = deployment.attempts;
        const left = Math.max(deadline - Date.now(), 0);
        await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, left)));
    }
  }
}
