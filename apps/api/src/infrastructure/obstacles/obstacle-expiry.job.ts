import { Inject, Injectable } from '@nestjs/common';

import { OBSTACLE_REPOSITORY, type ObstacleRepository } from '@domain/obstacles/obstacle.repository';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';
import { PeriodicJob } from '@infrastructure/shared/periodic-job';

const INTERVAL_MS = 5 * 60 * 1000;

@Injectable()
export class ObstacleExpiryJob extends PeriodicJob {
    constructor(
        @Inject(OBSTACLE_REPOSITORY) private readonly obstacles: ObstacleRepository,
        @Inject(CLOCK) private readonly clock: Clock,
    ) {
        super(INTERVAL_MS);
    }

    protected async run(): Promise<void> {
        const expired = await this.obstacles.expireDue(this.clock.now());
        if (expired > 0) this.logger.log(`Expired ${expired} obstacle(s)`);
    }
}
