import { expect, it, vi } from 'vitest';

import { leaveApp, returnToApp } from '@/shared/testing/react-native';

import { onReturnToApp } from './on-return-to-app';

it('runs each time the courier returns to the app, until it is stopped', () => {
    const run = vi.fn();
    const stop = onReturnToApp(run);
    leaveApp();
    expect(run).not.toHaveBeenCalled();

    returnToApp();
    returnToApp();
    expect(run).toHaveBeenCalledTimes(2);

    stop();
    returnToApp();
    expect(run).toHaveBeenCalledTimes(2);
});
