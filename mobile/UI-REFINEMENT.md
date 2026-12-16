# UI and connection refinement

## Interaction decisions

- Saved accounts enter their local chats immediately. Authentication, contact sync, and the socket connection run in the background.
- The Chats header replaces its redundant settings action with a 10 px status dot: green when the socket is open, amber while connecting or offline. Conversations use the same accessible indicator. There is no connecting banner in either chat surface.
- First registration and recovery use a small Loading status and the existing constellation logo. No animation or socket wait artificially delays entry after authentication.
- Tabs and conversations enter with a 180 ms opacity/6 px translation transition on the native animation driver. Reduced motion disables this transition.
- Profile information, privacy, notification permissions, recovery, and account management have separate sections. Cards use restrained borders, consistent insets, and more readable supporting text. Privacy changes cannot overlap.
- Existing notification, background-delivery, and native-call work remains in place.

## Reference direction

The installed ui-design-references workflow informed the changes. Sources consulted on 2026-12-16:

- https://collectui.com/ — interface hierarchy; applied as separate settings groups and a distinct profile card.
- https://bencho.dev/ — interaction and loading-state examples; applied as compact connection feedback and clear selected tabs.
- https://motionsites.ai/ — motion reference catalog; adapted to restrained native transitions, without importing web templates or adding animation dependencies.

## Connection work

Socket startup and contacts loading now run concurrently, with a guard against overlapping socket attempts. Stale socket callbacks cannot change the current connection state. A 12-second handshake deadline prevents an unopened socket from blocking retries. Shared contact fetches avoid overlapping requests. HTTP deadlines cover response-body reads, wake requests support cancellation, and stale 401 responses reuse an already renewed session. Message-history reads are memoized so typing does not repeatedly query SQLite and regroup messages.

## Verification

- Android production export succeeds.
- TypeScript checks pass for the existing TypeScript crypto and model files. JavaScript is parsed by Metro and linted separately.
- Five connection regression tests pass (body timeout, cancellation, concurrent reconnect, stopping during authentication, stale socket callbacks).
- Memory and SQLite storage contracts pass.
- Two simulated phones pass the existing end-to-end suite using both memory and SQLite repositories against the local Rust relay and isolated remote Firestore collections: authentication, recovery, requests, encrypted delivery, receipts, offline outbox, presence, renewal, deduplication, and removal.
- SQLite integration observed 417 ms from encrypted send to recipient delivery, sampled every 50 ms. This is one local-relay observation, not a production percentile or a before/after benchmark.
- Backend: 31 tests and clippy pass.
- The whole mobile app passes `npm run lint`. Removed the unused legacy wake overlay and its animation helpers, corrected notification imports, and updated the active external call-state subscription to return a stable snapshot.

The app has not been deployed or packaged as a new APK. Hosting cold starts and real cellular latency still require production/device measurement.

Run `npm run test:connection`, `npm run test:storage`, `npm run typecheck`, and `npm run lint` from mobile. Integration tests require a running backend and its isolated test Firestore prefix; use the commands at the top of scripts/e2e-core.mjs.
