import type { AddressSuggestion } from '@app/contracts';
import { describe, expect, it } from 'vitest';

import { createAddressesModule } from './addresses';
import { createClientContext } from './client';
import { createHttpClient } from './http';
import { createFakeServer, createTestSetup, json, offline, type Reply } from './testing';

const address: AddressSuggestion = {
    id: 'address.1',
    label: 'вулиця Хрещатик 22, Київ',
    street: 'вулиця Хрещатик',
    houseNumber: '22',
    city: 'Київ',
    point: [30.52, 50.45],
};

function setup(reply: Reply = () => json(200, { items: [address] })) {
    const server = createFakeServer(reply);
    const http = createHttpClient(createClientContext(createTestSetup().options), server.fetch);
    return { addresses: createAddressesModule(http), server };
}

describe('addresses.search', () => {
    it('sends the trimmed query and the position when there is one', async () => {
        const { addresses, server } = setup();

        expect(await addresses.search('  Хрещатик 22 & 24 ')).toEqual([address]);
        await addresses.search('Хрещатик', { near: [30.5, 50.4] });

        expect(server.sent.map((sent) => [sent.path, sent.query])).toEqual([
            ['/v1/addresses/search', { q: 'Хрещатик 22 & 24' }],
            ['/v1/addresses/search', { q: 'Хрещатик', lng: '30.5', lat: '50.4' }],
        ]);
    });

    it.each(['', '  ', ' Х '])('returns nothing for %j without asking the server', async (query) => {
        const { addresses, server } = setup();
        expect(await addresses.search(query)).toEqual([]);
        expect(server.sent).toEqual([]);
    });

    it('stops when the host cancels it, before or during the request', async () => {
        const { addresses, server } = setup(
            ({ signal }) =>
                new Promise((_, reject) => {
                    signal.addEventListener('abort', () => reject(new Error('aborted')));
                    controller.abort();
                }),
        );
        const controller = new AbortController();
        await expect(addresses.search('Хрещатик', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
        expect(server.sent).toHaveLength(1);

        await expect(addresses.search('Хрещатик', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
        expect(server.sent).toHaveLength(1);
    });

    it('fails without a connection', async () => {
        const { addresses } = setup(offline);
        await expect(addresses.search('Хрещатик')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    });
});
