import { type User, UserSchema } from '@app/contracts';

import { authorizedRequest } from '@/shared/api/authorized-request';
import { getTokens } from '@/shared/api/token-storage';

import { useSessionStore } from './session.store';
import { loadCachedUser } from './user-cache';

function hasTokens(): Promise<boolean> {
    return getTokens().then(
        (tokens) => tokens !== null,
        () => true,
    );
}

async function loadUser(): Promise<User | null> {
    try {
        return await authorizedRequest('/auth/me', UserSchema);
    } catch {
        return (await hasTokens()) ? loadCachedUser() : null;
    }
}

export async function bootstrapSession(): Promise<void> {
    useSessionStore.setState({ status: 'loading' });

    const user = (await hasTokens()) ? await loadUser() : null;
    if (user) {
        useSessionStore.getState().setSession(user);
        return;
    }

    useSessionStore.setState({ status: 'unauthenticated', user: null });
}
