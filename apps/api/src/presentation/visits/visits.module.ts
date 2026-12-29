import { FUTURE_TOLERANCE_MS, MAX_DELIVERY_AGE_MS } from '@app/contracts';
import { Module } from '@nestjs/common';

import { VISIT_REPOSITORY } from '@domain/visits/visit.repository';
import type { VisitLimits } from '@domain/visits/visit-event';
import { CLOCK } from '@application/shared/ports/clock.port';
import { AddTrackPointsUseCase } from '@application/visits/add-track-points.usecase';
import { GetVisitUseCase } from '@application/visits/get-visit.usecase';
import { VISIT_LIMITS } from '@application/visits/ports/visit-limits.port';
import { RecordVisitEventUseCase } from '@application/visits/record-visit-event.usecase';
import { StartVisitUseCase } from '@application/visits/start-visit.usecase';
import { SystemClock } from '@infrastructure/shared/system-clock';
import { AbandonedVisitJob } from '@infrastructure/visits/abandoned-visit.job';
import { DrizzleVisitRepository } from '@infrastructure/visits/drizzle-visit.repository';
import { TrackRetentionJob } from '@infrastructure/visits/track-retention.job';

import { AuthModule } from '../auth/auth.module';
import { DomainErrorHttpMapper } from '../shared/domain-error-http.mapper';
import { VisitsController } from './visits.controller';

@Module({
    imports: [AuthModule],
    controllers: [VisitsController],
    providers: [
        StartVisitUseCase,
        GetVisitUseCase,
        RecordVisitEventUseCase,
        AddTrackPointsUseCase,
        AbandonedVisitJob,
        TrackRetentionJob,
        DomainErrorHttpMapper,
        { provide: VISIT_REPOSITORY, useClass: DrizzleVisitRepository },
        { provide: CLOCK, useClass: SystemClock },
        {
            provide: VISIT_LIMITS,
            useValue: { maxAgeMs: MAX_DELIVERY_AGE_MS, clockToleranceMs: FUTURE_TOLERANCE_MS } satisfies VisitLimits,
        },
    ],
})
export class VisitsModule {}
