export interface KeyValueStorage {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
}

export type LocationMode = 'approach' | 'near';

export type LocationPermission = 'always' | 'while_using' | 'denied';

export interface LocationUpdates {
    start(mode: LocationMode): Promise<void>;
    stop(): Promise<void>;
    permission(): Promise<LocationPermission>;
}

export interface NetworkMonitor {
    subscribe(listener: (online: boolean) => void): () => void;
}

export interface Logger {
    warn(message: string, details?: unknown): void;
    error(message: string, details?: unknown): void;
}

export interface PlatformAdapters {
    storage: KeyValueStorage;
    location?: LocationUpdates;
    network?: NetworkMonitor;
    clock?: () => Date;
    randomUUID?: () => string;
}
