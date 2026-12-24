import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createDurableStorage, type DurableEntryDefinition } from './durable';
import type { KeyValueStorage, Logger } from './platform';
import { createMemoryStorage, type MemoryStorage } from './testing';

const pause = () => new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 3)));

function slowStorage(inner: MemoryStorage = createMemoryStorage()): MemoryStorage {
    return {
        data: inner.data,
        get: async (key) => {
            await pause();
            const value = await inner.get(key);
            await pause();
            return value;
        },
        set: async (key, value) => {
            await pause();
            await inner.set(key, value);
        },
        remove: async (key) => {
            await pause();
            await inner.remove(key);
        },
    };
}

const silent = () => ({ warn: vi.fn<Logger['warn']>(), error: vi.fn<Logger['error']>() });

const counter: DurableEntryDefinition<number> = {
    schema: z.number().int(),
    fallback: 0,
};

const Visit = z.object({ id: z.string(), points: z.array(z.number()) });
const visits: DurableEntryDefinition<z.infer<typeof Visit>[]> = {
    schema: z.array(Visit),
    fallback: [],
};

const stored = (storage: MemoryStorage, key: string) => JSON.parse(storage.data.get(key) ?? 'null') as unknown;

describe('createDurableStorage', () => {
    it('reads the fallback when nothing is stored and writes nothing', async () => {
        const storage = createMemoryStorage();
        const durable = createDurableStorage(storage, { logger: silent() });

        expect(await durable.entry('counter', counter).read()).toBe(0);
        expect(storage.data.size).toBe(0);
    });

    it('stores JSON with a format version and reads it back in a new runtime', async () => {
        const storage = createMemoryStorage();
        const entry = createDurableStorage(storage, {
            namespace: 'courier-1',
            logger: silent(),
        }).entry('visits', visits);

        await entry.update((current) => [...current, { id: 'a', points: [1, 2] }]);

        expect(stored(storage, 'assuredd:courier-1:visits')).toEqual({
            v: 1,
            data: [{ id: 'a', points: [1, 2] }],
        });
        const restarted = createDurableStorage(createMemoryStorage(Object.fromEntries(storage.data)), {
            namespace: 'courier-1',
            logger: silent(),
        });
        expect(await restarted.entry('visits', visits).read()).toEqual([{ id: 'a', points: [1, 2] }]);
    });

    it('loses no writes when updates run at once, also from two clients on one storage', async () => {
        const storage = slowStorage();
        const first = createDurableStorage(storage, { logger: silent() }).entry('counter', counter);
        const second = createDurableStorage(storage, { logger: silent() }).entry('counter', counter);

        await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? first : second).update((n) => n + 1)));

        expect(await first.read()).toBe(40);
        expect(stored(storage, 'assuredd:default:counter')).toEqual({
            v: 1,
            data: 40,
        });
    });

    it('tells every client on the storage about changes, removal and clearing', async () => {
        const storage = createMemoryStorage();
        const [first, second] = [1, 2].map(() => createDurableStorage(storage, { logger: silent() }));
        const seen = vi.fn();
        const unsubscribe = second!.entry('counter', counter).subscribe(seen);
        const entry = first!.entry('counter', counter);

        await entry.update(() => 5);
        await entry.update((current) => current);
        await entry.remove();
        await entry.update(() => 6);
        await first!.clear();
        unsubscribe();
        await entry.update(() => 7);

        expect(seen.mock.calls).toEqual([[5], [0], [6], [0]]);
    });

    it('saves the value even when a subscriber throws', async () => {
        const logger = silent();
        const entry = createDurableStorage(createMemoryStorage(), { logger }).entry('counter', counter);
        entry.subscribe(() => {
            throw new Error('bug');
        });
        expect(await entry.update(() => 5)).toBe(5);
        expect(logger.error).toHaveBeenCalledOnce();
    });

    it('removes one value and forgets its key', async () => {
        const storage = createMemoryStorage();
        const durable = createDurableStorage(storage, { logger: silent() });
        const [a, b] = [durable.entry('a', counter), durable.entry('b', counter)];
        await Promise.all([a.update(() => 1), b.update(() => 2)]);

        await a.remove();

        expect(await a.read()).toBe(0);
        expect([...storage.data.keys()].sort()).toEqual(['assuredd:default', 'assuredd:default:b']);
        expect(stored(storage, 'assuredd:default')).toEqual({ v: 1, data: ['b'] });
    });

    it('serializes updates per key, not across keys', async () => {
        const storage = createMemoryStorage();
        const durable = createDurableStorage(storage, { logger: silent() });
        let release: () => void = () => {};
        const blocked = new Promise<void>((resolve) => {
            release = resolve;
        });
        const set = storage.set;
        storage.set = async (key, value) => {
            if (key.endsWith(':slow')) await blocked;
            await set(key, value);
        };

        const slow = durable.entry('slow', counter).update(() => 1);
        await durable.entry('fast', counter).update(() => 2);

        expect(stored(storage, 'assuredd:default:fast')).toEqual({ v: 1, data: 2 });
        release();
        expect(await slow).toBe(1);
    });

    it('skips the write when the change returns the same value', async () => {
        const storage = createMemoryStorage();
        const set = vi.spyOn(storage, 'set');
        const entry = createDurableStorage(storage, { logger: silent() }).entry('visits', visits);

        const current = await entry.read();
        expect(await entry.update((value) => value)).toBe(current);
        expect(set).not.toHaveBeenCalled();
    });

    it('keeps the old value when a change throws or the write fails, and keeps serving later updates', async () => {
        const storage = createMemoryStorage();
        const entry = createDurableStorage(storage, { logger: silent() }).entry('counter', counter);
        await entry.update(() => 1);

        await expect(
            entry.update(() => {
                throw new Error('bad change');
            }),
        ).rejects.toThrow('bad change');
        const set = storage.set;
        storage.set = async () => {
            throw new Error('disk full');
        };
        await expect(entry.update((n) => n + 1)).rejects.toThrow('disk full');
        expect(await entry.read()).toBe(1);

        storage.set = set;
        expect(await entry.update((n) => n + 1)).toBe(2);
        expect(stored(storage, 'assuredd:default:counter')).toEqual({
            v: 1,
            data: 2,
        });
    });

    it('does not overwrite stored data it failed to read, and reads again next time', async () => {
        const storage = createMemoryStorage({
            'assuredd:default:counter': JSON.stringify({ v: 1, data: 5 }),
        });
        const entry = createDurableStorage(storage, { logger: silent() }).entry('counter', counter);
        const get = storage.get;
        storage.get = async () => {
            throw new Error('I/O error');
        };

        await expect(entry.update((n) => n + 1)).rejects.toThrow('I/O error');
        expect(stored(storage, 'assuredd:default:counter')).toEqual({
            v: 1,
            data: 5,
        });

        storage.get = get;
        expect(await entry.update((n) => n + 1)).toBe(6);
    });

    it.each([
        ['not JSON', '{"v":1,"data":'],
        ['no envelope', JSON.stringify([{ id: 'a', points: [] }])],
        ['a broken version', JSON.stringify({ v: 'one', data: [] })],
        ['data of the wrong shape', JSON.stringify({ v: 1, data: [{ id: 1 }] })],
    ])('treats %s as empty, warns and lets the next update replace it', async (_, raw) => {
        const storage = createMemoryStorage({ 'assuredd:default:visits': raw });
        const logger = silent();
        const entry = createDurableStorage(storage, { logger }).entry('visits', visits);

        expect(await entry.read()).toEqual([]);
        expect(logger.warn).toHaveBeenCalledOnce();
        expect(logger.warn.mock.calls[0]?.[0]).toContain('assuredd:default:visits');

        await entry.update((current) => [...current, { id: 'b', points: [] }]);
        expect(stored(storage, 'assuredd:default:visits')).toEqual({
            v: 1,
            data: [{ id: 'b', points: [] }],
        });
    });

    it('migrates data stored in an older format version', async () => {
        const storage = createMemoryStorage({
            'assuredd:default:visits': JSON.stringify({ v: 1, data: { a: [1, 2] } }),
        });
        const migrate = vi.fn((data: unknown) =>
            Object.entries(data as Record<string, number[]>).map(([id, points]) => ({
                id,
                points,
            })),
        );
        const entry = createDurableStorage(storage, { logger: silent() }).entry('visits', { ...visits, version: 2, migrate });

        expect(await entry.read()).toEqual([{ id: 'a', points: [1, 2] }]);
        expect(migrate).toHaveBeenCalledWith({ a: [1, 2] }, 1);

        await entry.update((current) => [...current, { id: 'b', points: [] }]);
        expect(stored(storage, 'assuredd:default:visits')).toMatchObject({ v: 2 });
    });

    it.each([
        ['an older version without a migration', { version: 2 }, 1],
        ['a newer version', {}, 3],
        [
            'a failing migration',
            {
                version: 2,
                migrate: () => {
                    throw new Error('nope');
                },
            },
            1,
        ],
        ['a migration with the wrong shape', { version: 2, migrate: () => 'nope' }, 1],
    ])('falls back on %s', async (_, extra, storedVersion) => {
        const storage = createMemoryStorage({
            'assuredd:default:visits': JSON.stringify({ v: storedVersion, data: [] }),
        });
        const logger = silent();
        const entry = createDurableStorage(storage, { logger }).entry('visits', {
            ...visits,
            fallback: [{ id: 'fallback', points: [] }],
            ...extra,
        });

        expect(await entry.read()).toEqual([{ id: 'fallback', points: [] }]);
        expect(logger.warn).toHaveBeenCalledOnce();
    });

    it('keeps namespaces apart and clears only its own keys', async () => {
        const storage = createMemoryStorage({ unrelated: 'x' });
        const first = createDurableStorage(storage, {
            namespace: 'courier-1',
            logger: silent(),
        });
        const second = createDurableStorage(storage, {
            namespace: 'courier-2',
            logger: silent(),
        });
        await first.entry('counter', counter).update(() => 1);
        await first.entry('visits', visits).update(() => [{ id: 'a', points: [] }]);
        await second.entry('counter', counter).update(() => 2);

        await first.clear();

        expect([...storage.data.keys()].sort()).toEqual(['assuredd:courier-2', 'assuredd:courier-2:counter', 'unrelated']);
        expect(await first.entry('counter', counter).read()).toBe(0);
        expect(await second.entry('counter', counter).read()).toBe(2);
    });

    it('clears keys written by an earlier client that this one never opened', async () => {
        const storage = createMemoryStorage();
        await createDurableStorage(storage, { namespace: 'c', logger: silent() })
            .entry('old_queue', counter)
            .update(() => 3);

        await createDurableStorage(createMemoryStorage(), {
            namespace: 'c',
            logger: silent(),
        }).clear();
        const restarted = createDurableStorage(storage, {
            namespace: 'c',
            logger: silent(),
        });
        await restarted.clear();

        expect(storage.data.size).toBe(0);
    });

    it('clears after updates already in flight and keeps writes that come after it', async () => {
        const storage = slowStorage();
        const durable = createDurableStorage(storage, { logger: silent() });
        const entry = durable.entry('counter', counter);

        const before = Promise.all([entry.update((n) => n + 1), entry.update((n) => n + 1)]);
        const cleared = durable.clear();
        const after = entry.update((n) => n + 10);
        await Promise.all([before, cleared, after]);

        expect(await entry.read()).toBe(10);
        await durable.clear();
        expect(storage.data.size).toBe(0);
    });

    it('removes everything it can when one value cannot be removed, and keeps showing that one', async () => {
        const storage = createMemoryStorage();
        const durable = createDurableStorage(storage, { logger: silent() });
        const entries = ['a', 'b', 'c'].map((key) => durable.entry(key, counter));
        for (const entry of entries) await entry.update(() => 1);
        const seen = entries.map((entry) => {
            const listener = vi.fn();
            entry.subscribe(listener);
            return listener;
        });
        const remove = vi.spyOn(storage, 'remove').mockImplementation(async (key) => {
            if (key.endsWith(':b')) throw new Error('disk error');
            storage.data.delete(key);
        });

        await expect(durable.clear()).rejects.toThrow('disk error');

        expect([...storage.data.keys()]).toEqual(['assuredd:default', 'assuredd:default:b']);
        expect(seen.map((listener) => listener.mock.calls)).toEqual([[[0]], [], [[0]]]);
        expect(await entries[1]!.read()).toBe(1);

        remove.mockRestore();
        await createDurableStorage(storage, { logger: silent() }).clear();
        expect(storage.data.size).toBe(0);
    });

    it('lists again what is saved after clear(), so the next start can clear it', async () => {
        const storage = createMemoryStorage();
        const durable = createDurableStorage(storage, { logger: silent() });
        await durable.entry('counter', counter).update(() => 1);
        await durable.clear();
        await durable.entry('counter', counter).update(() => 2);

        const restarted = createMemoryStorage(Object.fromEntries(storage.data));
        await createDurableStorage(restarted, { logger: silent() }).clear();
        expect(restarted.data.size).toBe(0);
    });

    it('ends the session of every client of the namespace as soon as clear() is called', async () => {
        const storage = createMemoryStorage();
        const [first, second] = [1, 2].map(() => createDurableStorage(storage, { logger: silent() }));
        const stranger = createDurableStorage(storage, { namespace: 'other', logger: silent() });
        const session = second!.session;
        const [told, untold] = [vi.fn(), vi.fn()];
        second!.onClear(told);
        second!.onClear(untold)();
        stranger.onClear(untold);

        const cleared = first!.clear();

        expect(session.aborted).toBe(true);
        expect(second!.session.aborted).toBe(false);
        expect(second!.session).toBe(first!.session);
        expect(stranger.session.aborted).toBe(false);
        expect(told).toHaveBeenCalledOnce();
        expect(untold).not.toHaveBeenCalled();
        await cleared;
    });

    it('encodes the namespace so any courier id is a safe key', async () => {
        const storage = createMemoryStorage();
        await createDurableStorage(storage, {
            namespace: 'a:b/c@d.e',
            logger: silent(),
        })
            .entry('counter', counter)
            .update(() => 1);

        expect([...storage.data.keys()]).toContain('assuredd:a%3Ab%2Fc%40d.e:counter');
    });

    it('rejects bad namespaces, keys and versions', () => {
        const storage: KeyValueStorage = createMemoryStorage();
        const durable = createDurableStorage(storage, { logger: silent() });

        expect(() => createDurableStorage(storage, { namespace: ' ', logger: silent() })).toThrow(TypeError);
        expect(() => durable.entry('', counter)).toThrow(TypeError);
        expect(() => durable.entry('a:b', counter)).toThrow(TypeError);
        expect(() => durable.entry('counter', { ...counter, version: 0 })).toThrow(TypeError);
        expect(() => durable.entry('counter', { ...counter, version: 1.5 })).toThrow(TypeError);
    });
});
