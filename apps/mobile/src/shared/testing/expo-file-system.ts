type FileSystem = typeof import('expo-file-system');
type RealFile = InstanceType<FileSystem['File']>;
type UsedMethods = 'exists' | 'create' | 'write' | 'text' | 'delete';

const files = new Map<string, string>();

export const Paths = { document: 'document' } satisfies Partial<Record<keyof FileSystem['Paths'], string>>;

export class File implements Pick<RealFile, UsedMethods>, Record<'move' & keyof RealFile, unknown> {
    private readonly path: string;

    constructor(directory: string, name: string) {
        this.path = `${directory}/${name}`;
    }

    get exists(): boolean {
        return files.has(this.path);
    }

    create(): void {
        files.set(this.path, '');
    }

    write(content: string): void {
        files.set(this.path, content);
    }

    async text(): Promise<string> {
        return files.get(this.path) ?? '';
    }

    async move(target: File): Promise<void> {
        files.set(target.path, files.get(this.path) ?? '');
        files.delete(this.path);
    }

    delete(): void {
        files.delete(this.path);
    }
}
