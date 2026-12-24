export interface Notifier {
    notify(): void;
    subscribe(listener: () => void): () => void;
}

export function createNotifier(): Notifier {
    const listeners = new Set<() => void>();
    return {
        notify() {
            for (const listener of [...listeners]) listener();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}
