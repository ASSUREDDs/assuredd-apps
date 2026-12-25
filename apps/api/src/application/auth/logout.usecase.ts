import { Inject, Injectable } from '@nestjs/common';

import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '@domain/auth/refresh-token.repository';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';

import { RefreshTokenFinder } from './refresh-token-finder';

@Injectable()
export class LogoutUseCase {
    constructor(
        @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokensRepository: RefreshTokenRepository,
        @Inject(CLOCK) private readonly clock: Clock,
        private readonly finder: RefreshTokenFinder,
    ) {}

    async execute(refreshToken: string): Promise<void> {
        const token = await this.finder.find(refreshToken);
        if (token) await this.refreshTokensRepository.closeSession(token, this.clock.now());
    }
}
