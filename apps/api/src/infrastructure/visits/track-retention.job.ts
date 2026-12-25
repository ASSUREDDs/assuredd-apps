import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { VISIT_REPOSITORY, type VisitRepository } from '@domain/visits/visit.repository';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';
import type { Env } from '@infrastructure/config';
import { PeriodicJob } from '@infrastructure/shared/periodic-job';
import { DAY_MS, HOUR_MS } from '@infrastructure/shared/time';

@Injectable()
export class TrackRetentionJob extends PeriodicJob {
    constructor(
        @Inject(VISIT_REPOSITORY) private readonly visits: VisitRepository,
        @Inject(CLOCK) private readonly clock: Clock,
        private readonly config: ConfigService<Env, true>,
    ) {
        super(HOUR_MS);
    }

    protected async run(): Promise<void> {
        const retentionDays = this.config.get('TRACK_RETENTION_DAYS', { infer: true });
        const deleted = await this.visits.purgePointsBefore(new Date(this.clock.now().getTime() - retentionDays * DAY_MS));
        if (deleted > 0) this.logger.log(`Deleted ${deleted} track point(s) older than ${retentionDays} days`);
    }
}
