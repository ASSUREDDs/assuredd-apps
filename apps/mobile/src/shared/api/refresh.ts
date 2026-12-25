import { RefreshResponseSchema } from '@app/contracts';

import { ApiError, request } from './http';
import { clearTokens, getTokens, setTokens } from './token-storage';

function isRejectedByServer(error: unknown): boolean {
    return error instanceof ApiError && (error.status === 400 || error.status === 401 || error.status === 403);
}

export async function refreshTokens(): Promise<string> {
    const tokens = await getTokens();
    if (!tokens) {
        throw new ApiError(401, 'No refresh token available', 'UNAUTHORIZED');
    }

    try {
        const response = await request('/auth/refresh', RefreshResponseSchema, {
            method: 'POST',
            body: JSON.stringify({ refreshToken: tokens.refreshToken }),
        });

        await setTokens(response);
        return response.accessToken;
    } catch (error) {
        if (isRejectedByServer(error)) await clearTokens();
        throw error;
    }
}
