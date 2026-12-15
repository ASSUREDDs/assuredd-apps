import type { NetworkMonitor } from '../platform';

export interface FakeNetwork extends NetworkMonitor {
    readonly listenerCount: number;
    setOnline(online: boolean): void;
}

export function createFakeNetwork(): FakeNetwork {
    const listeners = new Set<(online: boolean) => void>();
    return {
        get listenerCount() {
            return listeners.size;
        },
        setOnline: (online) => {
            for (const listener of [...listeners]) listener(online);
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}
