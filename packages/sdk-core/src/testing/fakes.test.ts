import { describe, expect, it, vi } from 'vitest';

import { createFakeClock, createFakeLocation, createFakeNetwork, createMemoryStorage } from '.';

describe('test fakes', () => {
    it('memory storage keeps, returns and removes values', async () => {
        const storage = createMemoryStorage({ a: '1' });

        await storage.set('b', '2');
        await storage.remove('a');

        expect(await storage.get('a')).toBeNull();
        expect(await storage.get('b')).toBe('2');
        expect([...storage.data.keys()]).toEqual(['b']);
    });

    it('fake clock moves only when told to', () => {
        const clock = createFakeClock('2026-05-01T10:00:00Z');
        clock.advance(90_000);
        expect(clock.now().toISOString()).toBe('2026-05-01T10:01:30.000Z');
        clock.set('2026-05-02T00:00:00Z');
        expect(clock.now().toISOString()).toBe('2026-05-02T00:00:00.000Z');
    });

    it('fake location records mode changes and permission', async () => {
        const location = createFakeLocation('while_using');

        await location.start('approach');
        await location.start('near');
        expect(location.mode).toBe('near');
        await location.stop();
        location.setPermission('denied');

        expect(location.mode).toBeNull();
        expect(location.calls).toEqual(['start:approach', 'start:near', 'stop']);
        expect(await location.permission()).toBe('denied');
    });

    it('fake network notifies subscribers until they unsubscribe', () => {
        const network = createFakeNetwork();
        const listener = vi.fn();
        const unsubscribe = network.subscribe(listener);

        network.setOnline(false);
        unsubscribe();
        network.setOnline(true);

        expect(listener).toHaveBeenCalledExactlyOnceWith(false);
        expect(network.listenerCount).toBe(0);
    });
});
