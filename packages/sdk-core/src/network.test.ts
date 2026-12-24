import { expect, it, vi } from 'vitest';

import { createClientContext } from './client';
import { onNetworkReturn } from './network';
import { createTestSetup } from './testing';

it('reports each return of the network and whether it was away before', () => {
    const { network, options } = createTestSetup();
    const returned = vi.fn();
    const stop = onNetworkReturn(createClientContext(options), returned);

    for (const isOnline of [true, true, false, false, true]) network.setOnline(isOnline);
    stop();
    network.setOnline(false);
    network.setOnline(true);

    expect(returned.mock.calls).toEqual([[false], [true]]);
    expect(network.listenerCount).toBe(0);
});
