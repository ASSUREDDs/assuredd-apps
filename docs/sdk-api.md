# SDK public API

Stage 1 of the [SDK plan](sdk-plan.md). This is the contract that stages 2 and 4 implement: what a client's courier app calls and what it gets back. Anything not listed here is internal and may change without notice.

Types such as `Obstacle`, `RoutePlan`, `Visit` or `LngLat` come from `@app/contracts`, which the SDK re-exports. `LngLat` is `[longitude, latitude]`.

## Principles

1. **Offline first.** Every write that can wait is stored on the device and sent later, exactly once (idempotency keys). The host app never has to retry.
2. **No platform in the core.** `sdk-core` is plain TypeScript. It touches storage, location and the clock only through adapters, so it runs in tests and, later, in other runtimes.
3. **No opinion on the host's stack.** The SDK does not require TanStack Query, zustand, i18next or a router. React bindings use `useSyncExternalStore`.
4. **The host owns authentication.** The SDK asks for an access token and never stores credentials or API keys.
5. **Same behaviour as our app.** The code is extracted from `apps/mobile`, and our app runs on the SDK (stage 5).

## Packages

```
@app/contracts            zod schemas and types (exists)
  ↑
sdk-core                  client, modules, offline queue, tracking logic
  ↑
sdk-react-native          adapters, background task, config plugin, hooks, components
  ↑
host app                  apps/mobile or a client's courier app
```

Working names. Inside the monorepo the packages are `@app/sdk-core` (`packages/sdk-core`) and `@app/sdk-react-native`. The published names and npm scope are decided in stage 6, proposed `@assuredd/sdk-core` and `@assuredd/sdk-react-native`.

## `sdk-core`

### Creating a client

```ts
import { createAssureddClient } from '@assuredd/sdk-core';

const client = createAssureddClient({
    baseUrl: 'https://api.assuredd.com', // the SDK adds /v1 itself
    auth: tokenProvider,
    platform: adapters,
});
```

```ts
interface AssureddClientOptions {
    /** Origin of the API, without the version path. */
    baseUrl: string;
    auth: TokenProvider;
    platform: PlatformAdapters;
    /**
     * Stable id of the signed-in courier in the host's system, e.g. a user id. Only used on the phone,
     * to keep each courier's pending data apart. Default `"default"`.
     */
    courierId?: string;
    /** Default 15 000. Queued writes use a shorter timeout and are retried later. */
    requestTimeoutMs?: number;
    logger?: Logger;
}

interface AssureddClient {
    readonly obstacles: ObstaclesModule;
    readonly entrances: EntrancesModule;
    readonly routes: RoutesModule;
    readonly addresses: AddressesModule;
    readonly deliveries: DeliveriesModule;
    readonly sync: SyncModule;
    /** Stops timers and listeners. Pending data stays in storage and is sent by the next client. */
    destroy(): void;
}
```

One client per signed-in courier. On sign-out the host calls `client.sync.clear()`, then `destroy()`, and only then creates the client of the next courier: both calls stop the location updates of the phone, whoever started them. With `courierId` set, data left by one courier is never sent with another courier's token, even if the host forgets `clear()`.

`createAssureddClient` throws a `TypeError` for invalid options: a `baseUrl` that breaks the rules below, a token provider without `getAccessToken`, a storage adapter without `get`, `set` or `remove`, a timeout that is not a positive number, or an empty `courierId`. Without `logger` the SDK writes warnings and errors to `console` with an `[assuredd]` prefix.

Rules for `baseUrl`:

- It is a valid http(s) URL: a host, optionally with a port and a path. It has no user name, password, query, fragment, `.` or `..` in the path, and does not end with `/v1`. International domain names are written in punycode.
- It uses `https://`. Over plain `http://` anyone on the way could read the access token and the position of the courier.
- `http://` is allowed only for local development: `localhost`, `127.0.0.1`, `[::1]`, private IPv4 addresses (`10.0.0.0/8` with the Android emulator's `10.0.2.2`, `172.16.0.0/12`, `192.168.0.0/16`) and `*.local` names. The whole host must match, so `http://localhost.example.com` is rejected. Other local addresses, such as `127.0.0.2`, `169.254.0.0/16`, local IPv6 and Docker names like `http://api:3000`, need `https://`.
- The SDK cannot tell a development build from a release. The host app must set an `https://` address in release builds: on someone else's Wi-Fi a private address or a `*.local` name can belong to anyone.

The text of the error does not repeat the address, because it could contain a password.

The SDK asks `fetch` not to follow redirects (`redirect: 'error'`): a redirect to `http://` would send the position unencrypted. A redirect answer is a `NETWORK_ERROR`. The `fetch` of React Native may ignore this option, so the API must not redirect to `http://`.

### Authorization

```ts
interface TokenProvider {
    /** A valid access token, or null when nobody is signed in. Called before each request. */
    getAccessToken(): Promise<string | null>;
    /**
     * Called once when the API answers 401. Return a fresh token to retry the request,
     * or null to give up: the request then fails with `UNAUTHORIZED`. Writes that can be queued wait instead.
     */
    refreshAccessToken?(): Promise<string | null>;
}
```

- **Our app** implements it with the existing login and refresh-token flow (`/v1/auth/*`). The `auth` endpoints are not part of the SDK.
- **A client's app** gets short-lived courier tokens from its own backend, which exchanges our API key for them (stage 3, decision 1 in the plan). The API key never reaches the phone.

### Platform adapters

```ts
interface PlatformAdapters {
    /** Durable storage for queues, known obstacles and tracking state. Values are JSON strings. */
    storage: KeyValueStorage;
    /** Needed only for `deliveries`. */
    location?: LocationUpdates;
    /** Optional. Lets the SDK flush queues as soon as the network returns instead of on the next timer. */
    network?: NetworkMonitor;
    /** Optional, for tests. Defaults to the system clock. */
    clock?: () => Date;
    /** Optional. Defaults to `crypto.randomUUID` when the runtime has it, otherwise a random v4 UUID (Hermes has no `crypto.randomUUID`). */
    randomUUID?: () => string;
}

interface KeyValueStorage {
    get(key: string): Promise<string | null>;
    /** Must be atomic: a crash during `set` leaves the old value or the new one, never a mix. */
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
}

type LocationMode = 'approach' | 'near';

type LocationPermission = 'always' | 'while_using' | 'denied';

interface LocationUpdates {
    /** `approach`: coarse and battery-friendly. `near`: precise, inside the address zone. */
    start(mode: LocationMode): Promise<void>; // while running: switches to the given mode
    stop(): Promise<void>; // does nothing when the updates are not running
    permission(): Promise<LocationPermission>;
}

interface NetworkMonitor {
    /** Call the listener when the network goes away or returns. Repeated reports of the same state are ignored. */
    subscribe(listener: (online: boolean) => void): () => void;
}

interface Logger {
    warn(message: string, details?: unknown): void;
    error(message: string, details?: unknown): void;
}
```

`sdk-react-native` provides all of them. A host app on another stack implements these interfaces itself.

The SDK keeps its data under keys `assuredd:<courierId>:<name>` (the courier id URL-encoded) plus one index key `assuredd:<courierId>`, so it never touches the host's own keys. Each value is JSON `{ "v": <format version>, "data": … }`; the SDK migrates older versions and treats unreadable or unknown data as empty, with a warning to the logger. Writes to one key run one after another inside the SDK, so a background task and the UI in the same JS runtime cannot overwrite each other's changes. `deliveries.current` also follows changes made by another client on the same `storage` object and courier.

### State

Modules expose live state as stores, so any UI layer can subscribe:

```ts
interface ReadableStore<T> {
    get(): T;
    subscribe(listener: () => void): () => void;
}
```

### Obstacles

```ts
type SearchArea =
    | { type: 'bbox'; west: number; south: number; east: number; north: number } // at most 0.5° per side
    | { type: 'radius'; center: LngLat; radiusM: number };                       // at most 5 000 m

/** Result of a write that can wait for the network. */
type WriteResult<T> =
    | { status: 'sent'; value: T }
    | { status: 'queued'; localId: string }; // stored on the device, sent exactly once later

interface ObstaclesModule {
    /**
     * Active obstacles in the area, newest first, with the courier's queued votes and removals already applied.
     * Obstacles the courier added that are still queued are not here, they are in `pending`.
     */
    search(area: SearchArea, options?: { kinds?: ObstacleKind[] }): Promise<Obstacle[]>;
    create(input: CreateObstacleRequest): Promise<WriteResult<Obstacle>>;
    vote(id: string, vote: ObstacleVote): Promise<WriteResult<Obstacle>>;
    remove(id: string): Promise<WriteResult<void>>;
    /** Obstacles the courier added that have not reached the server yet, for drawing them on the map. */
    readonly pending: ReadableStore<PendingObstacle[]>;
}

interface PendingObstacle {
    id: string; // the `localId` of the queued write
    kind: ObstacleKind;
    comment: string | null;
    center: LngLat;
    radiusM: number | null; // null for polygons
    geometry: Polygon;
    createdAt: string;
}
```

- The SDK remembers up to 400 obstacles from earlier answers. When the server cannot be reached, `search` returns the remembered ones in the area. It rejects only when it remembers none there, or when the server refuses the request.
- The server returns at most 200 obstacles per search. If the SDK remembers older ones in the same area, it adds them to the answer.
- `remove` and `vote` also accept the `id` of a pending obstacle. The SDK sends the obstacle first and then the removal, because the server may already have it even though the answer was lost. The obstacle leaves `pending` at once. An unknown local id rejects with `OBSTACLE_NOT_FOUND` and `status: null`.

How writes that can wait behave (`create`, `vote` and `remove` of obstacles, `create` of entrances):

- The write is saved on the device first, then sent, so closing the app in the middle does not lose it. If it cannot be saved, the call rejects and nothing is sent.
- Writes go out one at a time, in the order they were made. A new write waits behind the ones already queued.
- The call answers `queued` when the write cannot be delivered now: no network, a transient error, nobody signed in, or no answer within 8 s.
- Each write gets one idempotency key, stored with it, and every retry sends the same key and the same body. A write that reached the server but lost its answer is not applied twice.
- A transient error or `UNAUTHORIZED` stops the queue until the next flush. Any other error is final: the write is dropped and the queue goes on. The error rejects the call if it is still waiting, otherwise it goes to `sync.status` as `lastError`.
- `OBSTACLE_NOT_FOUND` for a queued vote or removal is not reported: the obstacle is already gone.

### Entrances

```ts
interface EntrancesModule {
    /** Up to 20 entrances of houses around the point, the nearest first. Default radius 30 m, at most 200 m. */
    near(point: LngLat, radiusM?: number): Promise<Entrance[]>;
    create(input: CreateEntranceRequest): Promise<WriteResult<Entrance>>;
    /** Only the author or an admin may remove an entrance. */
    remove(id: string): Promise<void>;
}
```

`create` works offline like the obstacle writes above. `near` and `remove` need a connection and reject without it. A queued entrance does not appear in `near` until it is sent, and `remove` does not accept its `localId`.

### Routes

```ts
interface RoutesModule {
    build(request: { from: LngLat; to: LngLat; useEntrance?: boolean }): Promise<RoutePlan>;
    /**
     * Builds a route and keeps it fresh: asks the server every 25 s, when the network returns and right
     * after a write of the courier reaches the server. A lost connection keeps the last route.
     */
    watch(options: {
        to: LngLat;
        /** Read on every check, so the route follows the courier. While it returns null, the watcher waits. */
        from: () => LngLat | null;
        useEntrance?: boolean; // default true
    }): RouteWatcher;
}

interface RouteWatcher {
    readonly state: ReadableStore<RouteState>;
    /** Call it when the app returns to the foreground. `sdk-react-native` does it for you. */
    checkNow(): Promise<void>;
    /** Hides the "route changed" notice. */
    dismissNotice(): void;
    stop(): void;
}

interface RouteState {
    status: 'loading' | 'ready' | 'error';
    plan: RoutePlan | null;
    error: AssureddError | null;
    /** Why the route changed since the last `dismissNotice()`, e.g. a new closed arch. */
    notice: RouteChangeReason[] | null;
    /** True while a slow check is running, for an "updating" indicator. */
    isUpdating: boolean;
}
```

- `loading`: the first route is being built, or the position is not known yet.
- `error` without a `plan`: the first route could not be built. The watcher tries again every 5 s after a lost connection or a busy server, and every 25 s after any other error, e.g. `ROUTE_NOT_FOUND` or `UNAUTHORIZED`.
- `error` with a `plan`: the route was valid before, but the server now refuses it, e.g. with `ROUTE_BLOCKED`. `plan` is the last valid route. The checks go on, and the state returns to `ready` once a route exists again.
- `error` with the code `UNAUTHORIZED` and a `plan`: the courier is signed out, so the route is no longer kept fresh. The state returns to `ready` after the next check with a valid token.
- A lost connection, a busy server or a token provider that fails during a check changes nothing: the last state stays.
- Changes add up in `notice` until `dismissNotice()`. An obstacle that appeared and went away in between is not reported.
- `stop()` ends the checks. `client.destroy()` stops all watchers.

### Addresses

```ts
interface AddressesModule {
    /** `near` biases the results toward that point. Cancel an outdated search with `signal`. */
    search(query: string, options?: { near?: LngLat; signal?: AbortSignal }): Promise<AddressSuggestion[]>;
}
```

The query is trimmed. With fewer than 2 characters the result is an empty list and no request is sent. The SDK does not debounce typing here; `useAddressSearch` in `sdk-react-native` does.

### Deliveries (tracking)

Measures the time from entering the address zone (300 m) to the door. Points are recorded only during a delivery and only inside the zone.

```ts
interface DeliveriesModule {
    /** Asks nothing itself: the host shows consent and requests the permission first. */
    start(input: { destination: LngLat; label?: string }): Promise<StartDeliveryResult>;
    /** The courier is at the door. Finishes the delivery and stops location updates. */
    markDoorReached(): Promise<void>;
    cancel(): Promise<void>;
    /** Removes a finished delivery from `current`. */
    dismiss(): Promise<void>;
    readonly current: ReadableStore<Delivery | null>;
    /**
     * Entry point for location samples. The platform's background task calls it,
     * possibly while the app is not running, so it must work without any UI.
     */
    processLocations(samples: LocationSample[]): Promise<void>;
    /** Restarts location updates after an app restart if a delivery is active. */
    resume(): Promise<void>;
}

type StartDeliveryResult =
    | { status: 'started'; delivery: Delivery }
    | { status: 'already_active'; delivery: Delivery }
    | { status: 'permission_denied' }
    | { status: 'unsupported' }; // the platform has no background location

interface Delivery {
    id: string;
    status: 'active' | 'completed' | 'cancelled';
    destination: LngLat;
    label: string | null;
    startedAt: string;
    arrivedAt: string | null;  // entered the zone
    doorAt: string | null;
    finishedAt: string | null;
    /** Seconds from entering the zone to the door, once both are known. */
    lastMetersSeconds: number | null;
    /** Events and points not on the server yet. */
    unsent: { events: number; points: number };
}

interface LocationSample {
    longitude: number;
    latitude: number;
    accuracyM: number | null;
    recordedAt: string; // ISO 8601
}
```

Behaviour carried over from the MVP: samples worse than 65 m accuracy or outside the zone are dropped, points go to the server in batches of up to 200, a delivery left open for 12 hours is cancelled automatically.

- **Samples.** A sample without a known accuracy is kept. Samples from before the start, more than 5 minutes in the future, or not newer than the last recorded point are dropped. When the phone clock and the time of the samples differ by the same amount (over 1 minute) in two batches in a row, the SDK takes the difference into account and measures `arrivedAt` by the phone clock.
- **`start`** saves the delivery and works offline. It throws a `TypeError` for an invalid destination, cuts the label to 160 characters, and rejects when the `location` adapter cannot start: the delivery is then cancelled, also on the server. The `while_using` permission is enough to start.
- **`processLocations`** resolves once the points are saved, the location mode is switched and one attempt to send is over, at most 10 s after saving. It rejects only when the samples cannot be saved. Without an active delivery it stops the updates.
- **`resume`** also cancels a delivery older than 12 hours. It rejects when the updates cannot be restarted.
- **A `location` adapter** that does not answer within 10 s counts as failed. After `start('approach')` it must report one fresh sample even when the courier does not move: samples from before the start are dropped, so otherwise a courier who already stands at the house gets no arrival.
- **`markDoorReached` and `cancel`** finish the delivery even when the updates cannot be stopped; the failure goes to the logger. They do nothing without an active delivery. A delivery older than 12 hours is cancelled even by `markDoorReached`.
- **Visits on the server.** `Visit.finishedAt` is `null` for an active visit and for a finished one whose end is unknown: the phone sent nothing for a day, the delivery was cancelled for being older than 12 hours, or the phone clock is wrong. The server does not store times more than 5 minutes in the future, or more than 5 minutes before the start or the arrival (up to 5 minutes before counts as the start or the arrival); the delivery still gets its final status. `Delivery` on the phone keeps the times of the phone.
- **Sending order:** start of the delivery, events, points. Without network or without a signed-in courier everything waits. When the server fails on one delivery, that one waits and the others are still sent. A successful answer that does not match the contract counts as a failure. Data the server refuses for good is dropped with a warning in the logger; when the start itself is refused, the delivery is removed and `current` becomes `null`.
- **After `dismiss`** unsent data is still delivered.
- **Storage size.** The main tracking value keeps fewer than 200 points of the active delivery. Older unsent points are stored in values of their own, up to 200 points each, and removed once sent.
- **`client.destroy()`** stops the location updates. After it `start` rejects and `processLocations` records nothing. An active delivery stays saved, and `resume` of the next client continues it.
- **On the phone** coordinates and labels are stored as plain text by the `storage` adapter until they are sent. The integration guide must say so.

### Sync

```ts
interface SyncModule {
    /** Sends queued obstacle writes, delivery events and track points now. Safe to call often. */
    flush(): Promise<void>;
    readonly status: ReadableStore<SyncStatus>;
    /** Drops everything stored for this courier. Call on sign-out. */
    clear(): Promise<void>;
}

interface SyncStatus {
    /** Obstacles, votes, removals and entrances waiting on the phone. */
    pendingWrites: number;
    /** Starts and events of deliveries not on the server yet. */
    pendingDeliveryEvents: number;
    pendingTrackPoints: number;
    /** When this client last delivered everything that was waiting. */
    lastSyncedAt: string | null;
    /** The last permanent failure, e.g. a write the server rejected. Transient failures are retried silently. */
    lastError: AssureddError | null;
}
```

The SDK flushes on its own: when the client is created, every 20 s and when the network returns. The React Native package also flushes when the app comes to the foreground.

- **`flush`** sends obstacle writes and deliveries side by side, so one that hangs does not hold the other, and each is retried on its own. A call during a flush joins the running one and sends nothing twice. It never rejects: failures of the storage go to the logger, waiting data stays for the next flush.
- **When the network returns** after an outage, requests of the flush that still hang are dropped and sent again at once.
- **`status`** also follows changes made by another client on the same `storage` object and courier. It does not change while there is nothing to send. `lastSyncedAt` does not move when the server refused a part of what was waiting. `lastError` stays until the next refusal or `clear()`.
- **`clear`** stops location updates, cancels running requests and removes everything stored for the courier. Requests of other clients on the same `storage` object and courier are cancelled too, so a late answer saves nothing. The client can be used after it, and what is started or created after the call is kept.
  - Calls that were waiting for the server reject with `NETWORK_ERROR` or, for writes, answer `queued`, but the write is gone. A `deliveries.start` that was still running rejects.
  - It rejects when a stored value cannot be removed. Everything else is removed, `status` shows what is left, and what is left is still sent. The location updates stay off until `resume` or the next `start`. Call it again to retry.
  - Route watchers keep running and keep sending the position. Stop them with `stop()` or `client.destroy()`.

### Errors

Every API error body is `{ code, message, issues? }` (`ApiErrorResponse` in `@app/contracts`). A few codes add fields of their own, listed in the table. The SDK turns the body into:

```ts
class AssureddError extends Error {
    readonly status: number | null; // null when there was no response
    readonly code: string;          // stable, see the table
    readonly issues?: ApiErrorIssue[];
    /** Fields a code adds, e.g. `{ obstacleIds }` for ROUTE_BLOCKED. Empty otherwise. */
    readonly details: Record<string, unknown>;
}

function isNetworkError(error: unknown): boolean;   // offline, dropped connection, timeout
function isTransientError(error: unknown): boolean; // worth retrying: network, 5xx, 408, 429, IDEMPOTENCY_IN_PROGRESS
```

Codes are stable within API `/v1`; messages are for people and may change.

- `getAccessToken()` and `refreshAccessToken()` have to answer within the request timeout. After that the request fails with `NETWORK_ERROR`, and the next one asks again.
- `UNAUTHORIZED` with `status: null` means the SDK did not send the request: `getAccessToken()` returned null and the refresh gave nothing, or one of them threw (the original error is in `cause`).
- A request cancelled by the host through its `AbortSignal` rejects with the abort reason (an `AbortError`), not with `AssureddError`.
- When an error response is not ours (for example an HTML page from a proxy), the code comes from the status: `BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `TOO_MANY_REQUESTS`, `INTERNAL_ERROR` for 5xx and so on.

| Code | HTTP | Meaning |
| --- | --- | --- |
| `NETWORK_ERROR` | — | No response: offline, dropped connection, timeout (SDK only) |
| `INVALID_RESPONSE` | 2xx | The response does not match the contract; `issues` lists the fields (SDK only) |
| `VALIDATION_FAILED` | 400 | Request does not match the contract; `issues` lists the fields |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | A write was sent without `Idempotency-Key` |
| `UNAUTHORIZED` | 401 | Missing, invalid or expired access token |
| `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN`, `USER_NOT_FOUND` | 401 | Our app's own sign-in only |
| `FORBIDDEN` | 403 | The courier may not do this, e.g. remove someone else's obstacle |
| `NOT_FOUND`, `OBSTACLE_NOT_FOUND`, `ENTRANCE_NOT_FOUND`, `VISIT_NOT_FOUND` | 404 | Unknown resource |
| `ROUTE_NOT_FOUND` | 404 | No walking path between the points, or they are outside the map area |
| `EMAIL_ALREADY_IN_USE` | 409 | Our app's own registration only |
| `VISIT_ID_TAKEN` | 409 | The delivery id belongs to another courier |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | The same write is still being processed; retry later |
| `IDEMPOTENCY_KEY_REUSED` | 422 | The key was used for a different request |
| `INVALID_OBSTACLE_GEOMETRY` | 422 | Obstacle shape invalid or too large |
| `ROUTE_BLOCKED` | 422 | A path exists only through active obstacles; `obstacleIds` lists them |
| `ROUTE_TOO_LONG` | 422 | Start and destination are more than 15 km apart |
| `ROUTING_UNAVAILABLE` | 503 | The router or the address search is down; retry later |
| `REFRESH_IN_PROGRESS` | 503 | Our app's own sign-in only: the token was refreshed a moment ago; retry later |
| `INTERNAL_ERROR` | 500 | Unexpected server error |

The HTTP status for each domain code follows `domain-error-http.mapper.ts`; the OpenAPI spec (`apps/api/openapi.json`) is the reference for request and response shapes.

## `sdk-react-native`

### Setup

```ts
// index.ts of the host app: must run at module load, before any screen,
// because the system may start the app in the background only to deliver locations.
import { createReactNativeAdapters, defineAssureddBackgroundTask } from '@assuredd/sdk-react-native';

export const adapters = createReactNativeAdapters();
defineAssureddBackgroundTask(() => getClient()); // the host's current client, or null when signed out
```

```jsonc
// app.config: permissions, permission texts and background modes
{
    "plugins": [
        ["@assuredd/sdk-react-native", {
            "locationAlwaysPermission": "…shown to the courier…",
            "locationWhenInUsePermission": "…"
        }]
    ]
}
```

Adapters: `storage` on `expo-file-system` (atomic write through a temporary file), `location` on `expo-location` + `expo-task-manager` with an Android foreground-service notification, `network` from app state and request outcomes.

### Provider and hooks

```tsx
<AssureddProvider client={client} theme={theme} strings={strings}>
    <CourierScreens />
</AssureddProvider>
```

| Hook | Returns |
| --- | --- |
| `useAssureddClient()` | The client from the provider |
| `useObstacles(area, { kinds })` | `{ obstacles, pending, isLoading, error, refetch }` |
| `useObstacleActions()` | `{ create, vote, remove }`, each resolves to a `WriteResult` |
| `useRoute({ to, from })` | `RouteState` plus `{ checkNow, dismissNotice }`; stops the watcher on unmount |
| `useAddressSearch(query, { near })` | `{ results, isLoading, isEmpty, error, refetch }`, debounced. No automatic retries, so that a failure shows at once |
| `useCurrentDelivery()` | `Delivery \| null` plus `{ start, markDoorReached, cancel, dismiss }` |
| `useSyncStatus()` | `SyncStatus` |

### Components

| Component | What it does |
| --- | --- |
| `AssureddMap` | Map with the courier's position, zoom controls and slots for layers |
| `ObstacleLayer`, `RouteLayer`, `ObstacleDraftLayer` | Layers inside `AssureddMap` |
| `ObstacleCard`, `PendingObstacleCard` | Details and voting for a tapped obstacle |
| `ObstacleDraftPanel`, `AddObstacleButton` | Adding an obstacle in 2-3 taps |
| `RouteSummary` | Distance, time, "updating" and "route changed" notices |
| `DeliveryPanel` | Start delivery, "I'm at the door", cancel, result |
| `SyncBanner` | Shows queued writes while offline |

The map engine is decided in stage 4 (MapLibre proposed); component props do not depend on it.

### Theming and strings

`theme` overrides colours, radii and fonts. `strings` overrides any text; English and Ukrainian are built in. The SDK does not use the host's i18next instance.

## Versioning

- The SDK follows semver. A breaking change to anything in this document is a major version.
- SDK 1.x talks to API `/v1`. Inside `/v1` the server only adds: new endpoints, new optional fields, new error codes. Clients must ignore unknown fields and treat unknown codes by HTTP status.
- A breaking API change goes to `/v2`, and `/v1` stays for an announced overlap period.
- The committed `apps/api/openapi.json` is checked in CI, so every API change shows up in review.

## Where today's code goes

Mapping of `apps/mobile/src` for stages 2, 4 and 5. Paths are relative to `apps/mobile/src`.

### To `sdk-core`

| Today | Becomes |
| --- | --- |
| `shared/api/http.ts`, `errors.ts` | HTTP client, `AssureddError`, `isNetworkError`, `isTransientError` |
| `shared/api/authorized-request.ts` | Token handling over `TokenProvider` |
| `shared/lib/idempotency-key.ts`, `uuid.ts`, `geo.ts` | Internal helpers |
| `entities/obstacle/api/obstacle.api.ts`, `lib/*` (except `obstacle-style.ts`) | `obstacles` module |
| `entities/obstacle/model/flush-queue.ts`, `offline-queue.store.ts`, `known-obstacles.store.ts` | Offline queue and known obstacles on `KeyValueStorage` instead of zustand |
| `entities/route/api/route.api.ts`, logic of `entities/route/model/use-route.ts` | `routes` module and `RouteWatcher` |
| `features/route/api/address.api.ts` | `addresses` module |
| `features/tracking/api/visit.api.ts`, `lib/tracking-logic.ts` | `deliveries` module |
| `features/tracking/model/track-sync.ts`, `tracking-processor.ts`, `tracking-state.ts` | `deliveries` and `sync`; state through `KeyValueStorage` |
| `features/tracking/model/tracking-controller.ts` | `deliveries` module; `expo-location` calls move behind `LocationUpdates` |

### To `sdk-react-native`

| Today | Becomes |
| --- | --- |
| `shared/lib/file-storage.ts` | `storage` adapter |
| `features/tracking/lib/location-updates.ts`, `background-task.ts` | `location` adapter, `defineAssureddBackgroundTask` |
| `features/tracking/model/use-tracking.ts`, `entities/route/model/use-route.ts`, `entities/obstacle/model/use-obstacles.ts`, `use-offline-sync.ts` | Hooks over `sdk-core` stores, without TanStack Query |
| `features/map/ui/*`, `features/map/model/use-location-permission.ts`, `shared/lib/use-device-location.ts` | `AssureddMap` |
| `features/obstacles/ui/*`, `entities/obstacle/lib/obstacle-style.ts` | Obstacle layer, cards, sync banner |
| `features/obstacle-create/*` | Draft layer, panel and button |
| `features/route/ui/RouteLayer.tsx`, `RouteSummary.tsx`, `features/route/lib/format.ts`, `shared/lib/format-age.ts` | Route layer and summary; formatting moves to SDK strings |
| `features/tracking/ui/DeliveryPanel.tsx` | `DeliveryPanel` |
| `shared/lib/use-debounced-value.ts` | Internal helper of `useAddressSearch`; the app keeps its copy for the registration form |
| Tracking parts of `app.config.ts` | Config plugin |

### Stays in `apps/mobile`

| Today | Why |
| --- | --- |
| `app/*` | Screens and navigation are the host's |
| `features/auth/*`, `entities/session/*`, `shared/api/token-storage.ts`, `refresh.ts` | Our own sign-in; becomes our `TokenProvider` |
| `features/tracking/model/tracking-consent.ts` | Consent to tracking is the host app's responsibility |
| `shared/lib/city-search.ts`, `ukraine-cities.ts`, `address-point.ts`, `address-suggest.ts`, `geocode.ts`, `validation-messages.ts` | Registration form only |
| `features/route/ui/AddressSearchBar.tsx`, `features/route/model/use-address-search.ts` | Screen-specific; built on `useAddressSearch` |
| `features/map/lib/ukraine.ts`, `mapbox.ts` | App configuration passed to `AssureddMap` |
| `shared/config/env.ts`, `shared/i18n/*`, `shared/ui/*` | App build variants, translations and design system |
| `shared/api/mutation-keys.ts` | TanStack Query detail of our app |

## Open points

- **Courier authorization** (plan, decision 1) shapes stage 3. `TokenProvider` works for both our app and a client's app, so stage 2 does not wait for it.
- **Consent.** Today our app asks for tracking consent before the first delivery. The SDK leaves consent to the host app; the integration guide must say so.
- **Map engine** (plan, decision 3) does not change component props, only the adapter inside.
