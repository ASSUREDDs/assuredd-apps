import { expect, it, vi } from 'vitest';

import type { TrackPoint, Visit } from '@domain/visits/visit.entity';
import type { VisitRepository } from '@domain/visits/visit.repository';

import { AddTrackPointsUseCase } from './add-track-points.usecase';

const TOLERANCE_MS = 5 * 60 * 1000;
const NOW = new Date('2026-01-01T10:00:00.000Z');
const pointAt = (ms: number): TrackPoint => ({ at: new Date(NOW.getTime() + ms), position: [24.03, 49.84], accuracyM: 5 });

it('ignores only the points further in the future than the tolerance', async () => {
    const find = vi.fn<VisitRepository['find']>().mockResolvedValue({ id: 'visit' } as Visit);
    const addPoints = vi.fn<VisitRepository['addPoints']>().mockImplementation(async (...args) => args[3].length);
    const useCase = new AddTrackPointsUseCase(
        { find, addPoints } as unknown as VisitRepository,
        { now: () => NOW },
        { maxAgeMs: 1, clockToleranceMs: TOLERANCE_MS },
    );
    const usable = [pointAt(-1), pointAt(TOLERANCE_MS)];

    const result = await useCase.execute({
        tenantId: 'tenant',
        courierId: 'courier',
        visitId: 'visit',
        points: [...usable, pointAt(TOLERANCE_MS + 1)],
    });
    expect(result).toEqual({ ok: true, value: { accepted: 2, ignored: 1 } });
    expect(addPoints).toHaveBeenCalledExactlyOnceWith('tenant', 'courier', 'visit', usable);
});
