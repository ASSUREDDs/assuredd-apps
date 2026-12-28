import { Inject, Injectable } from '@nestjs/common';

import { err, ok, type Result } from '@domain/shared/result';
import { VisitNotFoundError } from '@domain/visits/domain-error';
import { type Visit, VisitEventType } from '@domain/visits/visit.entity';
import { VISIT_REPOSITORY, type VisitRepository } from '@domain/visits/visit.repository';

import { VISIT_POLICY, type VisitPolicy } from './ports/visit-policy.port';

export interface RecordVisitEventInput {
    tenantId: string;
    courierId: string;
    visitId: string;
    type: VisitEventType;
    at: Date;
}

@Injectable()
export class RecordVisitEventUseCase {
    constructor(
        @Inject(VISIT_REPOSITORY) private readonly visits: VisitRepository,
        @Inject(VISIT_POLICY) private readonly policy: VisitPolicy,
    ) {}

    async execute(input: RecordVisitEventInput): Promise<Result<Visit, VisitNotFoundError>> {
        const { tenantId, courierId, visitId, type, at } = input;
        const visit = await this.visits.find(tenantId, courierId, visitId);
        if (!visit) return err(new VisitNotFoundError());

        const isForgotten = type !== VisitEventType.ArrivedAtHouse && at.getTime() - visit.startedAt.getTime() > this.policy.maxAgeMs;
        const updated = isForgotten
            ? await this.visits.cancelWithoutFinishTime(tenantId, courierId, visitId)
            : await this.visits.applyEvent(tenantId, courierId, visitId, type, at);
        return updated ? ok(updated) : err(new VisitNotFoundError());
    }
}
