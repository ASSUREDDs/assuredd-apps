export function abortError(signal: AbortSignal): unknown {
    if (signal.reason !== undefined) return signal.reason;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    return error;
}

export async function withDeadline<T>(work: Promise<T>, timeoutMs: number, timeoutError: () => Error, signal?: AbortSignal): Promise<T> {
    let stopWaiting = () => {};
    const interruption = new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(timeoutError()), timeoutMs);
        const onAbort = () => reject(abortError(signal!));
        signal?.addEventListener('abort', onAbort);
        stopWaiting = () => {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        };
    });
    try {
        return await Promise.race([work, interruption]);
    } finally {
        stopWaiting();
    }
}

export async function waitAtMost(work: Promise<unknown>, timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
    });
    try {
        await Promise.race([work, timeout]);
    } finally {
        clearTimeout(timer);
    }
}
