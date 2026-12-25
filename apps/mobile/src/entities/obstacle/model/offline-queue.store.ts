import type { CreateObstacleRequest, ObstacleVote } from '@app/contracts';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { fileStorage } from '@/shared/lib/file-storage';
import { isTooOld } from '@/shared/lib/unsent-data';

interface QueuedBase {
    id: string;
    userId: string;
    createdAt: string;
    attempts: number;
}

export type QueuedAction =
    | (QueuedBase & { type: 'create'; idempotencyKey: string; input: CreateObstacleRequest })
    | (QueuedBase & { type: 'vote'; idempotencyKey: string; obstacleId: string; vote: ObstacleVote })
    | (QueuedBase & { type: 'remove'; obstacleId: string });

export type NewQueuedAction = QueuedAction extends infer A ? (A extends QueuedBase ? Omit<A, keyof QueuedBase> : never) : never;

interface OfflineQueueState {
    items: QueuedAction[];
    rejected: Record<string, number>;
    isSyncing: boolean;
    enqueue: (userId: string, action: NewQueuedAction, id: string, now: Date) => void;
    remove: (id: string) => void;
    reject: (items: QueuedAction[]) => void;
    bumpAttempts: (id: string) => void;
    clearRejected: (userId: string) => void;
    setSyncing: (isSyncing: boolean) => void;
}

export const useOfflineQueue = create<OfflineQueueState>()(
    persist(
        (set) => ({
            items: [],
            rejected: {},
            isSyncing: false,
            enqueue: (userId, action, id, now) =>
                set((state) =>
                    state.items.some((item) => item.id === id)
                        ? state
                        : { items: [...state.items, { ...action, id, userId, createdAt: now.toISOString(), attempts: 0 } as QueuedAction] },
                ),
            remove: (id) => set((state) => ({ items: state.items.filter((item) => item.id !== id) })),
            reject: (items) =>
                set((state) => {
                    const ids = items.map(({ id }) => id);
                    const rejected = { ...state.rejected };
                    for (const { userId } of items) rejected[userId] = (rejected[userId] ?? 0) + 1;
                    return { items: state.items.filter(({ id }) => !ids.includes(id)), rejected };
                }),
            bumpAttempts: (id) =>
                set((state) => ({ items: state.items.map((item) => (item.id === id ? { ...item, attempts: item.attempts + 1 } : item)) })),
            clearRejected: (userId) => set((state) => ({ rejected: { ...state.rejected, [userId]: 0 } })),
            setSyncing: (isSyncing) => set({ isSyncing }),
        }),
        {
            name: 'obstacle-queue',
            version: 1,
            storage: createJSONStorage(() => fileStorage),
            partialize: (state) => ({ items: state.items, rejected: state.rejected }),
        },
    ),
);

export function deleteOldActions(): void {
    const run = () => {
        const { items, reject } = useOfflineQueue.getState();
        const now = new Date();
        const old = items.filter(({ createdAt }) => isTooOld(createdAt, now));
        if (old.length > 0) reject(old);
    };
    if (useOfflineQueue.persist.hasHydrated()) return run();

    const unsubscribe = useOfflineQueue.persist.onFinishHydration(() => {
        unsubscribe();
        run();
    });
}
