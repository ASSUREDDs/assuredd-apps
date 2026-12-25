import { IDEMPOTENCY_KEY_HEADER } from '@app/contracts';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearTokens, startSession } from '@/shared/api/token-storage';
import { fileStorage } from '@/shared/lib/file-storage';
import { UNSENT_DATA_MAX_AGE_MS } from '@/shared/lib/unsent-data';
import { answerWith, breakBody, mockFetch, offline } from '@/shared/testing/network';
import { returnToApp } from '@/shared/testing/react-native';
import { advance, renderHook } from '@/shared/testing/render';

import { OBSTACLE, OBSTACLE_INPUT } from '../testing/obstacle';
import { deleteOldActions, type QueuedAction, useOfflineQueue } from './offline-queue.store';
import { dismissRejected, useOfflineSync, useQueueStatus } from './use-offline-sync';
import { useCreateObstacle, useRemoveObstacle, useVoteObstacle } from './use-obstacles';

const USER_ID = 'courier-1';
const RETRY_INTERVAL_MS = 15_000;
const ALL_ACTIONS = ['create', 'vote', 'remove'];

function useQueue() {
    useOfflineSync(USER_ID);
    return { create: useCreateObstacle(USER_ID), vote: useVoteObstacle(USER_ID), remove: useRemoveObstacle(USER_ID) };
}

async function actOffline(answer: () => Promise<Response> = offline) {
    const fetch = mockFetch(answer);
    const hook = await renderHook(useQueue);
    await act(async () => {
        await hook.current.create.mutateAsync({ input: OBSTACLE_INPUT, idempotencyKey: 'create-1' });
        await hook.current.vote.mutateAsync({ id: OBSTACLE.id, vote: 'still_relevant' });
        await hook.current.remove.mutateAsync('obstacle-2');
    });
    return fetch;
}

async function returnAndWait() {
    returnToApp();
    await advance(100);
}

async function readFile() {
    const saved = JSON.parse((await fileStorage.getItem('obstacle-queue')) ?? 'null');
    return saved.state.items.map(({ type }: QueuedAction) => type);
}

function describeCall([url, { method, headers }]: [string, RequestInit]) {
    return { request: `${method} ${url.replace('http://api.test/v1', '')}`, key: (headers as Record<string, string>)[IDEMPOTENCY_KEY_HEADER] };
}

const acceptAll = async (_url: string, { method }: RequestInit) =>
    method === 'DELETE' ? new Response(null, { status: 204 }) : answerWith(200, OBSTACLE)();

const queue = () => useOfflineQueue.getState();

beforeEach(async () => {
    vi.useFakeTimers();
    await startSession({ accessToken: 'access', refreshToken: 'refresh' });
    useOfflineQueue.setState({ items: [], rejected: {}, isSyncing: false });
});

describe('obstacle queue without a connection', () => {
    it.each([
        ['no connection', offline],
        ['a lost answer', breakBody],
    ])('keeps the actions in the file on the phone: %s', async (_, answer) => {
        await actOffline(answer);
        await advance(RETRY_INTERVAL_MS + 100);

        expect(await readFile()).toEqual(ALL_ACTIONS);
        expect(queue().items[0].attempts).toBeGreaterThan(0);
        expect(queue().rejected).toEqual({});
    });

    it.each([
        ['after 15 seconds', () => advance(RETRY_INTERVAL_MS + 100)],
        ['when the courier returns to the app', returnAndWait],
    ])('repeats the same requests with the same keys %s', async (_, wait) => {
        const lost = await actOffline(breakBody);
        const repeated = mockFetch(acceptAll);
        await wait();

        const sent = repeated.mock.calls.filter(([, { method }]) => method !== 'GET').map(describeCall);
        expect(sent).toEqual(lost.mock.calls.map(describeCall));
        expect(sent.map(({ request }) => request)).toEqual([
            'POST /obstacles',
            `POST /obstacles/${OBSTACLE.id}/votes`,
            'DELETE /obstacles/obstacle-2',
        ]);
        expect(sent.slice(0, 2).map(({ key }) => key)).toEqual(['create-1', expect.any(String)]);
        expect(await readFile()).toEqual([]);
        expect(queue().rejected).toEqual({});
    });

    it('waits for the next sign-in when the tokens are gone', async () => {
        await actOffline();
        await clearTokens();
        mockFetch(answerWith(401, { code: 'UNAUTHORIZED', message: 'Expired' }));
        await advance(RETRY_INTERVAL_MS + 100);

        expect(await readFile()).toEqual(ALL_ACTIONS);
    });

    it('drops the actions that the server refuses and counts them', async () => {
        await actOffline();
        mockFetch(answerWith(403, { code: 'FORBIDDEN', message: 'Not yours' }));
        await advance(RETRY_INTERVAL_MS + 100);

        expect(await readFile()).toEqual([]);
        expect(queue().rejected).toEqual({ [USER_ID]: 3 });
    });
});

describe('old obstacle changes', () => {
    const NOW = new Date('2026-01-10T10:00:00.000Z');

    async function saveQueue(userId: string, ages: Record<string, number>) {
        vi.setSystemTime(NOW);
        const { enqueue } = queue();
        for (const [id, ageMs] of Object.entries(ages)) {
            enqueue(userId, { type: 'remove', obstacleId: id }, id, new Date(NOW.getTime() - ageMs));
        }
        await advance(0);
    }

    async function readIds() {
        const saved = JSON.parse((await fileStorage.getItem('obstacle-queue')) ?? 'null');
        return saved.state.items.map(({ id }: QueuedAction) => id);
    }

    it('are deleted from the file, whoever is signed in', async () => {
        await saveQueue('courier-2', { old: UNSENT_DATA_MAX_AGE_MS + 1, recent: UNSENT_DATA_MAX_AGE_MS });
        deleteOldActions();
        await advance(0);

        expect(await readIds()).toEqual(['recent']);
    });

    it('are shown as not saved only to the courier who made them', async () => {
        await saveQueue(USER_ID, { first: UNSENT_DATA_MAX_AGE_MS + 1, second: UNSENT_DATA_MAX_AGE_MS + 1 });
        await saveQueue('courier-2', { foreign: UNSENT_DATA_MAX_AGE_MS + 1 });
        deleteOldActions();
        const mine = await renderHook(() => useQueueStatus(USER_ID));
        const foreign = await renderHook(() => useQueueStatus('courier-2'));
        expect([mine.current.rejectedCount, foreign.current.rejectedCount]).toEqual([2, 1]);

        act(() => dismissRejected(USER_ID));
        expect([mine.current.rejectedCount, foreign.current.rejectedCount]).toEqual([0, 1]);
    });

    it('are deleted once the file is read at the start of the app', async () => {
        await saveQueue(USER_ID, { old: UNSENT_DATA_MAX_AGE_MS + 1, recent: 0 });
        const saved = (await fileStorage.getItem('obstacle-queue')) ?? '';
        useOfflineQueue.setState({ items: [] });
        await advance(0);
        await fileStorage.setItem('obstacle-queue', saved);

        const reading = useOfflineQueue.persist.rehydrate();
        deleteOldActions();
        await reading;
        await advance(0);

        expect(await readIds()).toEqual(['recent']);
    });

    it('are never sent', async () => {
        await saveQueue(USER_ID, { old: UNSENT_DATA_MAX_AGE_MS + 1, recent: 0 });
        const fetch = mockFetch(acceptAll);
        await renderHook(useQueue);
        await advance(100);

        expect(fetch.mock.calls.filter(([, { method }]) => method === 'DELETE').map(([url]) => url.split('/').pop())).toEqual(['recent']);
    });
});
