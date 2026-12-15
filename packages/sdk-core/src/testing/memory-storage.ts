import type { KeyValueStorage } from '../platform';

export interface MemoryStorage extends KeyValueStorage {
    readonly data: Map<string, string>;
}

export function createMemoryStorage(initial: Record<string, string> = {}): MemoryStorage {
    const data = new Map(Object.entries(initial));
    return {
        data,
        get: async (key) => data.get(key) ?? null,
        set: async (key, value) => {
            data.set(key, value);
        },
        remove: async (key) => {
            data.delete(key);
        },
    };
}
