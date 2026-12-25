import type { ComponentProps } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput } from 'react-native';
import { act } from 'react-test-renderer';
import { vi } from 'vitest';

import en from '@/shared/i18n/locales/en.json';
import '@/shared/i18n';
import { advance, render } from '@/shared/testing/render';

import { AddressSearchBar } from '../ui/AddressSearchBar';

type SearchBarProps = ComponentProps<typeof AddressSearchBar>;

const SEARCH_DELAY_MS = 500;

export const FAILED = [en.route.searchFailed, en.route.searchRetry];
export const OFFLINE = [en.route.searchOffline, en.route.searchRetry];
export const NOTHING_FOUND = [en.route.searchNothingFound];
export const CLEAR = '✕';

export async function openSearchBar() {
    const props: SearchBarProps = { near: [24.0315, 49.8419], destinationLabel: null, onSelect: vi.fn(), onClear: vi.fn() };
    const { root, update } = await render(<AddressSearchBar {...props} />);
    const input = () => root.findByType(TextInput);

    return {
        props,
        texts: () => root.findAllByType(Text).map((text) => text.props.children).filter((text) => text !== CLEAR),
        isLoading: () => root.findAllByType(ActivityIndicator).length > 0,
        change: (changes: Partial<SearchBarProps>) => update(<AddressSearchBar {...Object.assign(props, changes)} />),
        focus: async () => {
            await act(async () => input().props.onFocus?.({} as never));
            await advance(SEARCH_DELAY_MS);
        },
        wait: advance,
        type: async (text: string, waitMs = SEARCH_DELAY_MS) => {
            await act(async () => input().props.onChangeText?.(text));
            await advance(waitMs);
        },
        press: async (label: string) => {
            const button = root.findAllByType(Pressable).find((item) => item.findAllByType(Text).some((text) => text.props.children === label));
            if (!button) throw new Error(`No button "${label}"`);
            await act(async () => button.props.onPress?.({} as never));
            await advance(50);
        },
    };
}
