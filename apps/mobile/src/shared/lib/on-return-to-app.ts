import { AppState } from 'react-native';

export function onReturnToApp(run: () => void): () => void {
    const subscription = AppState.addEventListener('change', (next) => {
        if (next === 'active') run();
    });
    return () => subscription.remove();
}
