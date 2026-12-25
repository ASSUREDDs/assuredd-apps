import type { RefreshToken } from '@domain/auth/refresh-token.entity';
import type { RefreshTokenRepository, TokenReplacement } from '@domain/auth/refresh-token.repository';
import { DEFAULT_TENANT_ID, type User, UserRole } from '@domain/auth/user.entity';
import type { UserRepository } from '@domain/auth/user.repository';

import { LogoutUseCase } from '../logout.usecase';
import type { TokenService } from '../ports/token.port';
import { RefreshUseCase } from '../refresh.usecase';
import { RefreshTokenFinder } from '../refresh-token-finder';
import { SessionIssuer } from '../session-issuer';

export const PAUSE_MS = 10_000;
export const REPEAT_MS = 60_000;
export const TOKEN_TTL_MS = 10 * REPEAT_MS;

export const USER: User = {
    id: 'courier-1',
    tenantId: DEFAULT_TENANT_ID,
    role: UserRole.Courier,
    email: 'courier@example.com',
    passwordHash: 'hash',
    firstName: 'Test',
    lastName: 'Courier',
    phone: { countryCode: '+380', number: '501234567' },
    gender: 'other',
    address: { city: 'Lviv', street: 'Test', houseNumber: '1', latitude: 49.84, longitude: 24.03 },
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

class MemoryRefreshTokens implements RefreshTokenRepository {
    readonly saved = new Map<string, RefreshToken>();

    async save(token: RefreshToken): Promise<void> {
        this.saved.set(token.id, token);
    }

    async findById(id: string): Promise<RefreshToken | null> {
        return this.saved.get(id) ?? null;
    }

    async replace({ token, next, at }: TokenReplacement): Promise<boolean> {
        if (this.saved.get(token.id) !== token) return false;
        if (token.replacedByTokenId) this.change(token.replacedByTokenId, { revokedAt: at });
        this.change(token.id, { revokedAt: token.revokedAt ?? at, replacedByTokenId: next.id });
        await this.save(next);
        return true;
    }

    async closeSession({ id }: RefreshToken, at: Date): Promise<void> {
        const replacement = this.saved.get(id)?.replacedByTokenId;
        for (const closed of [id, replacement]) {
            if (closed) this.change(closed, { revokedAt: at, replacedByTokenId: null });
        }
    }

    async revokeAllForUser(userId: string, at: Date): Promise<void> {
        for (const token of this.saved.values()) {
            if (token.userId === userId && !token.revokedAt) this.change(token.id, { revokedAt: at });
        }
    }

    async deleteExpired(now: Date): Promise<number> {
        const expired = [...this.saved.values()].filter(({ expiresAt }) => expiresAt < now);
        expired.forEach(({ id }) => this.saved.delete(id));
        return expired.length;
    }

    private change(id: string, changes: Partial<RefreshToken>): void {
        const token = this.saved.get(id);
        if (token) this.saved.set(id, { ...token, ...changes });
    }
}

export function createAuth() {
    let now = USER.createdAt.getTime();
    let issued = 0;
    const clock = { now: () => new Date(now) };
    const refreshTokens = new MemoryRefreshTokens();
    const users: UserRepository = {
        findByEmail: async () => USER,
        findById: async (id) => (id === USER.id ? USER : null),
        save: async () => undefined,
    };
    const tokens: TokenService = {
        signAccessToken: ({ sub }) => `access-${sub}`,
        verifyAccessToken: () => {
            throw new Error('Not used');
        },
        issueRefreshToken: () => {
            const tokenId = `token-${++issued}`;
            return {
                tokenId,
                token: `${tokenId}.secret-${issued}`,
                tokenHash: `hash of secret-${issued}`,
                expiresAt: new Date(now + TOKEN_TTL_MS),
            };
        },
        parseRefreshToken: (token) => {
            const [tokenId, secret] = token.split('.');
            return { tokenId, secret };
        },
        hashRefreshTokenSecret: (secret) => `hash of ${secret}`,
    };
    const issuer = new SessionIssuer(refreshTokens, tokens, clock);
    const finder = new RefreshTokenFinder(refreshTokens, tokens);
    const policy = { pauseMs: PAUSE_MS, repeatMs: REPEAT_MS };
    const refreshUseCase = new RefreshUseCase(users, refreshTokens, clock, policy, finder, issuer);
    const logoutUseCase = new LogoutUseCase(refreshTokens, clock, finder);

    return {
        clock,
        refreshTokens,
        signIn: async () => (await issuer.issue(USER)).refreshToken,
        signOut: (token: string) => logoutUseCase.execute(token),
        refresh: async (token: string) => {
            const result = await refreshUseCase.execute(token);
            return result.ok ? result.value.refreshToken : result.error.code;
        },
        wait: (ms: number) => {
            now += ms;
        },
    };
}
