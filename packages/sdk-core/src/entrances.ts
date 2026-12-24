import { type CreateEntranceRequest, type Entrance, EntranceListResponseSchema, type LngLat } from '@app/contracts';

import type { HttpClient } from './http';
import { NoContentSchema } from './http-schemas';
import type { Notifier } from './notifier';
import type { WriteQueue, WriteResult } from './write-queue';

export interface EntrancesModule {
    near(point: LngLat, radiusM?: number): Promise<Entrance[]>;
    create(input: CreateEntranceRequest): Promise<WriteResult<Entrance>>;
    remove(id: string): Promise<void>;
}

export function createEntrancesModule(http: HttpClient, queue: WriteQueue, serverChanges: Notifier): EntrancesModule {
    return {
        async near([lng, lat], radiusM) {
            const { items } = await http.request({
                method: 'GET',
                path: '/entrances',
                query: { lng, lat, radiusM },
                schema: EntranceListResponseSchema,
            });
            return items;
        },
        create: (input) => queue.submit({ type: 'create_entrance', input }),
        async remove(id) {
            await http.request({ method: 'DELETE', path: `/entrances/${encodeURIComponent(id)}`, schema: NoContentSchema });
            serverChanges.notify();
        },
    };
}
