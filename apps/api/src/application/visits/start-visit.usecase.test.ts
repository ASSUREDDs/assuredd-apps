import { beforeEach, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';

import type { VisitRepository } from '@domain/visits/visit.repository';

import { StartVisitUseCase } from './start-visit.usecase';

const TOLERANCE_MS = 5 * 60 * 1000;
const NOW = new Date('2026-01-01T10:00:00.000Z');
const fromNow = (ms: number) => new Date(NOW.getTime() + ms);

const create = vi.fn<VisitRepository['create']>();
const find = vi.fn<VisitRepository['find']>();
const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
const startVisit = new StartVisitUseCase(
    { create, find } as unknown as VisitRepository,
    { now: () => NOW },
    { maxAgeMs: 1, clockToleranceMs: TOLERANCE_MS },
);

const start = (startedAt: Date) =>
    startVisit.execute({ tenantId: 'tenant', courierId: 'courier', id: 'visit', destination: [24.03, 49.84], startedAt });

beforeEach(() => {
    vi.resetAllMocks();
    Logger.overrideLogger(logger);
    create.mockResolvedValue('created');
    find.mockResolvedValue(null);
});

it.each([
    ['sent days later', -3 * 24 * 60 * 60 * 1000],
    ['in the future within the tolerance', TOLERANCE_MS],
])('keeps the time of a start %s', async (_, ms) => {
    await start(fromNow(ms));
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'visit', startedAt: fromNow(ms) }));
    expect(logger.warn).not.toHaveBeenCalled();
});

it('replaces a start further in the future with the time of the server, and warns once', async () => {
    await start(fromNow(TOLERANCE_MS + 1_000));
    create.mockResolvedValue('exists');
    await start(fromNow(TOLERANCE_MS + 1_000));

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ startedAt: NOW }));
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        'Wrong phone clock: start of visit visit is 301 s in the future',
        'StartVisitUseCase',
    );
});
