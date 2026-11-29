// A fetch stand-in for the unit tests: each call takes the next queued answer and is recorded.

export type RecordedCall = {
    url: string;
    method: string;
    headers: Record<string, string>;
    /** The parsed JSON body of a POST. */
    body?: any;
    /** The query parameters of a GET. */
    query: Record<string, string>;
};

export type QueuedAnswer = {
    status?: number;
    /** JSON-encoded unless it is a string. */
    body: unknown;
};

const realFetch = globalThis.fetch;

export function mockFetch(...answers: QueuedAnswer[]): RecordedCall[] {
    const calls: RecordedCall[] = [];
    const queue = [...answers];
    globalThis.fetch = jest.fn(async (input: any, init: RequestInit = {}) => {
        const url = new URL(String(input));
        calls.push({
            url: String(input),
            method: init.method ?? "GET",
            headers: { ...(init.headers as Record<string, string> | undefined) },
            body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
            query: Object.fromEntries(url.searchParams.entries()),
        });
        const answer = queue.shift();
        if (answer === undefined) {
            throw new Error(`unexpected request to ${String(input)}`);
        }
        const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
        return new Response(text, {
            status: answer.status ?? 200,
            headers: { "Content-Type": typeof answer.body === "string" ? "text/html" : "application/json" },
        });
    }) as unknown as typeof fetch;
    return calls;
}

export function restoreFetch(): void {
    globalThis.fetch = realFetch;
}

/** A well-formed verified-target token (43 base64url characters). */
export const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde";

export const SERVICE = "https://recovery.example";
export const ACCOUNT = "0x1111111111111111111111111111111111111111";
export const OWNER = "0x2222222222222222222222222222222222222222";
export const NEW_OWNER = "0x3333333333333333333333333333333333333333";
export const GUARDIAN = "0x4444444444444444444444444444444444444444";
