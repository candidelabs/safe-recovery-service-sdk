import {SocialRecoveryModule} from "abstractionkit";
import { SafeRecoveryServiceSdkError, ensureError } from "./errors";
import { ServiceClient, ServiceOptions } from "./utils";

export type RecoveryRequestStatus =
    | "PENDING"
    | "EXECUTION-IN-PROGRESS"
    | "EXECUTED"
    | "FINALIZATION-IN-PROGRESS"
    | "FINALIZED";

export type RecoveryByGuardianRequest = {
    id: string,
    emoji: string,
    account: string
    newOwners: string[],
    newThreshold: number,
    chainId: number,
    nonce: bigint,
    signatures: string[],
    executeData: {sponsored: boolean, transactionHash?: string},
    finalizeData: {sponsored: boolean, transactionHash?: string},
    status: RecoveryRequestStatus,
    discoverable: boolean,
    /** The recovery module the request was made on (lower case). Every later step uses it. */
    moduleAddress?: string | null,
    /** The request's recovery hash on its module. */
    recoveryHash?: string | null,
    createdAt: string,
    updatedAt: string
}

/** Filters, order and page of `listRecoveryRequests`. */
export type RecoveryRequestListFilters = {
    nonce?: bigint,
    nonce__lt?: bigint,
    nonce__gt?: bigint,
    nonce__lte?: bigint,
    nonce__gte?: bigint,
    createdAt?: Date | string,
    createdAt__lt?: Date | string,
    createdAt__gt?: Date | string,
    createdAt__lte?: Date | string,
    createdAt__gte?: Date | string,
    status?: RecoveryRequestStatus,
    /** Whether a RecoveryExecuted event of the request's module matches the request. */
    executed?: boolean,
    /** Whether a RecoveryFinalized event of the request's module matches the request. */
    finalized?: boolean,
    orderBy?: "createdAt" | "nonce",
    /** Default "desc". */
    order?: "asc" | "desc",
    /** 1 to 50, default 20. */
    limit?: number,
    /** Default 0. */
    offset?: number,
}

const LIST_FILTER_KEYS: readonly (keyof RecoveryRequestListFilters)[] = [
    "nonce", "nonce__lt", "nonce__gt", "nonce__lte", "nonce__gte",
    "createdAt", "createdAt__lt", "createdAt__gt", "createdAt__lte", "createdAt__gte",
    "status", "executed", "finalized", "orderBy", "order", "limit", "offset",
];

function parseRecoveryRequest(request: RecoveryByGuardianRequest): RecoveryByGuardianRequest {
    request.nonce = BigInt(request.nonce);
    return request;
}

/**
 * Service client for interacting with the Safe Recovery backend
 * using the Social Recovery Module (guardian-based recovery mechanism).
 *
 * This class provides high-level methods to:
 * - Query pending, executed, or finalized recovery requests.
 * - Create new recovery requests with updated owners and threshold.
 * - Submit guardian signatures for existing recovery requests.
 * - Execute or finalize recovery requests once the necessary conditions are met.
 *
 * Key Features:
 * 1. **Status-based Retrieval** – Fetch recovery requests for the latest relevant nonce,
 *    filtered by status ("PENDING", "EXECUTED", or "FINALIZED").
 * 2. **Nonce Management** – Automatically adjusts which nonce to use based on the
 *    recovery status being queried.
 * 3. **Error Safety** – Wraps unexpected responses and RPC errors in
 *    `SafeRecoveryServiceSdkError` for consistent error handling.
 * 4. **Chain-aware** – Supports specifying `chainId` and recovery module address
 *    for interacting with the correct blockchain network.
 * 5. **Guardian Operations** – Handles guardian signature submission and
 *    recovery execution/finalization lifecycle.
 *
 * Every request is bound to the recovery module given to the constructor: it
 * is sent as `moduleAddress` to `create`, `fetchByAddress` and `listByAddress`,
 * and the later steps (sign, execute, finalize) use the module saved on the
 * request. Use the module the Safe has enabled and holds its guardians on (see
 * `getNetworkConfig().modules`), v0.1.0 or v0.2.0.
 *
 * Typical Usage:
 * ```ts
 * const recoveryService = new RecoveryByGuardian(
 *   "https://api.saferecovery.example",
 *   1n, // Ethereum mainnet chainId
 *   SocialRecoveryModuleV0_2_0GracePeriodSelector.After7Days,
 * );
 *
 * // Fetch pending requests
 * const pending = await recoveryService.getPendingRecoveryRequestsForLatestNonce(
 *   "https://mainnet.infura.io/v3/YOUR_KEY",
 *   "0xAccountAddress..."
 * );
 *
 * // Create a recovery request
 * await recoveryService.createRecoveryRequest(
 *   "0xAccountAddress...",
 *   ["0xNewOwner1...", "0xNewOwner2..."],
 *   2,
 *   "0xGuardianAddress...",
 *   guardianSignature
 * );
 * ```
 */
export class RecoveryByGuardian {
  readonly serviceEndpoint;
  readonly chainId;
  readonly recoveryModuleAddress: string;
  private readonly client: ServiceClient;

  /**
   * @param serviceEndpoint - Base URL of the recovery service.
   * @param chainId - Chain ID of the network.
   * @param recoveryModuleAddress - The recovery module the requests are made on:
   *   a `SocialRecoveryModuleGracePeriodSelector` (v0.1.0) or
   *   `SocialRecoveryModuleV0_2_0GracePeriodSelector` (v0.2.0) value, or any
   *   address listed in `getNetworkConfig().modules`.
   * @param options.authentication - The service's API key or bearer token, if it requires one.
   * @param options.allowInsecureTransport - Send it over `http://` to a host other than loopback (off by default).
   */
  constructor(
      serviceEndpoint: string,
      chainId: bigint,
      recoveryModuleAddress: string,
      options: ServiceOptions = {}
  ) {
      this.serviceEndpoint = serviceEndpoint;
      this.chainId = chainId;
      this.recoveryModuleAddress = recoveryModuleAddress;
      this.client = new ServiceClient(serviceEndpoint, options);
  }

  /**
   * Reads the recovery hash guardians sign, from the module on chain, at the
   * module's current recovery nonce unless one is given. It is valid on this
   * module only (its EIP-712 domain holds the module's address and version).
   * An EOA guardian can sign it directly (e.g. viem `account.sign({ hash })`),
   * which is equivalent to signing the module's EIP-712 typed data; use this
   * for v0.2.0 modules, whose EIP-712 domain version differs from the one
   * abstractionkit's `getRecoveryRequestEip712Data` builds.
   * @param rpcNode RPC node URL.
   * @param accountAddress Account to recover.
   * @param newOwners New owner addresses.
   * @param newThreshold New threshold.
   * @param nonce The recovery nonce; read from the module when omitted.
   */
  async getRecoveryHash(
      rpcNode: string,
      accountAddress: string,
      newOwners: string[],
      newThreshold: number,
      nonce?: bigint,
  ): Promise<string> {
    try {
        const socialRecoveryModule = new SocialRecoveryModule(this.recoveryModuleAddress);
        const recoveryNonce = nonce ?? await socialRecoveryModule.nonce(rpcNode, accountAddress);
        return await socialRecoveryModule.getRecoveryHash(
            rpcNode, accountAddress, newOwners, newThreshold, recoveryNonce
        );
    } catch (err) {
        const error = ensureError(err);
        throw new SafeRecoveryServiceSdkError(
            "UNKNOWN_ERROR",
            "failed fetching recovery hash",
            {
                cause: error,
                context: {
                    accountAddress,
                    moduleAddress: this.recoveryModuleAddress,
                }
            }
        );
    }
  }

  /**
   * Fetches all recovery requests with status = "PENDING" for the latest recovery nonce of a given account.
   * @param rpcNode RPC node URL used to fetch recovery nonce.
   * @param accountAddress Address of the account to recover.
   * @returns List of pending recovery requests.
   */
  async getPendingRecoveryRequestsForLatestNonce(
      rpcNode: string,
      accountAddress: string,
  ):Promise<RecoveryByGuardianRequest[]>{
      return this.getRecoveryRequestsForLatestNonce(
          rpcNode, accountAddress, "PENDING"
      )
  }


  /**
   * Retrieves the single EXECUTED recovery request for the latest nonce of a given account.
   * @param rpcNode RPC node URL.
   * @param accountAddress Address of the account to recover.
   * @returns The executed recovery request or null if none exists.
   */
  async getExecutedRecoveryRequestForLatestNonce(
      rpcNode: string,
      accountAddress: string,
  ):Promise<RecoveryByGuardianRequest | null>{
      const recoveryRequests = await this.getRecoveryRequestsForLatestNonce(
          rpcNode, accountAddress, "EXECUTED"
      )
      if(recoveryRequests.length == 0){
          return null;
      }else if(recoveryRequests.length == 1){
          return recoveryRequests[0];
      }else{
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            'getExecutedRecoveryRequestsForLatestNonce failed',
            {
                cause: ensureError("there can be only one EXECUTED recovery per nonce"),
            }
        );
      }
  }

  /**
   * Retrieves the single FINALIZED recovery request for the latest nonce of a given account.
   * @param rpcNode RPC node URL.
   * @param accountAddress Address of the account to recover.
   * @returns The finalized recovery request or null if none exists.
   */
  async getFinalizedRecoveryRequestForLatestNonce(
      rpcNode: string,
      accountAddress: string,
  ):Promise<RecoveryByGuardianRequest | null>{
      const recoveryRequests = await this.getRecoveryRequestsForLatestNonce(
          rpcNode, accountAddress, "FINALIZED"
      )
      if(recoveryRequests.length == 0){
          return null;
      }else if(recoveryRequests.length == 1){
          return recoveryRequests[0];
      }else{
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            'getFinalizedRecoveryRequestsForLatestNonce failed',
            {
                cause: ensureError(
                    "there can be only one FINALIZED recovery per nonce"
                ),
            }
        );
      }
  }

   /**
   * Fetches all recovery requests for the latest relevant nonce filtered by a given status.
   * If status is not "PENDING", the nonce is decremented by 1.
   * @param rpcNode RPC node URL.
   * @param accountAddress Account to recover.
   * @param status Status filter ("PENDING" | "EXECUTED" | "FINALIZED").
   * @returns Filtered list of recovery requests.
   */
  async getRecoveryRequestsForLatestNonce(
      rpcNode: string,
      accountAddress: string,
      status: "PENDING" | "EXECUTED" | "FINALIZED"
  ):Promise<RecoveryByGuardianRequest[]>{
    let recoveryNonce;
    try {
       const socialRecoveryModule = new SocialRecoveryModule(
            this.recoveryModuleAddress
        );
        recoveryNonce = await socialRecoveryModule.nonce(rpcNode, accountAddress);
    } catch (err) {
        const error = ensureError(err);

        throw new SafeRecoveryServiceSdkError(
            "UNKNOWN_ERROR",
            "failed fetching nonce",
            {
                cause: error,
                context:{
                    accountAddress,
                    rpcNode
                }
            }
        );
    }

    if(recoveryNonce == 0n && status != "PENDING"){
        return [];
    }

    if(status != "PENDING"){
        recoveryNonce = recoveryNonce - 1n; // only PENDING are on the latest nonce
    }

    const result = await this.getRecoveryRequests(accountAddress, recoveryNonce);
    const recoveryRequests = [];

    for(const recoveryRequest of result){
        if(recoveryRequest.status == status){
            recoveryRequests.push(recoveryRequest)
        }
    }
    return recoveryRequests;
  }

   /**
   * Retrieves all recovery requests for a given account and recovery nonce from the service API,
   * on this instance's recovery module only (every module starts each account's nonce at 0).
   * @param accountAddress Account address.
   * @param recoveryNonce Recovery nonce.
   * @returns List of recovery requests.
   */
  async getRecoveryRequests(
      accountAddress: string,
      recoveryNonce: bigint,
  ):Promise<RecoveryByGuardianRequest[]>{
    const path = "/v1/recoveries/fetchByAddress";
    const chainId = this.chainId as bigint;
    const response = await this.client.request(
        path,
        {
            account: accountAddress,
            chainId: parseInt(chainId.toString()),
            moduleAddress: this.recoveryModuleAddress,
            nonce: "0x" + recoveryNonce.toString(16)
        },
        "get"
    );
    if (!Array.isArray(response)) {
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            { context: { accountAddress, moduleAddress: this.recoveryModuleAddress } }
        );
    }
    return (response as RecoveryByGuardianRequest[]).map(parseRecoveryRequest);
  }

  /**
   * Lists an account's recovery requests on this instance's recovery module,
   * with optional filters, order and paging (`GET /v1/recoveries/listByAddress`).
   * @param accountAddress Account address.
   * @param filters Nonce and createdAt comparisons, status, executed/finalized, orderBy, order, limit, offset.
   */
  async listRecoveryRequests(
      accountAddress: string,
      filters: RecoveryRequestListFilters = {},
  ): Promise<RecoveryByGuardianRequest[]> {
    const path = "/v1/recoveries/listByAddress";
    const query: Record<string, string | number | boolean | bigint> = {
        account: accountAddress,
        chainId: parseInt(this.chainId.toString()),
        moduleAddress: this.recoveryModuleAddress,
    };
    for (const key of LIST_FILTER_KEYS) {
        const value = filters[key];
        if (value === undefined || value === null) continue;
        query[key] = value instanceof Date ? value.toISOString() : value;
    }
    const response = await this.client.request(path, query, "get");
    if (!Array.isArray(response)) {
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${this.client.displayUrl(path)} failed`,
            { context: { accountAddress, moduleAddress: this.recoveryModuleAddress } }
        );
    }
    return (response as RecoveryByGuardianRequest[]).map(parseRecoveryRequest);
  }

  /**
   * Fetches one recovery request by its ID, whatever its module.
   * @param id Recovery request ID.
   * @returns The recovery request, with its `moduleAddress` and `recoveryHash`, or null if there is none.
   */
  async getRecoveryRequestById(id: string): Promise<RecoveryByGuardianRequest | null> {
    let response;
    try {
        response = await this.client.request("/v1/recoveries/fetchById", { id }, "get");
    } catch (err) {
        if (err instanceof SafeRecoveryServiceSdkError && err.code === "HTTP_NOT_FOUND") {
            return null;
        }
        throw err;
    }
    return parseRecoveryRequest(response as unknown as RecoveryByGuardianRequest);
  }

  /**
   * Creates a new recovery request for an account with updated owners and threshold, signed by a guardian,
   * on this instance's recovery module (sent as `moduleAddress`).
   *
   * The service checks that the account is a deployed Safe (an account with no
   * code fails with `details.reason === "account-not-deployed"`), that the module
   * is enabled on it and holds its guardians, and that no new owner is the
   * zero address, the sentinel, the Safe itself or one of its guardians.
   * @param accountAddress Account being recovered.
   * @param newOwners New owner addresses.
   * @param newThreshold New threshold for signatures.
   * @param guardianAddress Guardian’s address.
   * @param guardianSignature Guardian’s signature over this module's recovery hash
   *   (`getRecoveryHash`). An empty signature (`0x`) is accepted on v0.2.0 modules only,
   *   for a contract guardian that approved the hash.
   * @returns The newly created recovery request.
   */
  async createRecoveryRequest(
      accountAddress: string,
      newOwners: string[],
      newThreshold: number,
      guardianAddress: string,
      guardianSignature: string,
  ):Promise<RecoveryByGuardianRequest>{
    const chainId = this.chainId as bigint;

    const response = await this.client.request("/v1/recoveries/create", {
        account: accountAddress,
        newOwners,
        newThreshold,
        chainId: parseInt(chainId.toString()),
        moduleAddress: this.recoveryModuleAddress,
        signer: guardianAddress,
        signature: guardianSignature
    }) as unknown as RecoveryByGuardianRequest;

    return parseRecoveryRequest(response);
  }

  /**
   * Submits a guardian’s signature for an existing recovery request.
   * @param id Recovery request ID.
   * @param guardianAddress Guardian’s address.
   * @param guardianSignature Guardian’s signature.
   * @returns True if submission was successful, false otherwise.
   */
  async submitGuardianSignatureForRecoveryRequest(
      id: string, guardianAddress: string, guardianSignature: string
  ): Promise<boolean>{
    const fullServiceEndpointUrl = this.client.displayUrl("/v1/recoveries/sign");
    const response = await this.client.request("/v1/recoveries/sign", {
        id,
        signer: guardianAddress,
        signature: guardianSignature
    });
    if (
        typeof response !== 'object' ||
        response === null ||
        ! ("success" in response) ||
        ! (typeof response["success"] === 'boolean')
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${fullServiceEndpointUrl} failed`,
            {
                cause:ensureError(response),
                context:{
                    id,
                    signer: guardianAddress,
                }
            }
        );
    }else{
        return response["success"];
    }
  }

  /**
   * Executes a recovery request.
   * @param id Recovery request ID.
   * @returns True if execution was successful, false otherwise.
   */
  async executeRecoveryRequest(id: string): Promise<boolean>{
    const fullServiceEndpointUrl = this.client.displayUrl("/v1/recoveries/execute");
    const response = await this.client.request("/v1/recoveries/execute", {id});
    if (
        typeof response !== 'object' ||
        response === null ||
        ! ("success" in response) ||
        ! (typeof response["success"] === 'boolean')
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${fullServiceEndpointUrl} failed`,
            {
                cause:ensureError(response),
                context:{
                    id,
                }
            }
        );
    }else{
        return response["success"];
    }
  }

  /**
   * Finalizes a recovery request.
   * @param id Recovery request ID.
   * @returns True if finalization was successful, false otherwise.
   */
  async finalizeRecoveryRequest(id: string): Promise<boolean>{
    const fullServiceEndpointUrl = this.client.displayUrl("/v1/recoveries/finalize");
    const response = await this.client.request("/v1/recoveries/finalize", {id});

    if (
        typeof response !== 'object' ||
        response === null ||
        ! ("success" in response) ||
        ! (typeof response["success"] === 'boolean')
    ){
        throw new SafeRecoveryServiceSdkError(
            "BAD_DATA",
            `${fullServiceEndpointUrl} failed`,
            {
                cause:ensureError(response),
                context:{
                    id,
                }
            }
        );
    }else{
        return response["success"];
    }
  }
}
