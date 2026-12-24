export type IdempotencyClaim =
    | { state: 'claimed' }
    | { state: 'replay'; status: number; body: unknown }
    | { state: 'in_flight' }
    | { state: 'mismatch' };

export interface IdempotencyStore {
    claim(userId: string, key: string, requestHash: string): Promise<IdempotencyClaim>;
    complete(userId: string, key: string, status: number, body: unknown): Promise<void>;
    release(userId: string, key: string): Promise<void>;
}

export const IDEMPOTENCY_STORE = Symbol('IdempotencyStore');
