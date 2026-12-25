import { RefreshResponseSchema } from '@app/contracts';

import { ApiError, request } from './http';
import { clearTokens, getTokens, rememberSession, updateTokens } from './token-storage';

const INVALID_REFRESH_TOKEN = 'INVALID_REFRESH_TOKEN';

let handleRejection: () => void = () => undefined;

export function onSessionRejected(handler: () => void): void {
    handleRejection = handler;
}

export async function refreshTokens(): Promise<string> {
    const isSameSession = rememberSession();
    const tokens = await getTokens();
    if (!tokens) {
        handleRejection();
        throw new ApiError(401, 'No refresh token available', 'UNAUTHORIZED');
    }

    try {
        const response = await request('/auth/refresh', RefreshResponseSchema, {
            method: 'POST',
            body: JSON.stringify({ refreshToken: tokens.refreshToken }),
        });
        if (!isSameSession()) throw new ApiError(401, 'The session has changed', 'UNAUTHORIZED');

        await updateTokens(response);
        return response.accessToken;
    } catch (error) {
        if (error instanceof ApiError && error.code === INVALID_REFRESH_TOKEN && isSameSession()) {
            await clearTokens();
            handleRejection();
        }
        throw error;
    }
}
