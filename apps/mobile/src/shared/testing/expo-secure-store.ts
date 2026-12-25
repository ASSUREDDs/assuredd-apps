type SecureStore = typeof import('expo-secure-store');

const values = new Map<string, string>();

export const getItemAsync: SecureStore['getItemAsync'] = async (key) => values.get(key) ?? null;

export const setItemAsync: SecureStore['setItemAsync'] = async (key, value) => void values.set(key, value);

export const deleteItemAsync: SecureStore['deleteItemAsync'] = async (key) => void values.delete(key);
