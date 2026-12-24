import type { ApiErrorIssue } from '@app/contracts';

export interface AssureddErrorInit {
    status: number | null;
    code: string;
    message: string;
    issues?: ApiErrorIssue[];
    details?: Record<string, unknown>;
    cause?: unknown;
}

export const NETWORK_ERROR = 'NETWORK_ERROR';
export const INVALID_RESPONSE = 'INVALID_RESPONSE';
export const UNAUTHORIZED = 'UNAUTHORIZED';
export const OBSTACLE_NOT_FOUND = 'OBSTACLE_NOT_FOUND';

export class AssureddError extends Error {
    readonly status: number | null;
    readonly code: string;
    declare readonly issues?: ApiErrorIssue[];
    readonly details: Record<string, unknown>;

    constructor(init: AssureddErrorInit) {
        super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
        this.name = 'AssureddError';
        this.status = init.status;
        this.code = init.code;
        if (init.issues) this.issues = init.issues;
        this.details = init.details ?? {};
    }
}

export function isNetworkError(error: unknown): boolean {
    return error instanceof AssureddError && error.code === NETWORK_ERROR;
}

export function isSignedOut(error: AssureddError): boolean {
    return (error.status === 401 || error.code === UNAUTHORIZED) && error.cause === undefined;
}

export function isUndelivered(error: unknown): boolean {
    if (!(error instanceof AssureddError)) return true;
    if (isTransientError(error) || error.status === 401 || error.code === UNAUTHORIZED) return true;
    return error.code === INVALID_RESPONSE && !error.issues;
}

export function isTransientError(error: unknown): boolean {
    if (!(error instanceof AssureddError)) return false;
    if (error.code === NETWORK_ERROR || error.code === 'IDEMPOTENCY_IN_PROGRESS') return true;
    const status = error.status ?? 0;
    return status >= 500 || status === 408 || status === 429;
}
