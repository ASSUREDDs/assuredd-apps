import type { RefreshToken } from './refresh-token.entity';

export interface TokenReplacement {
    token: RefreshToken;
    next: RefreshToken;
    at: Date;
}

export interface RefreshTokenRepository {
    save(token: RefreshToken): Promise<void>;
    findById(id: string): Promise<RefreshToken | null>;
    replace(replacement: TokenReplacement): Promise<boolean>;
    closeSession(token: RefreshToken, at: Date): Promise<void>;
    revokeAllForUser(userId: string, at: Date): Promise<void>;
    deleteExpired(now: Date): Promise<number>;
}

export const REFRESH_TOKEN_REPOSITORY = Symbol('RefreshTokenRepository');
