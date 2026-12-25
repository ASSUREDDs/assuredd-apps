import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';

import { PeriodicJob } from './periodic-job';

const INTERVAL_MS = 1_000;

class TestJob extends PeriodicJob {
    readonly run = vi.fn(async () => undefined);

    constructor() {
        super(INTERVAL_MS);
    }
}

const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
let job: TestJob;

beforeEach(() => {
    vi.useFakeTimers();
    logger.error.mockClear();
    Logger.overrideLogger(logger);
    job = new TestJob();
});

afterEach(() => {
    job.onModuleDestroy();
    vi.useRealTimers();
});

it('runs at the start and then after each interval', async () => {
    job.onModuleInit();
    expect(job.run).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
    expect(job.run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(job.run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(job.run).toHaveBeenCalledTimes(3);
});

it('logs a failure and goes on', async () => {
    job.run.mockRejectedValueOnce(new Error('The database is down'));
    job.onModuleInit();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(job.run).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('The database is down'), undefined, 'TestJob');
});

it('stops with the app', async () => {
    job.onModuleInit();
    job.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(job.run).toHaveBeenCalledTimes(1);
});
