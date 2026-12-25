import type { User } from '@app/contracts';

import { startSession } from '@/shared/api/token-storage';
import { answerWith } from '@/shared/testing/network';

import { useSessionStore } from '../session.store';

export const TOKENS = { accessToken: 'access', refreshToken: 'refresh' };

export const USER: User = {
    id: '3f0f6a53-9a2e-4c0b-8f43-0d0d4a1f2b11',
    email: 'courier@example.com',
    firstName: 'Test',
    lastName: 'Courier',
    phone: { countryCode: '+380', number: '501234567' },
    gender: 'other',
    address: { city: 'Lviv', street: 'Test', houseNumber: '1', latitude: 49.84, longitude: 24.03 },
};

export const OTHER_USER: User = { ...USER, id: '9b1d3c55-1c0e-4f7e-a3a4-6f1f0e2d3c22', email: 'other@example.com' };

export const rejectSession = answerWith(401, { code: 'INVALID_REFRESH_TOKEN', message: 'Invalid refresh token' });

export async function signIn(user: User = USER): Promise<void> {
    await startSession(TOKENS);
    useSessionStore.getState().setSession(user);
}
