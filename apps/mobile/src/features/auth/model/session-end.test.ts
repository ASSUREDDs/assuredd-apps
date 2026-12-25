import { act } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';

import { useOfflineQueue } from '@/entities/obstacle/model/offline-queue.store';
import { useOfflineSync } from '@/entities/obstacle/model/use-offline-sync';
import { useCreateObstacle } from '@/entities/obstacle/model/use-obstacles';
import { OBSTACLE, OBSTACLE_INPUT } from '@/entities/obstacle/testing/obstacle';
import { useSessionStore, useSessionUserId } from '@/entities/session/session.store';
import { OTHER_USER, rejectSession, signIn, USER } from '@/entities/session/testing/session';
import { fileStorage } from '@/shared/lib/file-storage';
import { answerWith, mockFetch, offline, pauseAnswer } from '@/shared/testing/network';
import { advance, renderHook } from '@/shared/testing/render';

const RETRY_INTERVAL_MS = 15_000;

function useApp() {
    const userId = useSessionUserId();
    useOfflineSync(userId);
    return useCreateObstacle(USER.id);
}

async function readQueue() {
    const saved = JSON.parse((await fileStorage.getItem('obstacle-queue')) ?? 'null');
    return saved.state.items.map(({ idempotencyKey }: { idempotencyKey: string }) => idempotencyKey);
}

beforeEach(async () => {
    vi.useFakeTimers();
    await signIn();
    useOfflineQueue.setState({ items: [], rejectedCount: 0, isSyncing: false });

    mockFetch(offline);
    const app = await renderHook(useApp);
    await act(async () => {
        await app.current.mutateAsync({ input: OBSTACLE_INPUT, idempotencyKey: 'create-1' });
    });
    mockFetch(rejectSession);
    await advance(RETRY_INTERVAL_MS + 100);
});

it('ends the session at once and keeps the obstacle on the phone', async () => {
    expect(useSessionStore.getState()).toMatchObject({ status: 'unauthenticated', isExpired: true });
    expect(await readQueue()).toEqual(['create-1']);
});

it('sends the obstacle after the same courier signs in', async () => {
    const fetch = mockFetch(answerWith(200, OBSTACLE));
    await act(() => signIn());
    await advance(100);

    expect(fetch.mock.calls.filter(([, { method }]) => method === 'POST')).toHaveLength(1);
    expect(await readQueue()).toEqual([]);
    expect(useOfflineQueue.getState().rejectedCount).toBe(0);
});

it('does not send the obstacle for another courier', async () => {
    const fetch = mockFetch(answerWith(200, OBSTACLE));
    await act(() => signIn(OTHER_USER));
    await advance(RETRY_INTERVAL_MS + 100);

    expect(fetch).not.toHaveBeenCalled();
    expect(await readQueue()).toEqual(['create-1']);
});

it('stops the queue when another courier signs in during a request', async () => {
    act(() => {
        useOfflineQueue.setState(({ items: [item] }) => ({ items: [item, { ...item, id: 'second' }] }));
    });
    const answer = pauseAnswer(answerWith(200, OBSTACLE));
    const fetch = mockFetch(answer.wait);
    await act(() => signIn());
    await advance(100);

    await act(() => signIn(OTHER_USER));
    answer.release();
    await advance(100);

    expect(fetch.mock.calls.filter(([, { method }]) => method === 'POST')).toHaveLength(1);
    expect(await readQueue()).toEqual(['create-1']);
});
