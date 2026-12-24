import {
    type CreateEntranceRequest,
    type CreateObstacleRequest,
    type Entrance,
    EntranceSchema,
    type Obstacle,
    ObstacleSchema,
    type ObstacleVote,
    ObstacleVoteSchema,
} from '@app/contracts';
import { z } from 'zod';

import type { ClientContext } from './client';
import type { DurableEntryDefinition } from './durable';
import { AssureddError, isUndelivered, OBSTACLE_NOT_FOUND } from './errors';
import type { HttpClient } from './http';
import { createStore, type ReadableStore,readonly } from './store';

export const QUEUED_WRITE_TIMEOUT_MS = 8_000;
export const LOCAL_ID_PREFIX = 'local:';

export type WriteAction =
    | { type: 'create_obstacle'; input: CreateObstacleRequest }
    | { type: 'vote_obstacle'; obstacleId: string; vote: ObstacleVote }
    | { type: 'remove_obstacle'; obstacleId: string }
    | { type: 'create_entrance'; input: CreateEntranceRequest };

export interface WriteValues {
    create_obstacle: Obstacle;
    vote_obstacle: Obstacle;
    remove_obstacle: void;
    create_entrance: Entrance;
}

export type QueuedWrite = WriteAction & { localId: string; idempotencyKey: string; createdAt: string };

export type WriteResult<T> = { status: 'sent'; value: T } | { status: 'queued'; localId: string };

export interface AppliedWrite {
    write: QueuedWrite;
    value: unknown;
    gone: boolean;
}

export interface WriteQueue {
    readonly pending: ReadableStore<readonly QueuedWrite[]>;
    readonly lastError: ReadableStore<AssureddError | null>;
    onApplied(listener: (applied: AppliedWrite) => void): () => void;
    submit<A extends WriteAction>(action: A): Promise<WriteResult<WriteValues[A['type']]>>;
    flush(): Promise<void>;
    clear(): Promise<void>;
}

interface Waiter {
    sent(value: unknown): void;
    queued(): void;
    refused(error: AssureddError): void;
}

type DrainOutcome = 'empty' | 'waiting';

const queuedFields = { localId: z.string(), idempotencyKey: z.string(), createdAt: z.string() };
const requestBody = <T>() => z.custom<T>((value) => typeof value === 'object' && value !== null);

const queueDefinition: DurableEntryDefinition<readonly QueuedWrite[]> = {
    schema: z.array(
        z.discriminatedUnion('type', [
            z.object({ type: z.literal('create_obstacle'), input: requestBody<CreateObstacleRequest>(), ...queuedFields }),
            z.object({ type: z.literal('vote_obstacle'), obstacleId: z.string(), vote: ObstacleVoteSchema, ...queuedFields }),
            z.object({ type: z.literal('remove_obstacle'), obstacleId: z.string(), ...queuedFields }),
            z.object({ type: z.literal('create_entrance'), input: requestBody<CreateEntranceRequest>(), ...queuedFields }),
        ]),
    ),
    fallback: [],
};

function targets(write: QueuedWrite, localId: string): write is Extract<QueuedWrite, { obstacleId: string }> {
    return 'obstacleId' in write && write.obstacleId === localId;
}

export function createWriteQueue(context: ClientContext, http: HttpClient): WriteQueue {
    const { logger } = context;
    const entry = context.storage.entry('write-queue', queueDefinition);
    const pending = createStore<readonly QueuedWrite[]>([]);
    const lastError = createStore<AssureddError | null>(null, (error) => logger.error('A listener of the last error failed', error));
    const waiters = new Map<string, Waiter>();
    const appliedListeners = new Set<(applied: AppliedWrite) => void>();
    const createdIds = new Map<string, string>();
    const timeoutMs = Math.min(QUEUED_WRITE_TIMEOUT_MS, context.requestTimeoutMs);
    let running: Promise<void> | null = null;
    let requestedAgain = false;

    const read = async (): Promise<readonly QueuedWrite[]> => {
        const writes = await entry.read();
        pending.set(writes);
        return writes;
    };

    const change = async (update: (writes: readonly QueuedWrite[]) => readonly QueuedWrite[]): Promise<void> => {
        pending.set(await entry.update(update));
    };

    const releaseWaiters = () => {
        for (const waiter of [...waiters.values()]) waiter.queued();
    };

    const send = (write: QueuedWrite): Promise<unknown> => {
        const common = { idempotencyKey: write.idempotencyKey, timeoutMs };
        switch (write.type) {
            case 'create_obstacle':
                return http.request({ ...common, method: 'POST', path: '/obstacles', schema: ObstacleSchema, body: write.input });
            case 'vote_obstacle':
                return http.request({
                    ...common,
                    method: 'POST',
                    path: `/obstacles/${encodeURIComponent(write.obstacleId)}/votes`,
                    schema: ObstacleSchema,
                    body: { vote: write.vote },
                });
            case 'remove_obstacle':
                return http.request({
                    ...common,
                    method: 'DELETE',
                    path: `/obstacles/${encodeURIComponent(write.obstacleId)}`,
                    schema: z.null().transform(() => undefined),
                });
            case 'create_entrance':
                return http.request({ ...common, method: 'POST', path: '/entrances', schema: EntranceSchema, body: write.input });
        }
    };

    const forget = async (write: QueuedWrite): Promise<QueuedWrite[]> => {
        const orphans: QueuedWrite[] = [];
        const createdId = createdIds.get(write.localId);
        await change((writes) =>
            writes.flatMap((other): QueuedWrite[] => {
                if (other.localId === write.localId) return [];
                if (!targets(other, write.localId)) return [other];
                if (createdId) return [{ ...other, obstacleId: createdId }];
                orphans.push(other);
                return [];
            }),
        );
        return orphans;
    };

    const withServerId = (write: QueuedWrite, writes: readonly QueuedWrite[]): QueuedWrite => {
        if (!('obstacleId' in write) || !write.obstacleId.startsWith(LOCAL_ID_PREFIX)) return write;
        const createdId = createdIds.get(write.obstacleId);
        if (createdId) return { ...write, obstacleId: createdId };
        if (writes.some((other) => other.type === 'create_obstacle' && other.localId === write.obstacleId)) return write;
        throw new AssureddError({ status: null, code: OBSTACLE_NOT_FOUND, message: `No obstacle is waiting as "${write.obstacleId}"` });
    };

    const announce = (applied: AppliedWrite) => {
        for (const listener of [...appliedListeners]) {
            try {
                listener(applied);
            } catch (error) {
                logger.error('A listener of applied writes failed', error);
            }
        }
    };

    const deliver = async (write: QueuedWrite): Promise<'handled' | 'waiting'> => {
        let value: unknown;
        let refusal: AssureddError | null = null;
        try {
            value = await send(write);
        } catch (error) {
            if (isUndelivered(error)) {
                if (!(error instanceof AssureddError)) logger.warn(`Sending "${write.type}" failed and will be retried`, error);
                return 'waiting';
            }
            refusal = error as AssureddError;
        }

        if (!refusal && write.type === 'create_obstacle') createdIds.set(write.localId, (value as Obstacle).id);
        const orphans = await forget(write);

        const waiter = waiters.get(write.localId);
        const obstacleIsGone = refusal?.code === OBSTACLE_NOT_FOUND && 'obstacleId' in write;
        if (!refusal || obstacleIsGone) announce({ write, value, gone: obstacleIsGone });
        if (!refusal || (obstacleIsGone && write.type === 'remove_obstacle')) {
            waiter?.sent(value);
        } else if (waiter) {
            waiter.refused(refusal);
        } else if (!obstacleIsGone) {
            logger.warn(`The server refused a queued "${write.type}" and it was dropped`, refusal);
            lastError.set(refusal);
        }
        for (const orphan of orphans) {
            if (refusal && orphan.type === 'vote_obstacle') waiters.get(orphan.localId)?.refused(refusal);
            else waiters.get(orphan.localId)?.sent(undefined);
        }
        return 'handled';
    };

    const sendAll = async (): Promise<DrainOutcome> => {
        for (;;) {
            if (context.destroyed) return 'waiting';
            const [next] = await read();
            if (!next) return 'empty';
            if (context.destroyed || (await deliver(next)) === 'waiting') return 'waiting';
        }
    };

    const drain = async (): Promise<void> => {
        try {
            let outcome: DrainOutcome;
            do {
                requestedAgain = false;
                outcome = await sendAll();
            } while (requestedAgain && outcome === 'empty');
            if (outcome === 'waiting') releaseWaiters();
        } catch (error) {
            releaseWaiters();
            throw error;
        } finally {
            running = null;
        }
    };

    const flush = (): Promise<void> => {
        if (running) {
            requestedAgain = true;
            return running;
        }
        running = drain();
        return running;
    };

    const logStorageError = (error: unknown) => logger.error('The queue of pending writes could not be read or saved', error);

    context.onDestroy(releaseWaiters);
    read().catch(logStorageError);

    return {
        pending: readonly(pending),
        lastError: readonly(lastError),
        flush,
        onApplied(listener) {
            appliedListeners.add(listener);
            return () => {
                appliedListeners.delete(listener);
            };
        },
        async submit<A extends WriteAction>(action: A) {
            type Result = WriteResult<WriteValues[A['type']]>;
            const idempotencyKey = context.randomUUID();
            const localId = `${LOCAL_ID_PREFIX}${idempotencyKey}`;
            const write: QueuedWrite = {
                ...(JSON.parse(JSON.stringify(action)) as WriteAction),
                localId,
                idempotencyKey,
                createdAt: context.clock().toISOString(),
            };

            let stopWaiting = () => {};
            const result = new Promise<Result>((resolve, reject) => {
                const timer = setTimeout(() => waiters.get(localId)?.queued(), timeoutMs);
                stopWaiting = () => {
                    clearTimeout(timer);
                    waiters.delete(localId);
                };
                waiters.set(localId, {
                    sent: (value) => {
                        stopWaiting();
                        resolve({ status: 'sent', value: value as WriteValues[A['type']] });
                    },
                    queued: () => {
                        stopWaiting();
                        resolve({ status: 'queued', localId });
                    },
                    refused: (error) => {
                        stopWaiting();
                        reject(error);
                    },
                });
            });
            result.catch(() => undefined);

            try {
                await change((writes) => [...writes, withServerId(write, writes)]);
            } catch (error) {
                stopWaiting();
                throw error;
            }
            flush().catch(logStorageError);
            return result;
        },
        async clear() {
            await change((writes) => (writes.length === 0 ? writes : []));
            lastError.set(null);
        },
    };
}
