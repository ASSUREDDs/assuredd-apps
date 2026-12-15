export interface TokenProvider {
    getAccessToken(): Promise<string | null>;
    refreshAccessToken?(): Promise<string | null>;
}
