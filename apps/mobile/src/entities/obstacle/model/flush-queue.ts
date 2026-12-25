import { ApiError, isTransientError } from '@/shared/api/errors';

import type { QueuedAction } from './offline-queue.store';

export interface FlushDeps {
    isSameSession: () => boolean;
    send: (action: QueuedAction) => Promise<void>;
    onDone: (action: QueuedAction) => void;
    onRejected: (action: QueuedAction) => void;
    onRetryLater: (action: QueuedAction) => void;
}

export interface FlushResult {
    delivered: number;
    rejected: number;
    remaining: number;
}

export async function flushQueue(actions: QueuedAction[], deps: FlushDeps): Promise<FlushResult> {
    let delivered = 0;
    let rejected = 0;

    for (let index = 0; index < actions.length; index++) {
        if (!deps.isSameSession()) return { delivered, rejected, remaining: actions.length - index };
        const action = actions[index];

        try {
            await deps.send(action);
            deps.onDone(action);
            delivered++;
        } catch (error) {
            if (error instanceof ApiError && error.status === 404) {
                deps.onDone(action);
                continue;
            }

            if (isTransientError(error) || (error instanceof ApiError && error.status === 401)) {
                deps.onRetryLater(action);
                return { delivered, rejected, remaining: actions.length - index };
            }

            deps.onRejected(action);
            rejected++;
        }
    }

    return { delivered, rejected, remaining: 0 };
}
