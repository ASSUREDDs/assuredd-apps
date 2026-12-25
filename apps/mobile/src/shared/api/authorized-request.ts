import type { z } from 'zod';

import { ApiError, isTransientError, request } from './http';
import { refreshTokens } from './refresh';
import { getTokens, rememberSession } from './token-storage';

let refreshPromise: Promise<string> | null = null;

function refreshOnce(): Promise<string> {
    if (!refreshPromise) {
        refreshPromise = refreshTokens().finally(() => {
            refreshPromise = null;
        });
    }
    return refreshPromise;
}

export async function authorizedRequest<T extends z.ZodType>(
    path: string,
    schema: T,
    init?: RequestInit & { timeoutMs?: number },
): Promise<z.infer<T>> {
    const isSameSession = rememberSession();
    const tokens = await getTokens();

    try {
        return await request(path, schema, { ...init, accessToken: tokens?.accessToken });
    } catch (error) {
        if (error instanceof ApiError && error.status === 401 && isSameSession()) {
            const accessToken = await refreshOnce().catch((refreshError: unknown) => {
                throw isTransientError(refreshError) ? refreshError : error;
            });
            return request(path, schema, { ...init, accessToken });
        }
        throw error;
    }
}
