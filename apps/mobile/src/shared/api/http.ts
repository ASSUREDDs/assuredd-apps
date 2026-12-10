import { API_BASE_PATH } from '@app/contracts';
import { z } from 'zod';

import { API_URL } from '../config/env';
import { ApiError } from './errors';

export { ApiError, isNetworkError, isTransientError } from './errors';

export const NoContentSchema = z.null();

interface RequestOptions extends RequestInit {
    accessToken?: string;
    /** Overrides the default 15 s. Writes that can be queued for later use a shorter one. */
    timeoutMs?: number;
}

const REQUEST_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
        return await fetch(url, { signal: controller.signal, ...init });
    } finally {
        clearTimeout(timeout);
    }
}

export async function request<T extends z.ZodType>(
    path: string,
    schema: T,
    init?: RequestOptions,
): Promise<z.infer<T>> {
    const { accessToken, headers, timeoutMs = REQUEST_TIMEOUT_MS, ...rest } = init ?? {};

    const res = await fetchWithTimeout(`${API_URL}${API_BASE_PATH}${path}`, {
        ...rest,
        headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            ...headers,
        },
    }, timeoutMs);

    const body = await res.json().catch(() => null);

    if (!res.ok) {
        throw new ApiError(res.status, body?.message ?? 'Request failed', body?.code);
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
        throw new Error(`The response does not comply with the contract: ${parsed.error.issues[0].message}`);
    }

    return parsed.data;
}
