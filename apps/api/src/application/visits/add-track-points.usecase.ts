import { Inject, Injectable } from '@nestjs/common';

import { err, ok, type Result } from '@domain/shared/result';
import { VisitNotFoundError } from '@domain/visits/domain-error';
import type { TrackPoint } from '@domain/visits/visit.entity';
import { VISIT_REPOSITORY, type VisitRepository } from '@domain/visits/visit.repository';
import { futureErrorMs, type VisitLimits } from '@domain/visits/visit-event';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';

import { VISIT_LIMITS } from './ports/visit-limits.port';

export interface AddTrackPointsInput {
    tenantId: string;
    courierId: string;
    visitId: string;
    points: TrackPoint[];
}

@Injectable()
export class AddTrackPointsUseCase {
    constructor(
        @Inject(VISIT_REPOSITORY) private readonly visits: VisitRepository,
        @Inject(CLOCK) private readonly clock: Clock,
        @Inject(VISIT_LIMITS) private readonly limits: VisitLimits,
    ) {}

    async execute(input: AddTrackPointsInput): Promise<Result<{ accepted: number; ignored: number }, VisitNotFoundError>> {
        const visit = await this.visits.find(input.tenantId, input.courierId, input.visitId);
        if (!visit) return err(new VisitNotFoundError());

        const now = this.clock.now();
        const usable = input.points.filter((point) => !futureErrorMs(point.at, now, this.limits.clockToleranceMs));

        const accepted = usable.length > 0 ? await this.visits.addPoints(input.tenantId, input.courierId, input.visitId, usable) : 0;
        return ok({ accepted, ignored: input.points.length - usable.length });
    }
}
