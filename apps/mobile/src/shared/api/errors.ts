export class ApiError extends Error {
    constructor(
        public readonly status: number,
        message: string,
        public readonly code?: string,
    ) {
        super(message);
    }
}

export class NetworkError extends Error {
    constructor(message: string, options?: { cause: unknown }) {
        super(message, options);
    }
}

export class TokenStorageError extends Error {
    constructor(cause: unknown) {
        super('The token storage is not available', { cause });
    }
}

export function isNetworkError(error: unknown): boolean {
    return error instanceof NetworkError;
}

export function isTransientError(error: unknown): boolean {
    if (isNetworkError(error) || error instanceof TokenStorageError) return true;
    if (error instanceof ApiError) {
        return error.status >= 500 || error.status === 408 || error.status === 429 || error.code === 'IDEMPOTENCY_IN_PROGRESS';
    }
    return false;
}
