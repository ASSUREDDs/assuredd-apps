import type { z } from 'zod';

import { KEY_PATTERN, StoredKeysSchema } from './durable-schemas';
import type { KeyValueStorage, Logger } from './platform';

export interface DurableEntryDefinition<T> {
    schema: z.ZodType<T>;
    fallback: T;
    version?: number;
    migrate?: (data: unknown, fromVersion: number) => unknown;
}

export interface DurableEntry<T> {
    readonly key: string;
    read(): Promise<T>;
    update(change: (current: T) => T): Promise<T>;
    remove(): Promise<void>;
    subscribe(listener: (value: T) => void): () => void;
}

export interface DurableStorage {
    readonly namespace: string;
    readonly session: AbortSignal;
    onClear(listener: () => void): () => void;
    entry<T>(key: string, definition: DurableEntryDefinition<T>): DurableEntry<T>;
    clear(): Promise<void>;
}

export interface DurableStorageOptions {
    namespace?: string;
    logger: Logger;
}

interface Slot {
    tail: Promise<unknown>;
    loaded: boolean;
    owner: unknown;
    value: unknown;
    listeners: Set<() => void>;
}

interface Namespace {
    barrier: Promise<void>;
    session: AbortController;
    clearListeners: Set<() => void>;
    slots: Map<string, Slot>;
}

export const DEFAULT_NAMESPACE = 'default';

const namespacesByStorage = new WeakMap<KeyValueStorage, Map<string, Namespace>>();

function namespaceFor(storage: KeyValueStorage, prefix: string): Namespace {
    let namespaces = namespacesByStorage.get(storage);
    if (!namespaces) {
        namespaces = new Map();
        namespacesByStorage.set(storage, namespaces);
    }
    let shared = namespaces.get(prefix);
    if (!shared) {
        shared = { barrier: Promise.resolve(), session: new AbortController(), clearListeners: new Set(), slots: new Map() };
        namespaces.set(prefix, shared);
    }
    return shared;
}

function slotFor(shared: Namespace, storageKey: string): Slot {
    let slot = shared.slots.get(storageKey);
    if (!slot) {
        slot = { tail: Promise.resolve(), loaded: false, owner: null, value: undefined, listeners: new Set() };
        shared.slots.set(storageKey, slot);
    }
    return slot;
}

function enqueue<R>(slot: Slot, task: () => Promise<R>): Promise<R> {
    const run = slot.tail.then(task);
    slot.tail = run.catch(() => undefined);
    return run;
}

function isEnvelope(value: unknown): value is { v: number; data: unknown } {
    if (typeof value !== 'object' || value === null || !('data' in value)) return false;
    const version = (value as { v?: unknown }).v;
    return typeof version === 'number' && Number.isInteger(version) && version >= 1;
}

const indexDefinition: DurableEntryDefinition<string[]> = {
    schema: StoredKeysSchema,
    fallback: [],
};

export function createDurableStorage(storage: KeyValueStorage, options: DurableStorageOptions): DurableStorage {
    const namespace = options.namespace ?? DEFAULT_NAMESPACE;
    if (typeof namespace !== 'string' || namespace.trim() === '') {
        throw new TypeError(`storage namespace must be a non-empty string, got ${JSON.stringify(namespace)}`);
    }
    const { logger } = options;
    const prefix = `assuredd:${encodeURIComponent(namespace)}`;
    const shared = namespaceFor(storage, prefix);
    const indexSlot = slotFor(shared, prefix);

    function decode<T>(storageKey: string, raw: string | null, definition: DurableEntryDefinition<T>): T {
        if (raw === null) return definition.fallback;
        const version = definition.version ?? 1;
        let data: unknown;
        try {
            const parsed: unknown = JSON.parse(raw);
            if (!isEnvelope(parsed)) {
                logger.warn(`Stored value "${storageKey}" is unreadable and was reset`);
                return definition.fallback;
            }
            if (parsed.v === version) {
                data = parsed.data;
            } else if (parsed.v < version && definition.migrate) {
                data = definition.migrate(parsed.data, parsed.v);
            } else {
                logger.warn(`Stored value "${storageKey}" has unsupported format version ${parsed.v} and was reset`, { expected: version });
                return definition.fallback;
            }
        } catch (error) {
            logger.warn(`Stored value "${storageKey}" is unreadable and was reset`, error);
            return definition.fallback;
        }
        const result = definition.schema.safeParse(data);
        if (!result.success) {
            logger.warn(`Stored value "${storageKey}" does not match its schema and was reset`, result.error.issues);
            return definition.fallback;
        }
        return result.data;
    }

    async function load<T>(slot: Slot, storageKey: string, definition: DurableEntryDefinition<T>): Promise<T> {
        if (slot.loaded && slot.owner === definition) return slot.value as T;
        const value = decode(storageKey, await storage.get(storageKey), definition);
        slot.loaded = true;
        slot.owner = definition;
        slot.value = value;
        return value;
    }

    async function write<T>(slot: Slot, storageKey: string, definition: DurableEntryDefinition<T>, value: T): Promise<void> {
        await storage.set(storageKey, JSON.stringify({ v: definition.version ?? 1, data: value }));
        slot.value = value;
        notify(slot.listeners);
    }

    function notify(listeners: Set<() => void>): void {
        for (const listener of [...listeners]) {
            try {
                listener();
            } catch (error) {
                logger.error('A listener of the storage failed', error);
            }
        }
    }

    function forget(slot: Slot): void {
        slot.loaded = false;
        slot.value = undefined;
        notify(slot.listeners);
    }

    const register = (key: string) =>
        enqueue(indexSlot, async () => {
            const keys = await load(indexSlot, prefix, indexDefinition);
            if (!keys.includes(key)) await write(indexSlot, prefix, indexDefinition, [...keys, key]);
        });

    const unregister = (key: string) =>
        enqueue(indexSlot, async () => {
            const keys = await load(indexSlot, prefix, indexDefinition);
            if (keys.includes(key)) await write(indexSlot, prefix, indexDefinition, keys.filter((other) => other !== key));
        });

    const removeAll = async (): Promise<void> => {
        const indexed = decode(prefix, await storage.get(prefix), indexDefinition);
        const storageKeys = new Set([...indexed.map((key) => `${prefix}:${key}`), ...shared.slots.keys()]);
        storageKeys.delete(prefix);
        const failures: unknown[] = [];
        for (const storageKey of storageKeys) {
            try {
                await storage.remove(storageKey);
                const slot = shared.slots.get(storageKey);
                if (slot) forget(slot);
            } catch (error) {
                failures.push(error);
            }
        }
        if (failures.length > 0) throw failures[0];
        await storage.remove(prefix);
        forget(indexSlot);
    };

    return {
        namespace,
        get session() {
            return shared.session.signal;
        },
        onClear(listener) {
            shared.clearListeners.add(listener);
            return () => {
                shared.clearListeners.delete(listener);
            };
        },
        entry<T>(key: string, definition: DurableEntryDefinition<T>): DurableEntry<T> {
            if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
                throw new TypeError(`storage key must match ${KEY_PATTERN}, got ${JSON.stringify(key)}`);
            }
            const version = definition.version ?? 1;
            if (!Number.isInteger(version) || version < 1) {
                throw new TypeError(`storage version must be a positive integer, got ${version}`);
            }
            const storageKey = `${prefix}:${key}`;
            const slot = slotFor(shared, storageKey);
            const run = <R>(task: () => Promise<R>): Promise<R> => {
                const barrier = shared.barrier;
                return enqueue(slot, async () => {
                    await barrier;
                    return task();
                });
            };

            return {
                key,
                read: () => run(() => load(slot, storageKey, definition)),
                update: (change) =>
                    run(async () => {
                        const current = await load(slot, storageKey, definition);
                        const next = change(current);
                        if (Object.is(next, current)) return current;
                        await register(key);
                        await write(slot, storageKey, definition, next);
                        return next;
                    }),
                remove: () =>
                    run(async () => {
                        await storage.remove(storageKey);
                        forget(slot);
                        await unregister(key);
                    }),
                subscribe(listener) {
                    const onChange = () => listener(slot.loaded && slot.owner === definition ? (slot.value as T) : definition.fallback);
                    slot.listeners.add(onChange);
                    return () => {
                        slot.listeners.delete(onChange);
                    };
                },
            };
        },
        clear() {
            const previous = shared.barrier;
            const pending = [...shared.slots.values()].map((slot) => slot.tail);
            const done = (async () => {
                await previous;
                await Promise.all(pending);
                await removeAll();
            })();
            shared.barrier = done.catch(() => undefined);
            const ended = shared.session;
            shared.session = new AbortController();
            ended.abort();
            notify(shared.clearListeners);
            return done;
        },
    };
}
