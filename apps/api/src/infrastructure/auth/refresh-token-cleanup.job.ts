import { Inject, Injectable } from '@nestjs/common';

import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '@domain/auth/refresh-token.repository';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';
import { PeriodicJob } from '@infrastructure/shared/periodic-job';
import { HOUR_MS } from '@infrastructure/shared/time';

@Injectable()
export class RefreshTokenCleanupJob extends PeriodicJob {
    constructor(
        @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokens: RefreshTokenRepository,
        @Inject(CLOCK) private readonly clock: Clock,
    ) {
        super(HOUR_MS);
    }

    protected async run(): Promise<void> {
        const deleted = await this.refreshTokens.deleteExpired(this.clock.now());
        if (deleted > 0) this.logger.log(`Deleted ${deleted} expired refresh token(s)`);
    }
}
