export class ApiError extends Error {
    constructor(
        public readonly status: number,
        message: string,
        public readonly code?: string,
    ) {
        super(message);
    }
}

export function isNetworkError(error: unknown): boolean {
    if (error instanceof ApiError) return false;
    if (error instanceof Error) {
        return error.name === 'AbortError' || /network request failed|failed to fetch|load failed|timed out/i.test(error.message);
    }
    return false;
}

export function isTransientError(error: unknown): boolean {
    if (isNetworkError(error)) return true;
    if (error instanceof ApiError) {
        return error.status >= 500 || error.status === 408 || error.status === 429 || error.code === 'IDEMPOTENCY_IN_PROGRESS';
    }
    return false;
}
