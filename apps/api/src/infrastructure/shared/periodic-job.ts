import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

export abstract class PeriodicJob implements OnModuleInit, OnModuleDestroy {
    protected readonly logger = new Logger(this.constructor.name);
    private timer: NodeJS.Timeout | undefined;

    protected constructor(private readonly intervalMs: number) {}

    protected abstract run(): Promise<void>;

    onModuleInit(): void {
        this.timer = setInterval(() => void this.runSafely(), this.intervalMs);
        this.timer.unref();
        void this.runSafely();
    }

    onModuleDestroy(): void {
        clearInterval(this.timer);
    }

    private async runSafely(): Promise<void> {
        try {
            await this.run();
        } catch (error) {
            this.logger.error(error instanceof Error ? error.stack : error);
        }
    }
}
