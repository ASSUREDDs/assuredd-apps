import { beforeAll, expect, inject, it } from 'vitest';

import { type AddressSuggestion, AssureddError } from '../index';
import { answers, type Courier } from './api';
import { api, exchangesOf, openDevice, randomPlace, shifted, wire } from './harness';

let courier: Courier;

beforeAll(async () => {
    courier = await api.registerCourier();
});

it('creates an entrance once, finds it near the house and removes it', async () => {
    const house = randomPlace();
    const { client } = openDevice(courier);
    const input = { house, entrance: shifted(house, 0.0001, 0), label: 'Entrance 2' };

    wire.loseAnswerOf = /^POST \/entrances$/;
    expect(await client.entrances.create(input)).toMatchObject({ status: 'queued' });
    await client.sync.flush();
    expect(exchangesOf(/^POST \/entrances$/)).toHaveLength(2);

    const found = await client.entrances.near(input.house, 50);
    expect(found).toMatchObject([{ ...input, comment: null, createdBy: courier.id }]);

    await client.entrances.remove(found[0]!.id);
    expect(await client.entrances.near(input.house)).toEqual([]);
    await expect(client.entrances.remove(found[0]!.id)).rejects.toMatchObject({ status: 404, code: 'ENTRANCE_NOT_FOUND' });
});

it('finds addresses near a point', async ({ skip }) => {
    const { client } = openDevice(courier);
    const answer = await client.addresses.search('Площа Ринок, Львів', { near: [24.0315, 49.8419] }).catch((error: unknown) => error);
    if (answer instanceof AssureddError && answer.code === 'ROUTING_UNAVAILABLE') {
        expect(answer.status).toBe(503);
        const geocoderWorks = await answers(new URL('/api/?q=Lviv&limit=1', inject('geocoderUrl')));
        skip(!geocoderWorks, 'The geocoder does not answer');
    }
    if (answer instanceof Error) throw answer;

    const [first] = answer as AddressSuggestion[];
    expect(first).toMatchObject({ label: expect.any(String), point: [expect.any(Number), expect.any(Number)] });
});
