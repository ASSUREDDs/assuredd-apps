import type { Obstacle } from '@app/contracts';
import { describe, expect, it } from 'vitest';

import {
    applyVote,
    type KnownObstacles,
    knownObstaclesIn,
    MAX_KNOWN_OBSTACLES,
    mergeKnown,
    type SearchArea,
    SERVER_SEARCH_LIMIT,
} from './known-obstacles';
import { fakeObstacle } from './testing';

const now = new Date('2026-01-02T00:00:00.000Z');
const area: SearchArea = { type: 'bbox', west: 30, south: 50, east: 31, north: 51 };
const outside = { center: [32, 50.4] as [number, number] };
const known = (...list: Obstacle[]): KnownObstacles => Object.fromEntries(list.map((obstacle) => [obstacle.id, obstacle]));
const ids = (items: KnownObstacles) => Object.keys(items).sort();

describe('mergeKnown', () => {
    it('forgets what the server no longer returns for the area and keeps the rest', () => {
        const gone = fakeObstacle(1);
        const elsewhere = fakeObstacle(2, outside);
        const fresh = fakeObstacle(3);

        expect(ids(mergeKnown(known(gone, elsewhere), { area }, [fresh], now))).toEqual([elsewhere.id, fresh.id]);
    });

    it('takes the newer copy from the server', () => {
        const old = fakeObstacle(1);
        const updated = fakeObstacle(1, { comment: 'locked' });
        expect(mergeKnown(known(old), { area }, [updated], now)[old.id]).toEqual(updated);
    });

    it('forgets expired obstacles everywhere', () => {
        const expired = fakeObstacle(1, { ...outside, expiresAt: '2026-01-01T12:00:00.000Z' });
        const lasting = fakeObstacle(2, { ...outside, expiresAt: '2026-01-03T00:00:00.000Z' });
        expect(ids(mergeKnown(known(expired, lasting), { area }, [], now))).toEqual([lasting.id]);
    });

    it('keeps other kinds when the search asked for one kind only', () => {
        const arch = fakeObstacle(1);
        const incident = fakeObstacle(2, { kind: 'incident' });
        expect(ids(mergeKnown(known(arch, incident), { area, kinds: ['incident'] }, [], now))).toEqual([arch.id]);
    });

    it('keeps obstacles older than a full answer, which may be cut off by the server', () => {
        const older = fakeObstacle(1);
        const removed = fakeObstacle(500);
        const list = Array.from({ length: SERVER_SEARCH_LIMIT }, (_, i) => fakeObstacle(400 + i)).filter((o) => o.id !== removed.id);
        list.push(fakeObstacle(399));

        const merged = mergeKnown(known(older, removed), { area }, list, now);
        expect(older.id in merged).toBe(true);
        expect(removed.id in merged).toBe(false);
    });

    it('remembers a limited number, the newest first', () => {
        const many = Array.from({ length: MAX_KNOWN_OBSTACLES }, (_, i) => fakeObstacle(i + 10, outside));
        const merged = mergeKnown(known(fakeObstacle(1, outside), ...many), { area }, [fakeObstacle(9_999)], now);

        expect(Object.keys(merged)).toHaveLength(MAX_KNOWN_OBSTACLES);
        expect(fakeObstacle(9_999).id in merged).toBe(true);
        expect(fakeObstacle(1).id in merged).toBe(false);
    });

    it('returns the same object when nothing changed, so nothing is written to disk', () => {
        const items = known(fakeObstacle(1), fakeObstacle(2, outside));
        expect(mergeKnown(items, { area }, [fakeObstacle(1)], now)).toBe(items);
    });
});

describe('knownObstaclesIn', () => {
    it('filters by area, kind and expiry, newest first', () => {
        const items = known(
            fakeObstacle(1),
            fakeObstacle(2),
            fakeObstacle(3, { kind: 'incident' }),
            fakeObstacle(4, outside),
            fakeObstacle(5, { expiresAt: '2026-01-01T12:00:00.000Z' }),
            fakeObstacle(6, { status: 'removed' }),
        );
        const found = (filter: Parameters<typeof knownObstaclesIn>[1]) => knownObstaclesIn(items, filter, now).map((o) => o.id);

        expect(found({ area, kinds: ['closed_arch'] })).toEqual([fakeObstacle(2).id, fakeObstacle(1).id]);
        expect(found({ area })).toHaveLength(3);
    });

    it('measures a radius area in meters', () => {
        const items = known(fakeObstacle(1), fakeObstacle(2, { center: [30.5, 50.401] }));
        const near = (radiusM: number) => knownObstaclesIn(items, { area: { type: 'radius', center: [30.5, 50.4], radiusM } }, now);

        expect(near(100)).toHaveLength(1);
        expect(near(120)).toHaveLength(2);
    });
});

describe('applyVote', () => {
    const confirmations = { stillRelevant: 3, noLongerRelevant: 1 };

    it('counts a first vote', () => {
        expect(applyVote(fakeObstacle(1, { confirmations }), 'still_relevant')).toMatchObject({
            myVote: 'still_relevant',
            confirmations: { stillRelevant: 4, noLongerRelevant: 1 },
        });
    });

    it('moves a changed vote and does not count the same vote twice', () => {
        const voted = fakeObstacle(1, { confirmations, myVote: 'still_relevant' });
        expect(applyVote(voted, 'no_longer_relevant').confirmations).toEqual({ stillRelevant: 2, noLongerRelevant: 2 });
        expect(applyVote(voted, 'still_relevant')).toEqual(voted);
    });

    it('leaves the original untouched', () => {
        const original = fakeObstacle(1, { confirmations });
        applyVote(original, 'still_relevant');
        expect(original.confirmations).toEqual({ stillRelevant: 3, noLongerRelevant: 1 });
    });
});
