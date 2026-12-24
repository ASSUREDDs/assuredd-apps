import type { ClientContext } from './client';
import type { DeliveryTracking } from './deliveries';
import type { AssureddError } from './errors';
import type { HttpClient } from './http';
import { onNetworkReturn } from './network';
import { createStore, patchStore, type ReadableStore, readonly } from './store';
import type { WriteQueue } from './write-queue';

export interface SyncStatus {
    pendingWrites: number;
    pendingDeliveryEvents: number;
    pendingTrackPoints: number;
    lastSyncedAt: string | null;
    lastError: AssureddError | null;
}

export interface SyncModule {
    flush(): Promise<void>;
    readonly status: ReadableStore<SyncStatus>;
    clear(): Promise<void>;
}

interface SyncPart {
    flush(): Promise<void>;
    count(): number;
}

export const SYNC_INTERVAL_MS = 20_000;

const INITIAL_STATUS: SyncStatus = {
    pendingWrites: 0,
    pendingDeliveryEvents: 0,
    pendingTrackPoints: 0,
    lastSyncedAt: null,
    lastError: null,
};

export function createSyncModule(context: ClientContext, http: HttpClient, queue: WriteQueue, tracking: DeliveryTracking): SyncModule {
    const { logger } = context;
    const status = createStore(INITIAL_STATUS, (error) => logger.error('A listener of the sync status failed', error));
    let hasSent = false;
    let hasLost = false;

    const writes: SyncPart = {
        flush: () => queue.flush().catch((error: unknown) => logger.error('Sending the queued writes failed', error)),
        count: () => queue.pending.get().length,
    };
    const deliveries: SyncPart = {
        flush: () => tracking.flush().catch((error: unknown) => logger.error('Sending deliveries failed', error)),
        count: () => tracking.pending.get().events + tracking.pending.get().points,
    };
    const parts = [writes, deliveries];
    const hasPending = () => parts.some((part) => part.count() > 0);

    const refresh = () => {
        const { events, points } = tracking.pending.get();
        const isSynced = hasSent && !hasLost && !hasPending();
        if (!hasPending()) {
            hasSent = false;
            hasLost = false;
        }
        patchStore(status, {
            pendingWrites: writes.count(),
            pendingDeliveryEvents: events,
            pendingTrackPoints: points,
            ...(isSynced && { lastSyncedAt: context.clock().toISOString() }),
        });
    };

    const markSent = () => {
        hasSent = true;
    };

    const showErrorOf = (source: ReadableStore<AssureddError | null>) =>
        source.subscribe(() => {
            hasLost ||= source.get() !== null;
            patchStore(status, { lastError: source.get() });
        });

    const flush = async (): Promise<void> => {
        await Promise.all(parts.map((part) => part.flush()));
    };

    const flushAfterOutage = async (part: SyncPart): Promise<void> => {
        await part.flush();
        if (part.count() > 0) await part.flush();
    };

    const onReturn = (wasOffline: boolean) => {
        if (!wasOffline) return void flush();
        http.interruptQueued();
        for (const part of parts) void flushAfterOutage(part);
    };

    const forget = () => {
        hasSent = false;
        hasLost = false;
        patchStore(status, { lastSyncedAt: null });
    };

    const timer = setInterval(() => void flush(), SYNC_INTERVAL_MS);
    context.onDestroy(() => clearInterval(timer));
    context.onDestroy(onNetworkReturn(context, onReturn));
    context.onDestroy(queue.pending.subscribe(refresh));
    context.onDestroy(tracking.pending.subscribe(refresh));
    context.onDestroy(showErrorOf(queue.lastError));
    context.onDestroy(showErrorOf(tracking.lastError));
    context.onDestroy(queue.onSent(markSent));
    context.onDestroy(tracking.onSent(markSent));
    context.onDestroy(context.storage.onClear(forget));
    void flush();

    return {
        flush,
        status: readonly(status),
        async clear() {
            const stopped = tracking.stopLocation();
            try {
                await context.storage.clear();
            } finally {
                await stopped;
            }
        },
    };
}
