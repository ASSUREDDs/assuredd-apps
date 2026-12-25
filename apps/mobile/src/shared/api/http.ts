import { API_BASE_PATH } from '@app/contracts';
import type { z } from 'zod';

import { API_URL } from '../config/env';
import { ApiError, NetworkError } from './errors';

export { ApiError, isNetworkError, isTransientError } from './errors';

interface RequestOptions extends RequestInit {
    accessToken?: string;
    timeoutMs?: number;
}

interface Answer {
    status: number;
    ok: boolean;
    text: string;
}

const REQUEST_TIMEOUT_MS = 15_000;

async function send(url: string, { signal, ...init }: RequestInit, timeoutMs: number): Promise<Answer> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = setTimeout(abort, timeoutMs);
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort);

    try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        return { status: res.status, ok: res.ok, text: res.status === 204 ? '' : await res.text() };
    } catch (cause) {
        if (signal?.aborted) throw cause;
        throw new NetworkError(controller.signal.aborted ? 'The request timed out' : 'The request failed', { cause });
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
    }
}

function parseJson(text: string) {
    if (text === '') return null;
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

export async function request<T extends z.ZodType>(
    path: string,
    schema: T,
    init?: RequestOptions,
): Promise<z.infer<T>> {
    const { accessToken, headers, timeoutMs = REQUEST_TIMEOUT_MS, ...rest } = init ?? {};

    const { status, ok, text } = await send(`${API_URL}${API_BASE_PATH}${path}`, {
        ...rest,
        headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            ...headers,
        },
    }, timeoutMs);

    const body = parseJson(text);

    if (!ok) {
        throw new ApiError(status, body?.message ?? 'Request failed', body?.code);
    }
    if (body === undefined) {
        throw new NetworkError('The answer did not come from the API');
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
        throw new Error(`The response does not comply with the contract: ${parsed.error.issues[0].message}`);
    }

    return parsed.data;
}
