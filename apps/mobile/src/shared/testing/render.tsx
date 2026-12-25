import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { onTestFinished, vi } from 'vitest';

const STEP_MS = 25;

export async function advance(ms: number): Promise<void> {
    for (let passed = 0; passed < ms; passed += STEP_MS) {
        await act(async () => {
            await vi.advanceTimersByTimeAsync(Math.min(STEP_MS, ms - passed));
        });
    }
}

export async function render(element: ReactElement) {
    const queryClient = new QueryClient();
    const wrap = (child: ReactElement) => <QueryClientProvider client={queryClient}>{child}</QueryClientProvider>;

    let renderer!: ReactTestRenderer;
    await act(async () => {
        renderer = create(wrap(element));
    });
    onTestFinished(async () => {
        await act(async () => renderer.unmount());
        queryClient.clear();
    });

    return {
        root: renderer.root,
        update: (next: ReactElement) => act(async () => renderer.update(wrap(next))),
    };
}

export async function renderHook<T>(useHook: () => T): Promise<{ current: T }> {
    const result = {} as { current: T };
    function Host() {
        result.current = useHook();
        return null;
    }
    await render(<Host />);
    return result;
}
