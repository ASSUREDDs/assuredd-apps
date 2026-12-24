import type { CreateEntranceRequest, Entrance } from '@app/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createClientContext } from './client';
import { createEntrancesModule } from './entrances';
import { createHttpClient } from './http';
import { createNotifier } from './notifier';
import { createFakeServer, createTestSetup, json, offline, refuse, type Reply } from './testing';
import { createWriteQueue } from './write-queue';

const ID = '11111111-1111-4111-8111-111111111111';
const entrance: Entrance = {
    id: ID,
    house: [30.5, 50.4],
    entrance: [30.6, 50.4],
    label: 'Entrance 2',
    comment: null,
    createdBy: '22222222-2222-4222-8222-222222222222',
    createdAt: '2026-01-01T00:00:00.000Z',
};
const input: CreateEntranceRequest = { house: [30.5, 50.4], entrance: [30.6, 50.4], label: 'Entrance 2' };

function setup(reply: Reply) {
    const context = createClientContext(createTestSetup().options);
    const server = createFakeServer(reply);
    const http = createHttpClient(context, server.fetch);
    const queue = createWriteQueue(context, http);
    const serverChanges = createNotifier();
    const changed = vi.fn();
    serverChanges.subscribe(changed);
    return { entrances: createEntrancesModule(http, queue, serverChanges), queue, server, changed };
}

describe('entrances', () => {
    it('finds entrances near a point, with the radius of the server unless one is given', async () => {
        const { entrances, server } = setup(() => json(200, { items: [entrance] }));

        expect(await entrances.near([30.5, 50.4])).toEqual([entrance]);
        await entrances.near([30.5, 50.4], 100);

        expect(server.sent.map((sent) => [sent.method, sent.path, sent.query])).toEqual([
            ['GET', '/v1/entrances', { lng: '30.5', lat: '50.4' }],
            ['GET', '/v1/entrances', { lng: '30.5', lat: '50.4', radiusM: '100' }],
        ]);
    });

    it('fails without a connection instead of returning an empty list', async () => {
        const { entrances } = setup(offline);
        await expect(entrances.near([30.5, 50.4])).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    });

    it('creates an entrance at once when online', async () => {
        const { entrances, server } = setup(() => json(201, entrance));

        expect(await entrances.create(input)).toEqual({ status: 'sent', value: entrance });
        expect(server.sent[0]).toMatchObject({ method: 'POST', path: '/v1/entrances', body: JSON.stringify(input) });
    });

    it('queues an entrance made offline and sends it later with the same key', async () => {
        const { entrances, server, queue } = setup(offline);
        expect(await entrances.create(input)).toMatchObject({ status: 'queued' });

        server.reply = () => json(201, entrance);
        await queue.flush();

        expect(server.sent).toHaveLength(2);
        expect(server.sent[1]).toMatchObject({ key: server.sent[0]!.key, body: server.sent[0]!.body });
        expect(queue.pending.get()).toEqual([]);
    });

    it('removes an entrance now or fails, and never queues the removal', async () => {
        const { entrances, server, queue, changed } = setup(() => new Response(null, { status: 204 }));
        expect(await entrances.remove(ID)).toBeUndefined();
        expect(server.sent[0]).toMatchObject({ method: 'DELETE', path: `/v1/entrances/${ID}` });
        expect(changed).toHaveBeenCalledOnce();

        server.reply = () => refuse(403, 'FORBIDDEN');
        await expect(entrances.remove(ID)).rejects.toMatchObject({ code: 'FORBIDDEN' });
        server.reply = offline;
        await expect(entrances.remove(ID)).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
        expect(changed).toHaveBeenCalledOnce();
        expect(queue.pending.get()).toEqual([]);
    });
});
