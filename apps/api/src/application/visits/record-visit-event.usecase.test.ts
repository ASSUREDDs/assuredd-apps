import { beforeEach, expect, it, vi } from 'vitest';

import type { Visit, VisitEventType } from '@domain/visits/visit.entity';
import type { VisitRepository } from '@domain/visits/visit.repository';

import { RecordVisitEventUseCase } from './record-visit-event.usecase';

const MAX_AGE_MS = 12 * 60 * 60 * 1000;
const OWN = ['tenant', 'courier', 'visit'] as const;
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
const cancelWithoutFinishTime = vi.fn<VisitRepository['cancelWithoutFinishTime']>();
const recordEvent = new RecordVisitEventUseCase({ find, applyEvent, cancelWithoutFinishTime } as unknown as VisitRepository, {
    maxAgeMs: MAX_AGE_MS,
});

const record = (type: VisitEventType, ageMs: number) => {
    const at = new Date(VISIT.startedAt.getTime() + ageMs);
    return { at, result: recordEvent.execute({ tenantId: 'tenant', courierId: 'courier', visitId: 'visit', type, at }) };
};

beforeEach(() => {
    vi.resetAllMocks();
    find.mockResolvedValue(VISIT);
    applyEvent.mockResolvedValue(APPLIED);
    cancelWithoutFinishTime.mockResolvedValue(CLOSED);
});

it.each<[VisitEventType, number]>([
    ['reached_door', MAX_AGE_MS],
    ['cancelled', MAX_AGE_MS],
    ['arrived_at_house', MAX_AGE_MS + 1],
])('applies %s with its time', async (type, ageMs) => {
    const { at, result } = record(type, ageMs);

    expect(await result).toEqual({ ok: true, value: APPLIED });
    expect(applyEvent).toHaveBeenCalledExactlyOnceWith(...OWN, type, at);
    expect(cancelWithoutFinishTime).not.toHaveBeenCalled();
});

it.each<VisitEventType>(['reached_door', 'cancelled'])('cancels a forgotten delivery without a finish time on %s', async (type) => {
    expect(await record(type, MAX_AGE_MS + 1).result).toEqual({ ok: true, value: CLOSED });
    expect(cancelWithoutFinishTime).toHaveBeenCalledExactlyOnceWith(...OWN);
    expect(applyEvent).not.toHaveBeenCalled();
});

it('answers that a visit of another courier is not found', async () => {
    find.mockResolvedValue(null);

    expect(await record('cancelled', 0).result).toMatchObject({ ok: false, error: { code: 'VISIT_NOT_FOUND' } });
    expect(applyEvent).not.toHaveBeenCalled();
});
