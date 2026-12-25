import { afterEach, vi } from 'vitest';

vi.stubGlobal('window', globalThis);
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const { fetch } = globalThis;

afterEach(() => {
    globalThis.fetch = fetch;
    vi.useRealTimers();
});
