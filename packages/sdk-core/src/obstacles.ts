import {
    type CreateObstacleRequest,
    type LngLat,
    type Obstacle,
    type ObstacleKind,
    ObstacleListResponseSchema,
    type ObstacleVote,
    type Polygon,
} from '@app/contracts';

import type { ClientContext } from './client';
import type { DurableEntryDefinition } from './durable';
import { isUndelivered } from './errors';
import { circlePolygon } from './geo';
import type { HttpClient, QueryValue } from './http';
import {
    applyDelivered,
    applyDeliveredToList,
    applyPending,
    type KnownObstacles,
    knownObstaclesIn,
    mergeKnown,
    type ObstacleFilter,
    type SearchArea,
} from './known-obstacles';
import { KnownObstaclesSchema } from './obstacle-schemas';
import { createStore, type ReadableStore,readonly } from './store';
import type { AppliedWrite, QueuedWrite, WriteQueue, WriteResult } from './write-queue';

export interface PendingObstacle {
    id: string;
    kind: ObstacleKind;
    comment: string | null;
    center: LngLat;
    radiusM: number | null;
    geometry: Polygon;
    createdAt: string;
}

export interface ObstaclesModule {
    search(area: SearchArea, options?: { kinds?: ObstacleKind[] }): Promise<Obstacle[]>;
    create(input: CreateObstacleRequest): Promise<WriteResult<Obstacle>>;
    vote(id: string, vote: ObstacleVote): Promise<WriteResult<Obstacle>>;
    remove(id: string): Promise<WriteResult<void>>;
    readonly pending: ReadableStore<PendingObstacle[]>;
}

const knownDefinition: DurableEntryDefinition<KnownObstacles> = {
    schema: KnownObstaclesSchema,
    fallback: {},
};

function searchQuery({ area, kinds }: ObstacleFilter): Record<string, QueryValue> {
    const kind = kinds?.join(',');
    if (area.type === 'bbox') return { bbox: [area.west, area.south, area.east, area.north].join(','), kind };
    return { lng: area.center[0], lat: area.center[1], radiusM: area.radiusM, kind };
}

function middleOf(ring: readonly LngLat[]): LngLat {
    const corners = ring.slice(0, -1);
    const mean = (axis: 0 | 1) => corners.reduce((sum, corner) => sum + corner[axis], 0) / corners.length;
    return [mean(0), mean(1)];
}

export function toPendingObstacles(writes: readonly QueuedWrite[]): PendingObstacle[] {
    const removed = new Set(writes.map((write) => (write.type === 'remove_obstacle' ? write.obstacleId : null)));
    return writes.flatMap((write): PendingObstacle[] => {
        if (write.type !== 'create_obstacle' || removed.has(write.localId)) return [];
        const { kind, comment, shape } = write.input;
        const common = { id: write.localId, kind, comment: comment ?? null, createdAt: write.createdAt };
        return shape.type === 'circle'
            ? [{ ...common, center: shape.center, radiusM: shape.radiusM, geometry: circlePolygon(shape.center, shape.radiusM) }]
            : [{ ...common, center: middleOf(shape.polygon.coordinates[0]!), radiusM: null, geometry: shape.polygon }];
    });
}

export function createObstaclesModule(context: ClientContext, http: HttpClient, queue: WriteQueue): ObstaclesModule {
    const known = context.storage.entry('known-obstacles', knownDefinition);
    const pending = createStore<PendingObstacle[]>([], (error) =>
        context.logger.error('A listener of pending obstacles failed', error),
    );
    const journals = new Set<AppliedWrite[]>();

    const updatePending = () => {
        const next = toPendingObstacles(queue.pending.get());
        const current = pending.get();
        const isUnchanged = next.length === current.length && next.every((obstacle, index) => obstacle.id === current[index]!.id);
        if (!isUnchanged) pending.set(next);
    };
    updatePending();
    context.onDestroy(queue.pending.subscribe(updatePending));

    const logStorageError = (error: unknown) => {
        context.logger.warn('Known obstacles could not be read or saved', error);
        return null;
    };

    queue.onApplied((applied) => {
        for (const journal of journals) journal.push(applied);
        void known.update((items) => applyDelivered(items, applied)).catch(logStorageError);
    });

    const searchKnown = async (filter: ObstacleFilter): Promise<Obstacle[]> => {
        const items = await known.read().catch(logStorageError);
        return items ? knownObstaclesIn(items, filter, context.clock()) : [];
    };

    return {
        pending: readonly(pending),
        async search(area, options = {}) {
            const filter: ObstacleFilter = { area, kinds: options.kinds };
            if (filter.kinds?.length === 0) return [];

            const { session } = context.storage;
            const delivered: AppliedWrite[] = [];
            journals.add(delivered);
            try {
                const { items: list } = await http.request({
                    method: 'GET',
                    path: '/obstacles',
                    query: searchQuery(filter),
                    schema: ObstacleListResponseSchema,
                });
                const merged = await known
                    .update((items) =>
                        session.aborted ? items : mergeKnown(items, filter, applyDeliveredToList(list, delivered, filter), context.clock()),
                    )
                    .catch(logStorageError);
                const remembered = merged ? knownObstaclesIn(merged, filter, context.clock()) : [];
                return applyPending(applyDeliveredToList([...remembered, ...list], delivered, filter), queue.pending.get());
            } catch (error) {
                if (!isUndelivered(error)) throw error;
                const remembered = await searchKnown(filter);
                if (remembered.length === 0) throw error;
                return applyPending(remembered, queue.pending.get());
            } finally {
                journals.delete(delivered);
            }
        },
        create: (input) => queue.submit({ type: 'create_obstacle', input }),
        vote: (id, vote) => queue.submit({ type: 'vote_obstacle', obstacleId: id, vote }),
        remove: (id) => queue.submit({ type: 'remove_obstacle', obstacleId: id }),
    };
}
