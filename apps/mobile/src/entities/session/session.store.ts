import type { User } from '@app/contracts';
import { create } from 'zustand';

import { onSessionRejected } from '@/shared/api/refresh';

import { clearCachedUser, loadCachedUser, saveCachedUser } from './user-cache';

export type SessionStatus = 'idle' | 'loading' | 'authenticated' | 'unauthenticated';

interface SessionState {
    user: User | null;
    status: SessionStatus;
    isExpired: boolean;
    setSession: (user: User) => void;
    clear: () => void;
    expire: () => void;
}

export const useSessionStore = create<SessionState>((set, get) => {
    const end = (isExpired: boolean) => {
        void clearCachedUser();
        set({ user: null, status: 'unauthenticated', isExpired });
    };

    return {
        user: null,
        status: 'idle',
        isExpired: false,
        setSession: (user) => {
            void saveCachedUser(user);
            set({ user, status: 'authenticated', isExpired: false });
        },
        clear: () => end(false),
        expire: () => {
            if (get().status !== 'unauthenticated') end(true);
        },
    };
});

export const useSessionUserId = () => useSessionStore((state) => state.user?.id ?? null);

onSessionRejected(() => useSessionStore.getState().expire());

export async function getSessionUserId(): Promise<string | null> {
    const { status, user } = useSessionStore.getState();
    if (status === 'unauthenticated') return null;
    return (user ?? (await loadCachedUser()))?.id ?? null;
}
