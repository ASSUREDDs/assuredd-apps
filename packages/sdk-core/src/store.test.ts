import { describe, expect, it, vi } from 'vitest';

import { createStore, patchStore, readonly } from './store';

describe('createStore', () => {
    it('returns the current value and notifies subscribers on change', () => {
        const store = createStore(1);
        const listener = vi.fn();
        store.subscribe(listener);

        store.set(2);
        store.update((value) => value + 1);

        expect(store.get()).toBe(3);
        expect(listener).toHaveBeenCalledTimes(2);
    });

    it('does not notify when the value is the same', () => {
        const value = { a: 1 };
        const store = createStore(value);
        const listener = vi.fn();
        store.subscribe(listener);

        store.set(value);
        store.update((current) => current);

        expect(listener).not.toHaveBeenCalled();
    });

    it('stops notifying after unsubscribe, also when unsubscribing during a notification', () => {
        const store = createStore(0);
        const second = vi.fn();
        const unsubscribeSecond = store.subscribe(second);
        const first = vi.fn(() => unsubscribeSecond());
        store.subscribe(first);

        store.set(1);
        store.set(2);

        expect(first).toHaveBeenCalledTimes(2);
        expect(second).toHaveBeenCalledTimes(1);
    });

    it('is patched only when a value differs', () => {
        const store = createStore({ a: 1, b: Number.NaN });
        const listener = vi.fn();
        store.subscribe(listener);

        patchStore(store, { a: 1, b: Number.NaN });
        expect(listener).not.toHaveBeenCalled();
        patchStore(store, { a: 2 });

        expect(store.get()).toEqual({ a: 2, b: Number.NaN });
        expect(listener).toHaveBeenCalledOnce();
    });

    it('can be exposed read-only', () => {
        const store = createStore('a');
        const view = readonly(store);
        const listener = vi.fn();
        view.subscribe(listener);

        store.set('b');

        expect(view.get()).toBe('b');
        expect(listener).toHaveBeenCalledOnce();
        expect(view).not.toHaveProperty('set');
    });
});
