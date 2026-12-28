import { Inject, Injectable, Logger } from '@nestjs/common';

import type { LngLat } from '@domain/shared/geo';
import { err, ok, type Result } from '@domain/shared/result';
import { VisitIdTakenError, VisitNotFoundError } from '@domain/visits/domain-error';
import type { Visit } from '@domain/visits/visit.entity';
import { VISIT_REPOSITORY, type VisitRepository } from '@domain/visits/visit.repository';
import { futureErrorMs } from '@domain/visits/visit-event';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';

import { VISIT_POLICY, type VisitPolicy } from './ports/visit-policy.port';

export interface StartVisitInput {
    tenantId: string;
    courierId: string;
    id: string;
    destination: LngLat;
    label?: string;
    startedAt: Date;
}

@Injectable()
export class StartVisitUseCase {
    private readonly logger = new Logger(StartVisitUseCase.name);

    constructor(
        @Inject(VISIT_REPOSITORY) private readonly visits: VisitRepository,
        @Inject(CLOCK) private readonly clock: Clock,
        @Inject(VISIT_POLICY) private readonly policy: VisitPolicy,
    ) {}

    async execute(input: StartVisitInput): Promise<Result<Visit, VisitIdTakenError | VisitNotFoundError>> {
        const now = this.clock.now();
        const clockErrorMs = futureErrorMs(input.startedAt, now, this.policy.clockToleranceMs);
        const outcome = await this.visits.create({
            id: input.id,
            tenantId: input.tenantId,
            courierId: input.courierId,
            destination: input.destination,
            label: input.label?.length ? input.label : null,
            startedAt: clockErrorMs ? now : input.startedAt,
        });
        if (outcome === 'taken') return err(new VisitIdTakenError());
        if (clockErrorMs && outcome === 'created') {
            this.logger.warn(`Wrong phone clock: visit ${input.id} starts ${Math.round(clockErrorMs / 1000)} s in the future`);
        }

        const visit = await this.visits.find(input.tenantId, input.courierId, input.id);
        return visit ? ok(visit) : err(new VisitNotFoundError());
    }
}
