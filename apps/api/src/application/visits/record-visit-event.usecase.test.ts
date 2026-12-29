import { beforeEach, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';

import type { Visit, VisitEventType } from '@domain/visits/visit.entity';
import type { VisitRepository } from '@domain/visits/visit.repository';

import { RecordVisitEventUseCase } from './record-visit-event.usecase';

const POLICY = { maxAgeMs: 12 * 60 * 60 * 1000, clockToleranceMs: 5 * 60 * 1000 };
const OWN = ['tenant', 'courier', 'visit'] as const;
const NOW = new Date('2026-01-03T10:00:00.000Z');
const VISIT: Visit = {
    id: 'visit',
    destination: [24.03, 49.84],
    label: null,
    status: 'active',
    startedAt: new Date('2026-01-01T10:00:00.000Z'),
    arrivedAt: null,
    doorAt: null,
    finishedAt: null,
    pointCount: 0,
};
const APPLIED: Visit = { ...VISIT, label: 'applied' };
const CLOSED: Visit = { ...VISIT, label: 'closed' };

const find = vi.fn<VisitRepository['find']>();
const applyEvent = vi.fn<VisitRepository['applyEvent']>();
const finishWithoutTime = vi.fn<VisitRepository['finishWithoutTime']>();
const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
const recordEvent = new RecordVisitEventUseCase(
    { find, applyEvent, finishWithoutTime } as unknown as VisitRepository,
    { now: () => NOW },
    POLICY,
);

const record = (type: VisitEventType, at: string) =>
    recordEvent.execute({ tenantId: 'tenant', courierId: 'courier', visitId: 'visit', type, at: new Date(at) });

beforeEach(() => {
    vi.resetAllMocks();
    Logger.overrideLogger(logger);
    find.mockResolvedValue(VISIT);
    applyEvent.mockResolvedValue(APPLIED);
    finishWithoutTime.mockResolvedValue(CLOSED);
});

it('stores the time of an event, and the start for an event slightly before it', async () => {
    expect(await record('reached_door', '2026-01-01T10:30:00.000Z')).toEqual({ ok: true, value: APPLIED });
    await record('reached_door', '2026-01-01T09:59:00.000Z');

    expect(applyEvent.mock.calls).toEqual([
        [...OWN, 'reached_door', new Date('2026-01-01T10:30:00.000Z')],
        [...OWN, 'reached_door', VISIT.startedAt],
    ]);
    expect(finishWithoutTime).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
});

it('closes a forgotten delivery without a time and without a warning about the clock', async () => {
    expect(await record('reached_door', '2026-01-02T10:00:00.000Z')).toEqual({ ok: true, value: CLOSED });
    expect(finishWithoutTime).toHaveBeenCalledExactlyOnceWith(...OWN, 'cancelled');
    expect(applyEvent).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
});

it('finishes the visit without a time when the time is wrong, and warns', async () => {
    expect(await record('reached_door', '2026-01-03T12:00:00.000Z')).toEqual({ ok: true, value: CLOSED });
    expect(finishWithoutTime).toHaveBeenCalledExactlyOnceWith(...OWN, 'completed');
    expect(applyEvent).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        'Wrong phone clock: reached_door of visit visit is 7200 s in the future',
        'RecordVisitEventUseCase',
    );
});

it('changes nothing on an arrival with a wrong time, and warns', async () => {
    expect(await record('arrived_at_house', '2026-01-01T09:50:00.000Z')).toEqual({ ok: true, value: VISIT });
    expect(applyEvent).not.toHaveBeenCalled();
    expect(finishWithoutTime).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        'Wrong phone clock: arrived_at_house of visit visit is 600 s before the previous event of the visit',
        'RecordVisitEventUseCase',
    );
});

it('does not warn again about an event repeated after the visit is finished', async () => {
    find.mockResolvedValue({ ...VISIT, status: 'completed' });
    await record('reached_door', '2026-01-03T12:00:00.000Z');
    await record('arrived_at_house', '2026-01-03T12:00:00.000Z');
    expect(logger.warn).not.toHaveBeenCalled();
});

it('answers that a visit of another courier is not found', async () => {
    find.mockResolvedValue(null);

    expect(await record('cancelled', '2026-01-01T10:30:00.000Z')).toMatchObject({ ok: false, error: { code: 'VISIT_NOT_FOUND' } });
    expect(applyEvent).not.toHaveBeenCalled();
});
