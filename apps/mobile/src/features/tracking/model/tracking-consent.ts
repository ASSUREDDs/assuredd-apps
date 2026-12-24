import { fileStorage } from '@/shared/lib/file-storage';

const NAME = 'tracking-consent';

export async function hasTrackingConsent(): Promise<boolean> {
    return (await fileStorage.getItem(NAME)) !== null;
}

export async function giveTrackingConsent(): Promise<void> {
    await fileStorage.setItem(NAME, JSON.stringify({ agreedAt: new Date().toISOString() }));
}
