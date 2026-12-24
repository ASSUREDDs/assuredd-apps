export interface ReadableStore<T> {
    get(): T;
    subscribe(listener: () => void): () => void;
}

export interface WritableStore<T> extends ReadableStore<T> {
    set(value: T): void;
    update(change: (current: T) => T): void;
}

export function createStore<T>(initial: T, onListenerError?: (error: unknown) => void): WritableStore<T> {
    let value = initial;
    const listeners = new Set<() => void>();

    const set = (next: T) => {
        if (Object.is(next, value)) return;
        value = next;
        for (const listener of [...listeners]) {
            try {
                listener();
            } catch (error) {
                if (!onListenerError) throw error;
                onListenerError(error);
            }
        }
    };

    return {
        get: () => value,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        set,
        update: (change) => set(change(value)),
    };
}

export function patchStore<T extends object>(store: WritableStore<T>, changes: Partial<T>): void {
    const current = store.get();
    const isChanged = (Object.keys(changes) as (keyof T)[]).some((key) => !Object.is(current[key], changes[key]));
    if (isChanged) store.set({ ...current, ...changes });
}

export function readonly<T>(store: ReadableStore<T>): ReadableStore<T> {
    return { get: () => store.get(), subscribe: (listener) => store.subscribe(listener) };
}
