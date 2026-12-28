import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { VisitRepository } from '@domain/visits/visit.repository';
import type { Env } from '@infrastructure/config';
import { HOUR_MS } from '@infrastructure/shared/time';

import { AbandonedVisitJob } from './abandoned-visit.job';

const LIMIT_HOURS = 24;
const START = new Date('2026-01-10T10:00:00.000Z');

const cancelActiveCreatedBefore = vi.fn<VisitRepository['cancelActiveCreatedBefore']>().mockResolvedValue(0);
const get = vi.fn().mockReturnValue(LIMIT_HOURS);
const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
let job: AbandonedVisitJob;

beforeEach(() => {
    vi.useFakeTimers({ now: START });
    vi.clearAllMocks();
    Logger.overrideLogger(logger);
    job = new AbandonedVisitJob(
        { cancelActiveCreatedBefore } as unknown as VisitRepository,
        { now: () => new Date() },
        { get } as unknown as ConfigService<Env, true>,
    );
});

afterEach(() => {
    job.onModuleDestroy();
    vi.useRealTimers();
});

it('closes the visits that are older than the limit, every hour', async () => {
    job.onModuleInit();
    await vi.advanceTimersByTimeAsync(HOUR_MS);

    expect(get).toHaveBeenCalledWith('VISIT_CLOSE_AFTER_HOURS', { infer: true });
    expect(cancelActiveCreatedBefore.mock.calls).toEqual([
        [new Date('2026-01-09T10:00:00.000Z')],
        [new Date('2026-01-09T11:00:00.000Z')],
    ]);
});

it('writes to the log only when it closed something', async () => {
    cancelActiveCreatedBefore.mockResolvedValueOnce(0).mockResolvedValueOnce(3);
    job.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    expect(logger.log).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(HOUR_MS);
    expect(logger.log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Cancelled 3 visit(s)'), 'AbandonedVisitJob');
    expect(logger.error).not.toHaveBeenCalled();
});
