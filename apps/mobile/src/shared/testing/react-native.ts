import { createElement, type ReactNode } from 'react';

type ReactNative = typeof import('react-native');
type AppStateListener = (state: 'active' | 'background') => void;

interface HostProps {
    children?: ReactNode;
}

const listeners = new Set<AppStateListener>();

function host(name: keyof ReactNative) {
    return (props: HostProps) => createElement(name, props, props.children);
}

export const View = host('View');
export const Text = host('Text');
export const TextInput = host('TextInput');
export const Pressable = host('Pressable');
export const ActivityIndicator = host('ActivityIndicator');

export const StyleSheet = {
    create: <T>(styles: T): T => styles,
    hairlineWidth: 1,
} satisfies Partial<Record<keyof ReactNative['StyleSheet'], unknown>>;

export const AppState = {
    addEventListener(_event: 'change', listener: AppStateListener) {
        listeners.add(listener);
        return { remove: () => void listeners.delete(listener) };
    },
} satisfies Partial<Record<keyof ReactNative['AppState'], unknown>>;

export function returnToApp(): void {
    listeners.forEach((listener) => listener('active'));
}

export function leaveApp(): void {
    listeners.forEach((listener) => listener('background'));
}
