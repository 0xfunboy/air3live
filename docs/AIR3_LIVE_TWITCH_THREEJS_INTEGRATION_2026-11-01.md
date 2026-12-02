# AIR3 Live Twitch & Three.js Studio Integration

Technical and operational knowledge baseline (updated **November 1, 2026**) for transitioning from the legacy Unreal broadcast setup to the Three.js studio while keeping Eliza chat intelligence, trading logic, and broadcasting cleanly separated.

Recommended architecture: retain editorial generation and Twitch conversation handling in Eliza while delegating speech queuing, synthesis, lip-sync, gesture presentation, and stream encoding to the `air3live` gateway via an idempotent producer adapter (`POST /api/narrations`).

## Inspection Scope & Baseline

- **Eliza client**: standalone repository (`packages/client-twitch`), inspected read-only.
- **dApp**: Sponsor/Home embeds reviewed (`frame` policy allows Twitch/Solflare).
- **Studio (`air3live`)**: gateway, Three.js presenter, Rhubarb lip-sync, and headless Chrome/FFmpeg pipeline running under dedicated user services.
- During inspection, no live narrations, Twitch chat messages, stream commands, or credential writes were dispatched.

## Current Eliza Pipeline

### Generation & Twitch Chat

`characters/AIR3.character.json` enables `twitter`, `discord`, `telegram`, and `twitch` with isolated `try/catch` startup so a Twitch init error cannot crash unrelated clients. `packages/client-twitch` drives autonomous idle narration (every `60s` of inactivity, paused during active generation) and `@air3agent` / `airewardrop` replies using `EventSub` WebSocket ingest + Helix replies.

### Legacy Speech Path

`generateAndSaveTTS(text)` calls remote Gradio `/generate_full` (`TWITCH_TTS_ENABLE=true`, voice `af_jessica`, speed `1.0`) and returns `Promise<void>` without verifying actual studio playback or mouth animation. Replacing this silently with an unacknowledged POST would hide failures; instead use an explicit outbox with status reconciliation.

## Verified Three.js Studio Architecture

```text
Eliza producer -> HTTP gateway -> SQLite narrations
                                   ↓
                    OpenAI-compatible TTS -> WAV -> Rhubarb
                                   ↓
                    lease-backed player -> Web Audio & Three.js
                                   ↓
                    headless Chromium -> FFmpeg -> RTMP / RTMPS

public dApp -> wallpanel & market feed bridge -> studio monitor
```

Active services: `air3-live.service`, `air3-tts.service`, `air3-dapp-bridge.service`, `air3-cloudflared.service`. Gateway listens locally (configured port `5890`, public endpoint `https://live.airewardrop.xyz`, Control Room on `https://livedash.airewardrop.xyz`).

### Actual TTS & Persisted Settings

The broadcast player speaks to a local OpenAI-compatible Pocket-TTS CUDA service on `http://127.0.0.1:8880` (not `adapters/tts-gradio-adapter.mjs`). Persisted Control Room settings can override `.env` defaults (e.g., voice and quality preset). Synthesis must happen **once** in the new gateway—never dual-send the same utterance to legacy Gradio and `/api/narrations`.

## Credential Boundaries & API Authority

Private `.env` stores distinct `>= 32`-char `AIR3_PRODUCER_TOKEN`, `AIR3_PLAYER_TOKEN`, and `AIR3_OPERATOR_TOKEN` values outside source control:

| Capability | Endpoint | Required Role |
| --- | --- | --- |
| Enqueue narration | `POST /api/narrations` | `producer` |
| Read or cancel job by ID | `GET` / `DELETE /api/narrations/:id` | `producer` |
| Titles & ticker | `POST` / `PATCH /api/live/titles` | `producer` or `operator` |
| Wallpanel snapshot | `POST /api/live/wallpanel` | `producer` or `operator` |
| External chat overlay | `POST /api/live/chat/ingest` | `producer` or `operator` (display only) |
| Audio claim & playback confirmation | `/api/player/*`, `/api/audio/*` | `player` |
| Camera, start/stop, settings | `/api/live/settings`, `/api/live/command`, `/api/live/start`, `/api/live/stop` | `operator` |

Use **`POST /api/narrations`** (not operator-only `/api/live/narrations`), and never grant `operator` or `player` credentials to the editorial Eliza producer.

## Verified Producer Contract

Headers: `Content-Type: application/json`, `Authorization: Bearer <AIR3_PRODUCER_TOKEN>`.

- `id`: required by producer (`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`).
- `text`: non-empty string without NUL bytes (max `8000` chars).
- `language`: `"en"` | `"it"` (default `"en"`).
- `emotion`: canonical name (`neutral`, `happy`, `sad`, `surprised`, `warm`, `focused`, `concerned`) or `{ name, intensity }` (`0..1`).
- `priority`: integer `-100..100` (default `0`; does not interrupt playing audio).
- `expiresAt`: future Unix epoch ms <= max TTL (`300000 ms`).
- `presentation`: omitted, `{ action: "home" }`, or `{ action: "monitor", monitor: "left" | "center" | "right" }`.

```js
const createdAt = Date.now();
const payload = {
  id: persistedNarrationId,
  text: validatedSpokenText,
  language: "en",
  emotion: { name: "focused", intensity: 0.4 },
  presentation: { action: "monitor", monitor: "center" },
  priority: 0,
  expiresAt: createdAt + 180_000,
};
// Persist both ID and payload before dispatch; reuse identical payload & expiresAt on retries.
```

Successful admission returns `HTTP 202` with initial state `queued` (`{ id, status, duplicate }`).

### Idempotency & Queue Limits

- Identical ID + payload returns existing job with `duplicate: true`.
- Reusing an ID with altered payload returns `409 IDEMPOTENCY_CONFLICT` (freeze `expiresAt` across retries).
- Max active queue: `20` jobs (`queued | generating | ready | leased | playing`); excess returns `429 QUEUE_FULL`.
- Terminal job retention: `3,600,000 ms` (`1 h`); player lease: `15,000 ms`.

## Playback Lifecycle & Lip-Sync

`queued -> generating -> ready -> leased -> playing -> finished` (or `failed / cancelled / expired`).

SQLite enforces atomic single-writer leases so observer browser tabs never claim playback. Gateway skips jobs whose synthesis duration + `2s` margin exceeds remaining TTL, and Rhubarb runs in `auto` mode synced to Web Audio time.

## Recommended Eliza Migration Plan

1. **Outbox & Parity**: Persist `intent` + `id` before dispatch (`legacy` vs `air3live` sink selector, single active voice owner), reconcile timeouts via `GET /api/narrations/:id`, never retry `400` or `409` or expired intents, and never double-send to legacy TTS during uncertain timeouts.
2. **Visual Bridge Reuse**: Reuse existing `air3-dapp-bridge.service` (`adapters/dapp-wallpanel.mjs`, 4s trade / 15s candle / 60s report polls, 30s TTL) rather than opening duplicate scrapers.
3. **Financial Data Hygiene**: Never present `PENDING` proposals or unrealized estimates as executed trades or realized PnL; never allow chat prompts or model output to invoke trading or wallet actions.

## Security Hardening Notes

1. **Remove Legacy TTS Hardcoded Fallbacks**: Strip hardcoded Basic password and API key defaults from `adapters/tts-gradio-adapter.mjs` (require explicit env vars) and rotate any exposed Gradio credentials.
2. **Bound Legacy Downloads**: Enforce origin/redirect checks and payload limits if reusing legacy URL fetch helpers.
3. **Untrusted Chat Treatment**: Escape/sanitize untrusted external chat and feed text; constrain stage gestures to validated enums.
