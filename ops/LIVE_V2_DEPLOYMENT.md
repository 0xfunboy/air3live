# Live V2 Coordination Release & Recovery

This was the initial private-phase rollout procedure. On November 2 the primary production path was authorized and enabled: for current operations, bridge status, and recovery procedures see [Live V2 Production](LIVE_V2_PRODUCTION.md).

The editorial coordination APIs are additive and disabled by default. Legacy endpoints remain available; keep only one speech pipeline active for a given broadcast program.

## Producer Contract

All endpoints below require the `producer` bearer token (never `player` or `operator` tokens). Channel and producer identity remain pinned server-side and cannot be overridden via request body.

| Method | Path | Function |
| --- | --- | --- |
| GET | `/api/producer/v1/capabilities` | Schema, enabled features, player protocol, and server clock |
| GET | `/api/producer/v1/state` | Capabilities, pending items, highest sequence, and observed player |
| PUT | `/api/producer/v1/turns/:id` | Turn reservation (`queued` rev1 -> `preparing` rev2) with deadline and sequence |
| DELETE | `/api/producer/v1/turns/:id` | Persistent cancellation, effective even before `PUT` |
| PUT | `/api/producer/v1/utterances/:id` | Immutable `air3.editorial-intent.v1` payload with text, source, language, expiry, and presentation |
| GET | `/api/producer/v1/utterances/:id` | Status, segments, audio timing, synthesis, and lip-sync alignment |
| DELETE | `/api/producer/v1/utterances/:id` | Cancels parent and unstarted segments; an actively `playing` segment keeps its lease until stop |
| PUT | `/api/producer/v1/news-items/:id` | Revised ticker headline with individual TTL |

Limits: 64 KiB max request body, validated IDs, short client timeouts, and no HTTP redirects. Reusing an ID with altered payload returns `409` conflict; retries do not extend deadlines. Tombstones are retained for at least 24 hours.

Players must declare `protocol: "air3.editorial.player.v1"` when claiming audio. Always rebuild `studio-broadcast/public/build` rather than shipping only `public/*.mjs`.

## Priority Speech Synthesis

Editorial speech uses the installed Pocket-TTS model/voices via `POST /v1/editorial/audio/speech` with dedicated bearer authentication and `X-AIR3-Class`, `X-AIR3-Language`, and `X-AIR3-Request-ID` headers. Generation runs serially and checks cancellation between chunks.

`DELETE /v1/editorial/audio/speech/:requestId` cancels work and writes a tombstone even if the corresponding `POST` arrives later. Outbox retries remain the producer's responsibility rather than the TTS server's.

## Release Configuration

| Component | Setting |
| --- | --- |
| Gateway | `AIR3_EDITORIAL_ENABLED=true` only after validation gates pass |
| Gateway | `AIR3_EDITORIAL_PRODUCER_ID=eliza-air3`, matching `AIR3_EDITORIAL_CHANNEL_ID` |
| Gateway | `AIR3_EDITORIAL_ENVIRONMENT=production` (or `preview` on staging) |
| Gateway | `AIR3_TTS_EDITORIAL_TRANSPORT=true`, `AIR3_TTS_BASE_URL` on editorial endpoint, `AIR3_TTS_API_KEY` in private env store |
| TTS | `AIR3_TTS_EDITORIAL_ENABLED=true`, `AIR3_TTS_EDITORIAL_TOKEN` matching gateway key |
| Eliza | Variables and flags documented in `client-twitch-v2` README |

Keep encoder settings, RTMP targets, dApp bridge config, models, and voice presets unchanged during rollout.

## Isolated Private Preview Setup

Unit `air3-live-v2-preview.service`, gateway `127.0.0.1:5891`, TTS `127.0.0.1:8881`, private state under `~/.local/state/air3live-v2-preview` (`0600` credentials inside `0700` dirs). The preview service forbids streaming and holds no production Twitch/RTMP credentials.

Access from a workstation via SSH tunnel:

```bash
ssh -L 5891:127.0.0.1:5891 <operator>@<broadcast-host>
```

Open `http://127.0.0.1:5891/studio?output=1` (read-only observer). Verification suite on host without touching public live broadcast:

```bash
node studio-broadcast/scripts/build.mjs
node --test --test-concurrency=2 studio-broadcast/test/*.test.mjs
python3 -m unittest discover -s services/tts-server -p test_priority_tts.py
node tools/qa-editorial-v2.mjs
node tools/qa-tts-cancellation-v2.mjs
```

Run the two QA harnesses sequentially rather than concurrently so sequence IDs do not collide against the persistent journal. Never publish secrets or private tokens alongside QA artifacts.

## Public Rollout Order

1. Complete gate checks, test-channel soak test, and verification.
2. Back up coherent SQLite DB, journal, env configuration, and built bundle after draining active work.
3. Deploy Live, TTS, and player bundles with editorial feature flags still off; confirm legacy path works.
4. Reload Eliza config during the coordinated maintenance window.
5. Enable coordination flags on the production gateway, start the compiled player, drain V1, and switch V2 on cleanly.
6. Verify prompt delivery, request ID, first voice segment, title/ticker updates, and absence of double audio.

## Recovery & Rollback

- **Preview failure**: stop only `air3-live-v2-preview.service`, keeping production `air3-live`, `air3-tts`, and Eliza untouched.
- **Production rollback**: halt new V2 admissions, cancel open intents, and wait for playback drain before re-enabling legacy audio so two voice sinks never speak concurrently. Never delete SQLite DB files or journals to clear an uncertain state.
