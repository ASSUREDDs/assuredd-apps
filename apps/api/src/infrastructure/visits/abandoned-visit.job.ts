import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { VISIT_REPOSITORY, type VisitRepository } from '@domain/visits/visit.repository';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';
import type { Env } from '@infrastructure/config';
import { PeriodicJob } from '@infrastructure/shared/periodic-job';
import { HOUR_MS } from '@infrastructure/shared/time';

@Injectable()
export class AbandonedVisitJob extends PeriodicJob {
    constructor(
        @Inject(VISIT_REPOSITORY) private readonly visits: VisitRepository,
        @Inject(CLOCK) private readonly clock: Clock,
        private readonly config: ConfigService<Env, true>,
    ) {
        super(HOUR_MS);
    }

    protected async run(): Promise<void> {
        const hours = this.config.get('VISIT_CLOSE_AFTER_HOURS', { infer: true });
        const closed = await this.visits.cancelActiveCreatedBefore(new Date(this.clock.now().getTime() - hours * HOUR_MS));
        if (closed > 0) this.logger.log(`Cancelled ${closed} visit(s) that the phone did not finish in ${hours} hours`);
    }
}
