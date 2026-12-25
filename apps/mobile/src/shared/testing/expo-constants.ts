type ExpoConstants = typeof import('expo-constants');

export const ExecutionEnvironment = {
    StoreClient: 'storeClient',
} satisfies Partial<Record<keyof ExpoConstants['ExecutionEnvironment'], string>>;

export default {
    expoConfig: { extra: { apiUrl: 'http://api.test', variant: 'test' } },
    executionEnvironment: 'standalone',
} satisfies Partial<Record<keyof ExpoConstants['default'], unknown>>;
