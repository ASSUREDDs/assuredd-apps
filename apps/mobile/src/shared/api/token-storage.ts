import * as SecureStore from 'expo-secure-store';

import { TokenStorageError } from './errors';

export interface TokenPair {
    accessToken: string;
    refreshToken: string;
}

const ACCESS_TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK };

let sessionNumber = 0;

function runInStorage<T>(actions: Promise<T>[]): Promise<T[]> {
    return Promise.all(actions).catch((cause: unknown) => {
        throw new TokenStorageError(cause);
    });
}

export function rememberSession(): () => boolean {
    const remembered = sessionNumber;
    return () => remembered === sessionNumber;
}

export async function getTokens(): Promise<TokenPair | null> {
    const [accessToken, refreshToken] = await runInStorage([
        SecureStore.getItemAsync(ACCESS_TOKEN_KEY, OPTIONS),
        SecureStore.getItemAsync(REFRESH_TOKEN_KEY, OPTIONS),
    ]);

    if (!accessToken || !refreshToken) return null;

    return { accessToken, refreshToken };
}

export async function updateTokens(tokens: TokenPair): Promise<void> {
    await runInStorage([
        SecureStore.setItemAsync(ACCESS_TOKEN_KEY, tokens.accessToken, OPTIONS),
        SecureStore.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken, OPTIONS),
    ]);
}

export async function startSession(tokens: TokenPair): Promise<void> {
    sessionNumber++;
    await updateTokens(tokens);
}

export async function clearTokens(): Promise<void> {
    sessionNumber++;
    await runInStorage([
        SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY, OPTIONS),
        SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY, OPTIONS),
    ]);
}
