export function createSingleFlight(pass: () => Promise<boolean>): () => Promise<void> {
    let running: Promise<void> | null = null;
    let isRequestedAgain = false;

    const run = async (): Promise<void> => {
        try {
            let isComplete: boolean;
            do {
                isRequestedAgain = false;
                isComplete = await pass();
            } while (isComplete && isRequestedAgain);
        } finally {
            running = null;
        }
    };

    return () => {
        if (running) {
            isRequestedAgain = true;
            return running;
        }
        running = run();
        return running;
    };
}
