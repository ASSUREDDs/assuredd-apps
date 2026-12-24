import { MAX_TRACK_BATCH } from '@app/contracts';

import { type DeliveryState, type PointChunk, PointsSchema, type TrackedPoint, type TrackedVisit } from './delivery-schemas';
import { withVisit } from './delivery-state';
import type { DurableEntryDefinition, DurableStorage } from './durable';

export interface PointChunks {
    read(chunk: PointChunk): Promise<TrackedPoint[]>;
    remove(chunk: PointChunk): Promise<void>;
    moveOut(state: DeliveryState, change: (update: (state: DeliveryState) => DeliveryState) => Promise<DeliveryState>): Promise<void>;
}

const chunkDefinition: DurableEntryDefinition<TrackedPoint[]> = { schema: PointsSchema, fallback: [] };

function pointsToMove({ status, points }: TrackedVisit): TrackedPoint[] {
    return status !== 'active' || points.length >= MAX_TRACK_BATCH ? points.slice(0, MAX_TRACK_BATCH) : [];
}

function withChunk(state: DeliveryState, id: string, chunk: PointChunk, moved: TrackedPoint[]): DeliveryState {
    const visit = state.visits[id];
    if (visit?.points[0]?.at !== moved[0]!.at) return state;
    return withVisit(state, { ...visit, chunks: [...visit.chunks, chunk], points: visit.points.slice(moved.length) });
}

export function createPointChunks(storage: DurableStorage): PointChunks {
    const entryOf = ({ key }: PointChunk) => storage.entry(key, chunkDefinition);
    const remove = (chunk: PointChunk) => entryOf(chunk).remove();

    return {
        read: (chunk) => entryOf(chunk).read(),
        remove,
        async moveOut(initial, change) {
            let state = initial;
            for (const id of Object.keys(initial.visits)) {
                for (;;) {
                    const visit = state.visits[id];
                    const moved = visit ? pointsToMove(visit) : [];
                    if (moved.length === 0) break;
                    const chunk = { key: `delivery-points-${id}-${Date.parse(moved[0]!.at)}`, count: moved.length };
                    await entryOf(chunk).update(() => moved);
                    state = await change((latest) => withChunk(latest, id, chunk, moved));
                    if (!state.visits[id]?.chunks.some(({ key }) => key === chunk.key)) await remove(chunk);
                }
            }
        },
    };
}
