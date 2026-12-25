import { Inject, Injectable } from '@nestjs/common';

import { InvalidRefreshTokenError, RefreshInProgressError } from '@domain/auth/domain-error';
import type { RefreshToken } from '@domain/auth/refresh-token.entity';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '@domain/auth/refresh-token.repository';
import { USER_REPOSITORY, type UserRepository } from '@domain/auth/user.repository';
import { err, ok, type Result } from '@domain/shared/result';
import { CLOCK, type Clock } from '@application/shared/ports/clock.port';

import type { AuthSession } from './auth-session';
import { REFRESH_POLICY, type RefreshPolicy } from './ports/refresh-policy.port';
import { RefreshTokenFinder } from './refresh-token-finder';
import { SessionIssuer } from './session-issuer';

type Decision = 'issue' | 'wait' | 'refuse';

export type RefreshTokenPair = Pick<AuthSession, 'accessToken' | 'refreshToken'>;

@Injectable()
export class RefreshUseCase {
    constructor(
        @Inject(USER_REPOSITORY) private readonly usersRepository: UserRepository,
        @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokensRepository: RefreshTokenRepository,
        @Inject(CLOCK) private readonly clock: Clock,
        @Inject(REFRESH_POLICY) private readonly policy: RefreshPolicy,
        private readonly finder: RefreshTokenFinder,
        private readonly sessionIssuer: SessionIssuer,
    ) {}

    async execute(refreshToken: string): Promise<Result<RefreshTokenPair, InvalidRefreshTokenError | RefreshInProgressError>> {
        const token = await this.finder.find(refreshToken);
        if (!token) return err(new InvalidRefreshTokenError());

        const now = this.clock.now();
        const decision = await this.decide(token, now);
        if (decision === 'wait') return err(new RefreshInProgressError());
        if (decision === 'refuse') {
            await this.refreshTokensRepository.revokeAllForUser(token.userId, now);
            return err(new InvalidRefreshTokenError());
        }

        if (token.expiresAt.getTime() < now.getTime()) return err(new InvalidRefreshTokenError());

        const user = await this.usersRepository.findById(token.userId);
        if (!user) return err(new InvalidRefreshTokenError());

        const { session, tokenRecord } = this.sessionIssuer.prepare(user);
        const isReplaced = await this.refreshTokensRepository.replace({ token, next: tokenRecord, at: now });
        if (!isReplaced) return err(new RefreshInProgressError());

        return ok({ accessToken: session.accessToken, refreshToken: session.refreshToken });
    }

    private async decide({ revokedAt, replacedByTokenId }: RefreshToken, now: Date): Promise<Decision> {
        if (!revokedAt) return 'issue';
        if (!replacedByTokenId || now.getTime() - revokedAt.getTime() > this.policy.repeatMs) return 'refuse';

        const replacement = await this.refreshTokensRepository.findById(replacedByTokenId);
        if (!replacement || replacement.revokedAt) return 'refuse';
        return now.getTime() - replacement.createdAt.getTime() < this.policy.pauseMs ? 'wait' : 'issue';
    }
}
