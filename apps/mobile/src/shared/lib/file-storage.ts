import { File, Paths } from 'expo-file-system';
import type { StateStorage } from 'zustand/middleware';

const fileFor = (name: string) => new File(Paths.document, `${name}.json`);

export const fileStorage: StateStorage = {
    async getItem(name) {
        try {
            const file = fileFor(name);
            return file.exists ? await file.text() : null;
        } catch {
            return null;
        }
    },

    async setItem(name, value) {
        try {
            const temporary = new File(Paths.document, `${name}.tmp`);
            temporary.create({ overwrite: true });
            temporary.write(value);
            await temporary.move(fileFor(name), { overwrite: true });
        } catch {
            return;
        }
    },

    async removeItem(name) {
        try {
            const file = fileFor(name);
            if (file.exists) file.delete();
        } catch {
            return;
        }
    },
};
