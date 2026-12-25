import { Inject, Injectable } from '@nestjs/common';

import type { RefreshToken } from '@domain/auth/refresh-token.entity';
import { REFRESH_TOKEN_REPOSITORY, type RefreshTokenRepository } from '@domain/auth/refresh-token.repository';

import { TOKEN_SERVICE, type TokenService } from './ports/token.port';

@Injectable()
export class RefreshTokenFinder {
    constructor(
        @Inject(REFRESH_TOKEN_REPOSITORY) private readonly refreshTokensRepository: RefreshTokenRepository,
        @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    ) {}

    async find(refreshToken: string): Promise<RefreshToken | null> {
        const { tokenId, secret } = this.tokens.parseRefreshToken(refreshToken);
        const record = await this.refreshTokensRepository.findById(tokenId);
        return record?.tokenHash === this.tokens.hashRefreshTokenSecret(secret) ? record : null;
    }
}
