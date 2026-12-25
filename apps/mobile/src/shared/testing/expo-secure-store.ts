type SecureStore = typeof import('expo-secure-store');
type PhoneState = 'unlocked' | 'locked' | 'restarted';

interface Item {
    value: string;
    isReadableWhenLocked: boolean;
}

const items = new Map<string, Item>();
let phone: PhoneState = 'unlocked';

export const AFTER_FIRST_UNLOCK = 0;

export function setPhone(state: PhoneState): void {
    phone = state;
}

function check(isReadableWhenLocked: boolean): void {
    if (phone === 'restarted' || (phone === 'locked' && !isReadableWhenLocked)) throw new Error('User interaction is not allowed.');
}

export const getItemAsync: SecureStore['getItemAsync'] = async (key) => {
    const item = items.get(key);
    if (!item) return null;
    check(item.isReadableWhenLocked);
    return item.value;
};

export const setItemAsync: SecureStore['setItemAsync'] = async (key, value, options) => {
    const isReadableWhenLocked = items.get(key)?.isReadableWhenLocked ?? options?.keychainAccessible === AFTER_FIRST_UNLOCK;
    check(isReadableWhenLocked);
    items.set(key, { value, isReadableWhenLocked });
};

export const deleteItemAsync: SecureStore['deleteItemAsync'] = async (key) => void items.delete(key);
