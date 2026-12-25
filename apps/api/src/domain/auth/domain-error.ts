import { DomainError } from '@domain/shared/domain-error';

export type AuthErrorCode = (typeof AuthErrorCode)[keyof typeof AuthErrorCode];

export const AuthErrorCode = {
    InvalidCredentials: 'INVALID_CREDENTIALS',
    EmailAlreadyInUse: 'EMAIL_ALREADY_IN_USE',
    InvalidRefreshToken: 'INVALID_REFRESH_TOKEN',
    RefreshInProgress: 'REFRESH_IN_PROGRESS',
    UserNotFound: 'USER_NOT_FOUND',
} as const;

export class InvalidCredentialsError extends DomainError {
    constructor() {
        super(AuthErrorCode.InvalidCredentials, 'Invalid email or password');
    }
}

export class EmailAlreadyInUseError extends DomainError {
    constructor() {
        super(AuthErrorCode.EmailAlreadyInUse, 'Email is already in use');
    }
}

export class InvalidRefreshTokenError extends DomainError {
    constructor() {
        super(AuthErrorCode.InvalidRefreshToken, 'Invalid refresh token');
    }
}

export class RefreshInProgressError extends DomainError {
    constructor() {
        super(AuthErrorCode.RefreshInProgress, 'This token was refreshed a moment ago, retry later');
    }
}

export class UserNotFoundError extends DomainError {
    constructor() {
        super(AuthErrorCode.UserNotFound, 'User not found');
    }
}
