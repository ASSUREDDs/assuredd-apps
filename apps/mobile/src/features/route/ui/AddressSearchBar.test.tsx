import type { AddressSuggestion } from '@app/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { startSession } from '@/shared/api/token-storage';
import { answerWith, hang, mockFetch, offline } from '@/shared/testing/network';

import { CLEAR, FAILED, NOTHING_FOUND, OFFLINE, openSearchBar } from '../testing/search-bar';

const ADDRESS: AddressSuggestion = {
    id: 'W1',
    label: 'Rynok Square 1, Lviv',
    street: 'Rynok Square',
    houseNumber: '1',
    city: 'Lviv',
    point: [24.0315, 49.8419],
};

const found = answerWith(200, { items: [ADDRESS] });
const unavailable = answerWith(503, { code: 'ROUTING_UNAVAILABLE', message: 'Address search is unavailable' });

beforeEach(async () => {
    vi.useFakeTimers();
    await startSession({ accessToken: 'access', refreshToken: 'refresh' });
});

describe('address search: results', () => {
    it('shows the addresses and closes the list after a choice', async () => {
        mockFetch(found);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        expect(bar.texts()).toEqual([ADDRESS.label]);

        await bar.press(ADDRESS.label);
        expect(bar.props.onSelect).toHaveBeenCalledWith(ADDRESS);
        expect(bar.texts()).toEqual([]);
    });

    it('says when nothing is found', async () => {
        mockFetch(answerWith(200, { items: [] }));
        const bar = await openSearchBar();
        await bar.type('Rynok');

        expect(bar.texts()).toEqual(NOTHING_FOUND);
    });

    it('keeps the list when its later update fails', async () => {
        mockFetch(found);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        await bar.type('Ry');
        vi.setSystemTime(Date.now() + 6 * 60 * 1000);
        const fetch = mockFetch(unavailable);
        await bar.type('Rynok');

        expect(fetch).toHaveBeenCalledOnce();
        expect(bar.texts()).toEqual([ADDRESS.label]);
    });
});

describe('address search: errors', () => {
    it('shows a failure after one request, and the retry button works', async () => {
        const fetch = mockFetch(unavailable);
        const bar = await openSearchBar();
        await bar.type('Rynok', 10_000);
        expect(bar.texts()).toEqual(FAILED);
        expect(bar.isLoading()).toBe(false);
        expect(fetch).toHaveBeenCalledOnce();

        mockFetch(found);
        await bar.press(FAILED[1]);
        expect(bar.texts()).toEqual([ADDRESS.label]);
    });

    it('shows progress instead of the message during a retry', async () => {
        mockFetch(unavailable);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        mockFetch(hang);
        await bar.press(FAILED[1]);

        expect(bar.texts()).toEqual([]);
        expect(bar.isLoading()).toBe(true);
    });

    it('tells about a lost connection', async () => {
        mockFetch(offline);
        const bar = await openSearchBar();
        await bar.type('Rynok');

        expect(bar.texts()).toEqual(OFFLINE);
    });

    it('stops waiting for the server after 8 seconds', async () => {
        mockFetch(hang);
        const bar = await openSearchBar();
        await bar.type('Rynok', 7_500);
        expect(bar.texts()).toEqual([]);

        await bar.wait(1_000);
        expect(bar.texts()).toEqual(OFFLINE);
    });
});

describe('address search: when the message disappears', () => {
    it('hides while the courier types on', async () => {
        mockFetch(unavailable);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        await bar.type('Rynok 1', 50);
        expect(bar.texts()).toEqual([]);

        await bar.type('Ry');
        expect(bar.texts()).toEqual([]);
        expect(bar.isLoading()).toBe(false);
    });

    it('hides after the field is cleared', async () => {
        mockFetch(unavailable);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        await bar.press(CLEAR);

        expect(bar.texts()).toEqual([]);
        expect(bar.props.onClear).toHaveBeenCalledOnce();
    });

    it('does not return when a destination is set and removed, until the field is focused', async () => {
        mockFetch(unavailable);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        await bar.change({ destinationLabel: 'Point on the map' });
        expect(bar.texts()).toEqual([]);
        await bar.change({ destinationLabel: null });
        expect(bar.texts()).toEqual([]);

        await bar.focus();
        expect(bar.texts()).toEqual(FAILED);
    });
});

describe('address search: requests', () => {
    it('does not search again after a few metres of walking', async () => {
        const fetch = mockFetch(unavailable);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        await bar.change({ near: [24.0316, 49.8421] });

        expect(bar.texts()).toEqual(FAILED);
        expect(fetch).toHaveBeenCalledOnce();
        expect(fetch.mock.calls[0][0]).toMatch(/lng=24\.032&lat=49\.842$/);
    });

    it('cancels outdated searches', async () => {
        const fetch = mockFetch(hang);
        const bar = await openSearchBar();
        await bar.type('Rynok');
        await bar.type('Rynok 1');
        await bar.type('Rynok 12');

        expect(fetch.mock.calls.map(([, { signal }]) => signal?.aborted)).toEqual([true, true, false]);
    });

    it('cuts the query to the limit of the API', async () => {
        const fetch = mockFetch(found);
        const bar = await openSearchBar();
        await bar.type('R'.repeat(130));

        expect(new URL(fetch.mock.calls[0][0]).searchParams.get('q')).toHaveLength(120);
    });
});
