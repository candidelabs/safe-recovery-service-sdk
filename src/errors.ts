//credits:https://medium.com/with-orus/the-5-commandments-of-clean-error-handling-in-typescript-93a9cbdf1af5

/**
 * Wrapper for a dictionary type
 */
export interface Dictionary<T> {
	[Key: string]: T;
}

export const HttpErrorCodeDict: Dictionary<HttpErrorCode> = {
	"400": "HTTP_BAD_REQUEST",
	"401": "HTTP_UNAUTHORIZED",
	"403": "HTTP_FORBIDDEN",
	"404": "HTTP_NOT_FOUND",
	"409": "HTTP_CONFLICT",
	"429": "HTTP_TOO_MANY_REQUESTS",
	"500": "HTTP_INTERNAL_ERROR",
	"502": "HTTP_BAD_GATEWAY",
	"503": "HTTP_SERVICE_UNAVAILABLE",
	"504": "HTTP_GATEWAY_TIMEOUT",
};

export type HttpErrorCode =
	| "HTTP_BAD_REQUEST"        // 400
	| "HTTP_UNAUTHORIZED"       // 401
	| "HTTP_FORBIDDEN"          // 403
	| "HTTP_NOT_FOUND"          // 404
	| "HTTP_CONFLICT"           // 409
	| "HTTP_TOO_MANY_REQUESTS"  // 429
	| "HTTP_INTERNAL_ERROR"     // 500
	| "HTTP_BAD_GATEWAY"        // 502
	| "HTTP_SERVICE_UNAVAILABLE"// 503
	| "HTTP_GATEWAY_TIMEOUT";   // 504

export type BasicErrorCode =
	| "UNKNOWN_ERROR"
	| "TIMEOUT"
	| "SIWE_ERROR"
	| "BAD_DATA"
    | HttpErrorCode;

export type Jsonable =
	| string
	| number
	| boolean
	| null
	| undefined
	| readonly Jsonable[]
	| { readonly [key: string]: Jsonable }
	| { toJSON(): Jsonable };

/**
 * The machine-readable part of a service error, next to its `code` and `message`.
 * Errors a client is expected to act on carry it, always with a `reason`: the
 * refusals of the sponsored deployment (`requestSponsoredDeployment`) and the
 * `account-not-deployed` error of `createRecoveryRequest` and
 * `requestGuardianSignatureChallenge`. Tell errors apart by
 * `details.reason`, not by the message.
 */
export type SafeRecoveryServiceErrorDetails = {
	reason?: string;
	[key: string]: Jsonable;
};

export class SafeRecoveryServiceSdkError extends Error {
	public readonly code: BasicErrorCode;
	public readonly context?: Jsonable;
	public readonly errno?: number;
	/** The service's `details` object, when the error response carried one. */
	public readonly details?: SafeRecoveryServiceErrorDetails;

	constructor(
		code: BasicErrorCode,
		message: string,
		options: {
			cause?: Error;
			errno?: number;
			context?: Jsonable;
			details?: SafeRecoveryServiceErrorDetails;
		} = {},
	) {
		const { cause, errno, context, details } = options;

		super(message, { cause });
		this.name = this.constructor.name;

		this.code = code;
		this.errno = errno;
		this.context = context;
		this.details = details;
	}

	/** `details.reason` of the service error, if any (e.g. `"account-not-deployed"`). */
	get reason(): string | undefined {
		return typeof this.details?.reason === "string" ? this.details.reason : undefined;
	}

	//get a string representation of SafeRecoveryServiceSdk
	//Usefull with React Native, as Error "cause" is not shown in the error trace
	stringify(): string {
		return JSON.stringify(
			{
				name: this.name,
				code: this.code,
				message: this.message,
				cause: this.cause,
				errno: this.errno,
				context: this.context,
				details: this.details,
			},
			(_key, value) => {
				if (typeof value === "bigint") return "0x" + value.toString(16);
				if (value instanceof Error) {
					// an Error's own fields are not enumerable: list them, and follow its cause
					const code = (value as { code?: unknown }).code;
					return {
						name: value.name,
						...(code !== undefined ? { code } : {}),
						message: value.message,
						...(value.cause !== undefined ? { cause: value.cause } : {}),
					};
				}
				return value;
			},
		);
	}
}

/** `details.reason` of the error `createRecoveryRequest` and `requestGuardianSignatureChallenge` answer for an account with no code. */
export const ACCOUNT_NOT_DEPLOYED_REASON = "account-not-deployed";

/**
 * Whether an error says the account is not deployed on the network (it has no
 * code). Then `error.details.sponsoredDeployment` tells whether the service can
 * deploy it (`RecoveryByServiceGuardian.requestSponsoredDeployment`).
 */
export function isAccountNotDeployedError(
	error: unknown,
): error is SafeRecoveryServiceSdkError & {
	details: SafeRecoveryServiceErrorDetails & { reason: "account-not-deployed"; sponsoredDeployment?: boolean };
} {
	return error instanceof SafeRecoveryServiceSdkError && error.reason === ACCOUNT_NOT_DEPLOYED_REASON;
}

export function ensureError(value: unknown): Error {
	if (value instanceof Error) return value;

	let stringified = "[Unable to stringify the thrown value]";
	try {
		stringified = JSON.stringify(value);
	} catch {
		/* empty */
	}

	const error = new Error(
		`This value was thrown as is, not through an Error: ${stringified}`,
	);
	return error;
}
