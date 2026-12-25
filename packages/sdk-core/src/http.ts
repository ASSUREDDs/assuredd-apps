import { API_BASE_PATH, ApiErrorResponseSchema } from '@app/contracts';
import type { z } from 'zod';

import type { ClientContext } from './client';
import { abortError, linkSignals, withDeadline } from './deadline';
import { AssureddError, INVALID_RESPONSE, NETWORK_ERROR, UNAUTHORIZED } from './errors';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type QueryValue = string | number | boolean | null | undefined;

export interface HttpRequest<T extends z.ZodType> {
    method: HttpMethod;
    path: string;
    schema: T;
    query?: Record<string, QueryValue>;
    body?: unknown;
    idempotencyKey?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    isQueued?: boolean;
}

export interface HttpClient {
    request<T extends z.ZodType>(request: HttpRequest<T>): Promise<z.infer<T>>;
    interruptQueued(): void;
}

type Fetch = typeof fetch;

const STATUS_CODES: Partial<Record<number, string>> = {
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    405: 'METHOD_NOT_ALLOWED',
    408: 'REQUEST_TIMEOUT',
    409: 'CONFLICT',
    413: 'PAYLOAD_TOO_LARGE',
    415: 'UNSUPPORTED_MEDIA_TYPE',
    422: 'UNPROCESSABLE_ENTITY',
    429: 'TOO_MANY_REQUESTS',
};

function codeForStatus(status: number): string {
    return STATUS_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR');
}

function buildQuery(query: Record<string, QueryValue> | undefined): string {
    if (!query) return '';
    const parts = Object.entries(query)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    return parts.length ? `?${parts.join('&')}` : '';
}

function parseJson(text: string): unknown {
    if (text === '') return null;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function errorFromResponse(status: number, body: unknown): AssureddError {
    const parsed = ApiErrorResponseSchema.safeParse(body);
    if (!parsed.success) {
        return new AssureddError({ status, code: codeForStatus(status), message: `Request failed with status ${status}` });
    }
    const { code, message, issues, ...details } = parsed.data;
    return new AssureddError({ status, code, message, issues, details });
}

function cancelled(by: string): AssureddError {
    return new AssureddError({ status: null, code: NETWORK_ERROR, message: `The request was cancelled by ${by}` });
}

function asUnauthorized(message: string, cause: unknown): AssureddError {
    return cause instanceof AssureddError ? cause : new AssureddError({ status: null, code: UNAUTHORIZED, message, cause });
}

function tokenDeadline<T>(work: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    const timeoutError = () => new AssureddError({ status: null, code: NETWORK_ERROR, message: 'The token provider did not answer in time' });
    return withDeadline(work, timeoutMs, timeoutError, signal);
}

export function createHttpClient(context: ClientContext, fetchImpl?: Fetch): HttpClient {
    let refreshing: Promise<string | null> | null = null;
    let outage = new AbortController();

    const readToken = async (): Promise<string | null> => {
        try {
            return await context.auth.getAccessToken();
        } catch (cause) {
            throw asUnauthorized('Reading the access token failed', cause);
        }
    };

    const refreshToken = async (refresh: () => Promise<string | null>): Promise<string | null> => {
        try {
            return await refresh.call(context.auth);
        } catch (cause) {
            throw asUnauthorized('Refreshing the access token failed', cause);
        }
    };

    const refreshOnce = (): Promise<string | null> => {
        const refresh = context.auth.refreshAccessToken;
        if (!refresh) return Promise.resolve(null);
        if (!refreshing) {
            refreshing = tokenDeadline(refreshToken(refresh), context.requestTimeoutMs).finally(() => {
                refreshing = null;
            });
        }
        return refreshing;
    };

    const send = async <T extends z.ZodType>(request: HttpRequest<T>, token: string): Promise<z.infer<T>> => {
        const doFetch = fetchImpl ?? globalThis.fetch;
        const { signal } = request;
        if (signal?.aborted) throw abortError(signal);
        const timeout = new AbortController();
        const linked = linkSignals([signal, timeout.signal]);
        const timer = setTimeout(() => timeout.abort(), request.timeoutMs ?? context.requestTimeoutMs);

        const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${token}` };
        if (request.body !== undefined) headers['Content-Type'] = 'application/json';
        if (request.idempotencyKey) headers['Idempotency-Key'] = request.idempotencyKey;

        let status: number;
        let ok: boolean;
        let text: string;
        try {
            const response = await doFetch(`${context.baseUrl}${API_BASE_PATH}${request.path}${buildQuery(request.query)}`, {
                method: request.method,
                headers,
                body: request.body === undefined ? undefined : JSON.stringify(request.body),
                redirect: 'error',
                signal: linked.signal,
            });
            status = response.status;
            ok = response.ok;
            text = response.status === 204 ? '' : await response.text();
        } catch (cause) {
            if (signal?.aborted) throw abortError(signal);
            throw new AssureddError({
                status: null,
                code: NETWORK_ERROR,
                message: timeout.signal.aborted ? 'The request timed out' : 'Network request failed',
                cause,
            });
        } finally {
            clearTimeout(timer);
            linked.release();
        }

        const body = parseJson(text);
        if (!ok) throw errorFromResponse(status, body);

        const parsed = body === undefined ? null : request.schema.safeParse(body);
        if (!parsed?.success) {
            throw new AssureddError({
                status,
                code: INVALID_RESPONSE,
                message: `The response to ${request.method} ${request.path} does not match the contract`,
                issues: parsed?.error.issues.map((issue) => ({
                    path: issue.path.filter((key): key is string | number => typeof key !== 'symbol'),
                    code: issue.code,
                    message: issue.message,
                })),
            });
        }
        return parsed.data;
    };

    const perform = async <T extends z.ZodType>(request: HttpRequest<T>): Promise<z.infer<T>> => {
        const { signal, timeoutMs = context.requestTimeoutMs } = request;
        if (signal?.aborted) throw abortError(signal);
        let token = await tokenDeadline(readToken(), timeoutMs, signal);
        if (!token) {
            token = await tokenDeadline(refreshOnce(), timeoutMs, signal);
            if (!token) throw new AssureddError({ status: null, code: UNAUTHORIZED, message: 'No access token: the courier is not signed in' });
        }
        try {
            return await send(request, token);
        } catch (error) {
            if (!(error instanceof AssureddError && error.status === 401)) throw error;
            const fresh = await tokenDeadline(refreshOnce(), timeoutMs, signal);
            if (!fresh) throw error;
            return send(request, fresh);
        }
    };

    return {
        async request(request) {
            const { session } = context.storage;
            const interruption = request.isQueued ? outage.signal : undefined;
            const linked = linkSignals([request.signal, session, interruption]);
            try {
                const answer = await perform({ ...request, signal: linked.signal });
                if (session.aborted) throw cancelled('sync.clear()');
                return answer;
            } catch (error) {
                if (session.aborted) throw cancelled('sync.clear()');
                if (interruption?.aborted) throw cancelled('the return of the network');
                throw error;
            } finally {
                linked.release();
            }
        },
        interruptQueued() {
            const interrupted = outage;
            outage = new AbortController();
            interrupted.abort();
        },
    };
}
