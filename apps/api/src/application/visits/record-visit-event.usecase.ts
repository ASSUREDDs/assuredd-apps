import { Inject, Injectable, Logger } from '@nestjs/common';

import { err, ok, type Result } from '@domain/shared/result';
import { VisitNotFoundError } from '@domain/visits/domain-error';
import type { Visit, VisitEventType } from '@domain/visits/visit.entity';
import { VISIT_REPOSITORY, type VisitRepository } from '@domain/visits/visit.repository';
import { decideVisitEvent, type VisitEventDecision } from '@domain/visits/visit-event';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';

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
    private readonly logger = new Logger(RecordVisitEventUseCase.name);

    constructor(
        @Inject(VISIT_REPOSITORY) private readonly visits: VisitRepository,
        @Inject(CLOCK) private readonly clock: Clock,
        @Inject(VISIT_POLICY) private readonly policy: VisitPolicy,
    ) {}

    async execute(input: RecordVisitEventInput): Promise<Result<Visit, VisitNotFoundError>> {
        const { tenantId, courierId, visitId, type, at } = input;
        const visit = await this.visits.find(tenantId, courierId, visitId);
        if (!visit) return err(new VisitNotFoundError());

        const decision = decideVisitEvent(visit, type, at, this.clock.now(), this.policy);
        if (decision.action !== 'apply' && decision.clockErrorMs) this.warnOfClock(visitId, type, decision.clockErrorMs);

        const updated = await this.carryOut(decision, visit, input);
        return updated ? ok(updated) : err(new VisitNotFoundError());
    }

    private async carryOut(decision: VisitEventDecision, visit: Visit, input: RecordVisitEventInput): Promise<Visit | null> {
        const { tenantId, courierId, visitId, type } = input;
        switch (decision.action) {
            case 'ignore':
                return visit;
            case 'finish_without_time':
                return this.visits.finishWithoutTime(tenantId, courierId, visitId, decision.status);
            case 'apply':
                return this.visits.applyEvent(tenantId, courierId, visitId, type, decision.at);
        }
    }

    private warnOfClock(visitId: string, type: VisitEventType, clockErrorMs: number): void {
        const seconds = Math.round(Math.abs(clockErrorMs) / 1000);
        const place = clockErrorMs > 0 ? 'in the future' : 'before the previous event of the visit';
        this.logger.warn(`Wrong phone clock: ${type} of visit ${visitId} is ${seconds} s ${place}`);
    }
}
