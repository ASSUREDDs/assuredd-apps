import { Text } from 'react-native';
import { expect, it } from 'vitest';

import { useSessionStore } from '@/entities/session/session.store';
import { signIn } from '@/entities/session/testing/session';
import '@/shared/i18n';
import en from '@/shared/i18n/locales/en.json';
import { render } from '@/shared/testing/render';

import { LoginForm } from './LoginForm';

async function readTexts() {
    const { root } = await render(<LoginForm />);
    return root.findAllByType(Text).map((text) => text.props.children);
}

it('tells that the session has expired', async () => {
    await signIn();
    useSessionStore.getState().expire();

    expect(await readTexts()).toContain(en.auth.errors.sessionExpired);
});

it('says nothing after the courier signed out', async () => {
    await signIn();
    useSessionStore.getState().clear();
    useSessionStore.getState().expire();

    expect(await readTexts()).not.toContain(en.auth.errors.sessionExpired);
});
