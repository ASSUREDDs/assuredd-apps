import { Inject, Injectable, Logger } from '@nestjs/common';

import { err, ok, type Result } from '@domain/shared/result';
import { VisitNotFoundError } from '@domain/visits/domain-error';
import { type Visit, type VisitEventType, VisitStatus } from '@domain/visits/visit.entity';
import { VISIT_REPOSITORY, type VisitRepository } from '@domain/visits/visit.repository';
import { decideVisitEvent, VisitEventAction, type VisitEventDecision, type VisitLimits } from '@domain/visits/visit-event';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';

import { clockWarning } from './clock-warning';
import { VISIT_LIMITS } from './ports/visit-limits.port';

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
        @Inject(VISIT_LIMITS) private readonly limits: VisitLimits,
    ) {}

    async execute(input: RecordVisitEventInput): Promise<Result<Visit, VisitNotFoundError>> {
        const { tenantId, courierId, visitId, type, at } = input;
        const visit = await this.visits.find(tenantId, courierId, visitId);
        if (!visit) return err(new VisitNotFoundError());

        const decision = decideVisitEvent(visit, type, at, this.clock.now(), this.limits);
        if (visit.status === VisitStatus.Active && decision.action !== VisitEventAction.Apply && decision.clockErrorMs) {
            this.logger.warn(clockWarning(type, visitId, decision.clockErrorMs));
        }

        const updated = await this.carryOut(decision, visit, input);
        return updated ? ok(updated) : err(new VisitNotFoundError());
    }

    private async carryOut(decision: VisitEventDecision, visit: Visit, input: RecordVisitEventInput): Promise<Visit | null> {
        const { tenantId, courierId, visitId, type } = input;
        switch (decision.action) {
            case VisitEventAction.Ignore:
                return visit;
            case VisitEventAction.FinishWithoutTime:
                return this.visits.finishWithoutTime(tenantId, courierId, visitId, decision.status);
            case VisitEventAction.Apply:
                return this.visits.applyEvent(tenantId, courierId, visitId, type, decision.at);
        }
    }
}
