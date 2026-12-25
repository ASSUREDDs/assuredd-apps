import type { RefreshToken } from '@domain/auth/refresh-token.entity';
import type { PublicUser } from '@domain/auth/user.entity';

export interface AuthSession {
    accessToken: string;
    refreshToken: string;
    user: PublicUser;
}

export interface PreparedSession {
    session: AuthSession;
    tokenRecord: RefreshToken;
}
