import type { ApiErrorIssue } from '@app/contracts';

export const NETWORK_ERROR = 'NETWORK_ERROR';
export const INVALID_RESPONSE = 'INVALID_RESPONSE';
export const UNAUTHORIZED = 'UNAUTHORIZED';

export interface AssuredErrorInit {
    status: number | null;
    code: string;
    message: string;
    issues?: ApiErrorIssue[];
    details?: Record<string, unknown>;
    cause?: unknown;
}

export class AssuredError extends Error {
    readonly status: number | null;
    readonly code: string;
    declare readonly issues?: ApiErrorIssue[];
    readonly details: Record<string, unknown>;

    constructor(init: AssuredErrorInit) {
        super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
        this.name = 'AssuredError';
        this.status = init.status;
        this.code = init.code;
        if (init.issues) this.issues = init.issues;
        this.details = init.details ?? {};
    }
}

export function isNetworkError(error: unknown): boolean {
    return error instanceof AssuredError && error.code === NETWORK_ERROR;
}

export function isTransientError(error: unknown): boolean {
    if (!(error instanceof AssuredError)) return false;
    if (error.code === NETWORK_ERROR || error.code === 'IDEMPOTENCY_IN_PROGRESS') return true;
    const status = error.status ?? 0;
    return status >= 500 || status === 408 || status === 429;
}
