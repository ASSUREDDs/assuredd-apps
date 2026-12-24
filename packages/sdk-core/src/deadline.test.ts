import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { waitAtMost, withDeadline } from './deadline';

const never = () => new Promise<never>(() => {});
const late = () => new Error('late');

describe('deadlines', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('returns the result and leaves no timer', async () => {
        expect(await withDeadline(Promise.resolve(1), 100, late)).toBe(1);
        await waitAtMost(Promise.resolve(), 100);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('fails with the given error when the time is over', async () => {
        const result = expect(withDeadline(never(), 100, late)).rejects.toThrow('late');
        await vi.advanceTimersByTimeAsync(100);
        await result;
    });

    it('stops waiting without an error in waitAtMost', async () => {
        const done = vi.fn();
        void waitAtMost(never(), 100).then(done);
        await vi.advanceTimersByTimeAsync(99);
        expect(done).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(done).toHaveBeenCalledOnce();
    });
});
