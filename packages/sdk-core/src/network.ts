import type { ClientContext } from './client';

export function onNetworkReturn({ network, logger }: ClientContext, listener: (wasOffline: boolean) => void): () => void {
    let wasOnline: boolean | undefined;
    let unsubscribe: (() => void) | undefined;

    const onChange = (isOnline: boolean) => {
        const before = wasOnline;
        wasOnline = isOnline;
        if (isOnline && before !== true) listener(before === false);
    };

    try {
        unsubscribe = network?.subscribe(onChange);
    } catch (error) {
        logger.error('Subscribing to the network state failed', error);
    }

    return () => {
        try {
            unsubscribe?.();
        } catch (error) {
            logger.error('Unsubscribing from the network state failed', error);
        }
    };
}
