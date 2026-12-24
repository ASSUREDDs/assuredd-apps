import type { LngLat, Obstacle, ObstacleKind, ObstacleVote } from '@app/contracts';

import { distanceM } from './geo';
import type { AppliedWrite, QueuedWrite } from './write-queue';

export type SearchArea =
    | { type: 'bbox'; west: number; south: number; east: number; north: number }
    | { type: 'radius'; center: LngLat; radiusM: number };

export type KnownObstacles = Record<string, Obstacle>;

export interface ObstacleFilter {
    area: SearchArea;
    kinds?: readonly ObstacleKind[];
}

export const MAX_KNOWN_OBSTACLES = 400;
export const SERVER_SEARCH_LIMIT = 200;

const newestFirst = (a: Obstacle, b: Obstacle) => b.createdAt.localeCompare(a.createdAt);

const byId = (list: readonly Obstacle[]): KnownObstacles => Object.fromEntries(list.map((obstacle) => [obstacle.id, obstacle]));

function without(known: KnownObstacles, id: string): KnownObstacles {
    if (!(id in known)) return known;
    return Object.fromEntries(Object.entries(known).filter(([key]) => key !== id));
}

function isInArea([lng, lat]: LngLat, area: SearchArea): boolean {
    if (area.type === 'radius') return distanceM([lng, lat], area.center) <= area.radiusM;
    return lng >= area.west && lng <= area.east && lat >= area.south && lat <= area.north;
}

export function matches(obstacle: Obstacle, { area, kinds }: ObstacleFilter): boolean {
    return (!kinds || kinds.includes(obstacle.kind)) && isInArea(obstacle.center, area);
}

export function isStillActive(obstacle: Obstacle, now: Date): boolean {
    return obstacle.status === 'active' && (obstacle.expiresAt === null || new Date(obstacle.expiresAt) > now);
}

export function mergeKnown(known: KnownObstacles, filter: ObstacleFilter, list: readonly Obstacle[], now: Date): KnownObstacles {
    const oldestListed = list.length >= SERVER_SEARCH_LIMIT ? [...list].sort(newestFirst).at(-1)!.createdAt : '';
    const isDeniedByServer = (obstacle: Obstacle) => matches(obstacle, filter) && obstacle.createdAt >= oldestListed;

    const kept = Object.values(known).filter((obstacle) => isStillActive(obstacle, now) && !isDeniedByServer(obstacle));
    const next = byId([...kept, ...list]);
    const merged = Object.values(next);
    const limited = merged.length > MAX_KNOWN_OBSTACLES ? byId(merged.sort(newestFirst).slice(0, MAX_KNOWN_OBSTACLES)) : next;
    return isSame(known, limited) ? known : limited;
}

function isSame(a: KnownObstacles, b: KnownObstacles): boolean {
    const ids = Object.keys(a);
    return ids.length === Object.keys(b).length && ids.every((id) => id in b && JSON.stringify(a[id]) === JSON.stringify(b[id]));
}

export function knownObstaclesIn(known: KnownObstacles, filter: ObstacleFilter, now: Date): Obstacle[] {
    return Object.values(known)
        .filter((obstacle) => matches(obstacle, filter) && isStillActive(obstacle, now))
        .sort(newestFirst);
}

export function applyVote(obstacle: Obstacle, vote: ObstacleVote): Obstacle {
    const confirmations = { ...obstacle.confirmations };
    if (obstacle.myVote === 'still_relevant') confirmations.stillRelevant -= 1;
    if (obstacle.myVote === 'no_longer_relevant') confirmations.noLongerRelevant -= 1;
    if (vote === 'still_relevant') confirmations.stillRelevant += 1;
    else confirmations.noLongerRelevant += 1;
    return { ...obstacle, myVote: vote, confirmations };
}

export function applyDelivered(known: KnownObstacles, { write, value, gone }: AppliedWrite, filter?: ObstacleFilter): KnownObstacles {
    if (write.type === 'create_entrance') return known;
    if (write.type === 'remove_obstacle' || gone) return 'obstacleId' in write ? without(known, write.obstacleId) : known;
    const obstacle = value as Obstacle;
    if (obstacle.status !== 'active') return without(known, obstacle.id);
    if (filter && !(obstacle.id in known) && !matches(obstacle, filter)) return known;
    return { ...known, [obstacle.id]: obstacle };
}

export function applyDeliveredToList(list: readonly Obstacle[], delivered: readonly AppliedWrite[], filter: ObstacleFilter): Obstacle[] {
    return Object.values(delivered.reduce((known, applied) => applyDelivered(known, applied, filter), byId(list))).sort(newestFirst);
}

export function applyPending(list: readonly Obstacle[], writes: readonly QueuedWrite[]): Obstacle[] {
    const removed = new Set(writes.map((write) => (write.type === 'remove_obstacle' ? write.obstacleId : null)));
    return list
        .filter((obstacle) => !removed.has(obstacle.id))
        .map((obstacle) =>
            writes.reduce(
                (current, write) => (write.type === 'vote_obstacle' && write.obstacleId === current.id ? applyVote(current, write.vote) : current),
                obstacle,
            ),
        );
}
