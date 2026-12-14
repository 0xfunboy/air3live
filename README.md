<p align="center">
  <img src="studio-broadcast/public/assets/air3/branding/air3-lockup.png" alt="AIR3 Live — virtual broadcast studio" width="480">
</p>

<p align="center">
  <strong>Direct a virtual presenter, rehearse locally and go live.</strong><br>
  <em>WebGL studio, market wallboard, speech and lip-sync, Chromium capture, FFmpeg streaming and agent APIs</em>
</p>

<p align="center">
  <a href="#quickstart"><strong>🚀 Quickstart</strong></a> ·
  <a href="#executive-summary">Executive Summary</a> ·
  <a href="#at-a-glance">At a Glance</a> ·
  <a href="docs/AI_AGENT_GUIDE.md"><strong>🤖 AI Agent Guide</strong></a> ·
  <a href="#stream-recovery">Stream recovery</a> ·
  <a href="#control-room">Control Room</a> ·
  <a href="#airdapp-wallboard">AIRdApp Wallboard</a> ·
  <a href="#rest-api-reference">REST APIs (ElizaOS & AIRdApp)</a> ·
  <a href="#hardware-acceleration">Hardware Acceleration</a> ·
  <a href="#license">License</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Release-v3.0%20Live-black?style=flat-square" alt="Version 3.0">
  <img src="https://img.shields.io/badge/Operation-Optional%20Auto%20Recovery-forestgreen?style=flat-square" alt="Optional auto recovery">
  <img src="https://img.shields.io/badge/Architecture-Standalone%20Pure%20ESM-blue?style=flat-square" alt="Standalone">
  <img src="https://img.shields.io/badge/Tests-216%20TAP%20Passed-success?style=flat-square" alt="Tests Passed">
  <img src="https://img.shields.io/badge/Runtime-Node.js%2024%2B-forestgreen?style=flat-square" alt="Node 24">
  <img src="https://img.shields.io/badge/Hardware%20Encoding-NVIDIA%20NVENC%20%7C%20Intel%20Arc%20QSV-orange?style=flat-square" alt="Hardware Encoding">
  <img src="https://img.shields.io/badge/Stream%20Out-Restream%20%7C%20Twitch%20%7C%20RTMP(S)-critical?style=flat-square" alt="Streaming Outputs">
  <img src="https://img.shields.io/badge/License-0xfunboy%20Non--Commercial%20v1.1-purple?style=flat-square" alt="License">
</p>

---

## Executive Summary

**AIR3 Live** is a virtual broadcast studio. Direct a 3D presenter, cue speech, change camera angles and show AIRdApp market data from the Control Room. Headless Chromium renders the WebGL scene and captures its audio and video. FFmpeg then encodes the result for a local recording or an RTMP/RTMPS destination.

**Launching the Control Room leaves the studio off air.** Start with a local recording to check framing, audio sync and encoder performance. Select **LIVE** when you are ready to send video to the configured destination. See [startup and first broadcast](docs/STARTUP_LIVE_3.0.md).

---

## At a Glance

- **Presenter and camera.** Direct a styled 3D presenter with a warm five-point lighting setup, gaze tracking, breathing, motion capture and expression controls.
- **Speech.** Queue narration with an OpenAI-compatible speech service. Rhubarb supplies mouth shapes timed to the audio.
- **Market displays.** The [AIRdApp Wallboard](https://airdapp.airewardrop.xyz/wallboard) brings candles, active orders and performance data into the scene.
- **Distribution.** Stream to Twitch, a custom RTMP/RTMPS destination or Restream for distribution to multiple platforms. Twitch chat can feed selected messages into the show.
- **Hardware checks.** FFmpeg tests an H.264 encode before the broadcast starts. See [encoder selection](#hardware-acceleration).
- **Integration.** ElizaOS and AIRdApp can supply content through HTTP APIs. The studio runs as a standalone application.
- **Recovery.** An optional watchdog retries interrupted live sessions. The [validation report](docs/LIVE_VALIDATION_3.0.md) covers a 240-frame RTMP test. Longer broadcasts depend on the host, network and streaming provider.

---

## Architecture

```mermaid
flowchart TD
    subgraph External["Autonomous Producers & Operators"]
        ElizaOS["ElizaOS Agent\n(REST API)"]
        AIRdApp["AIRdApp / Wallboard\n(Market Data Engine)"]
        Operator["Live Director\n(Control Room UI)"]
    end

    subgraph Core["AIR3 Live Standalone Broadcast Appliance"]
        Gateway["HTTP Gateway & Static Server\n(Port 5890)"]
        LiveService["Live Service Supervisor\n(Optional recovery watchdog)"]
        AudioPipeline["Audio & Lip-Sync Engine\n(TTS Client + Rhubarb Phonemes)"]
        MarketEngine["Market Data Bridge\n(AIRdApp Wallboard + Binance)"]
        SettingsStore["Settings & Presets\n(Persistent JSON Store)"]
    end

    subgraph Renderer["Headless Hardware Pipeline"]
        Chrome["Chromium Headless\n(WebGL 3D Studio)"]
        FFmpeg["FFmpeg Video Encoder\n(NVENC / Intel QSV / libx264)"]
    end

    subgraph Destinations["Broadcast Destinations"]
        Restream["Restream.io Multi-Cast\n(YouTube, X, Kick)"]
        Twitch["Twitch Live\n(Video + EventSub Chat)"]
        LocalFile["Local Archive\n(1080p30 MKV Recordings)"]
    end

    ElizaOS -->|POST /api/live/narrations| Gateway
    AIRdApp -->|GET /api/trades & wallboard| MarketEngine
    Operator -->|HTTP /control| Gateway

    Gateway --> LiveService
    LiveService --> AudioPipeline
    LiveService --> MarketEngine
    LiveService --> SettingsStore

    LiveService -->|Supervise & Watchdog| Chrome
    AudioPipeline -->|Studio audio playback| Chrome
    Chrome -->|WebM with VP8 video and Opus audio| FFmpeg

    FFmpeg --> Restream
    FFmpeg --> Twitch
    FFmpeg --> LocalFile
```

---

## Quickstart

### Prerequisites
- **Node.js**: version `24.0.0` or higher (`node -v`).
- **FFmpeg**: installed and available in system `PATH` (`ffmpeg -version`).
- **GPU**: NVIDIA RTX/GTX (NVENC) or Intel Arc / Intel Core Ultra (Quick Sync Video).

### Installation
Clone the repository and install runtime dependencies:
```bash
git clone https://github.com/0xfunboy/air3live.git
cd air3live
npm run setup
```

### CLI Launch

```bash
# Start the gateway and Control Room with automatic GPU selection
npm run live
```

Open [the Control Room](http://localhost:5890/control). Choose **Record Local Test**, inspect the recording under **Diagnostics & Files** and stop the test before starting a live session.

For an explicit GPU preference, use `npm run start:nvidia` or `npm run start:intel` in place of `npm run live`. These commands are defined in the [root package](package.json) and work without Windows batch files.

---

## Stream recovery

The [supervisor](studio-broadcast/src/live-process.mjs) tracks encoder progress and reports the stream phase in the Control Room. Render FPS and encode FPS measure different parts of the pipeline. Inspect both when diagnosing dropped frames.

If the live process exits unexpectedly and **Auto-Recovery** is enabled, the supervisor schedules a restart after 3 seconds. Each subsequent delay increases by a factor of 1.5 up to a 60-second ceiling. Selecting **Stop** cancels recovery. Local recordings use a separate mode and do not trigger this live restart loop.

The studio saves settings in `live-settings.json` in its data directory. After restarting the gateway, verify the destination and current stream status in the Control Room before going live.

---

## Control Room

The Live Control Room is accessible at `http://localhost:5890/control`:

<p align="center">
  <img src="studio-broadcast/public/assets/air3/branding/air3-emblem.png" width="96" alt="AIR3 Control Room">
</p>

### Key Panels
- **Program Bar**: Instant buttons for `● LIVE (24/7)`, `⏺ Record Local Test`, `■ Stop`, and status metrics (Render FPS, Encode FPS, Bitrate, Uptime).
- **Scene Directing**:
  - *Camera Angle*: Auto Directing, Wide Shot, Presenter Close-up, Studio Monitors.
  - *Expression*: Subtle Natural Smile, Welcoming, Focused, Subtle Wonder, Neutral.
  - *Camera Gaze*: Active gaze tracking locked onto the live broadcast camera.
  - *Present Monitor*: Presenter navigation toward Center Monitor (Wallboard), Right (Heatmap), Left (Market).
  - *Quick Test*: One-click button to evaluate voice and phonetic lip-sync.
- **01 · 24/7 Destination**: RTMP/RTMPS setup (Restream / Twitch / Custom) and Watchdog Auto-Recovery toggle.
- **02 · Titles & Ticker**: On-air news, main headline, subheadline, and continuous scrolling ticker.
- **03 · AI Voice**: OpenAI-compatible TTS parameters, language selection (EN / IT), speech dispatch with lip-sync.
- **04 · AIRdApp Wallboard**: Real-time synchronization with the official feed at [https://airdapp.airewardrop.xyz/wallboard](https://airdapp.airewardrop.xyz/wallboard).
- **05 · Chat**: Twitch chat monitoring with one-click message promotion to lower-third banners.
- **06 · Diagnostics & Files**: Live event logs and direct downloads of recorded video files.

---

## AIRdApp Wallboard

The central curved monitor in the 3D studio displays the official **AIR3 Wallboard**:

- **Target URL**: [https://airdapp.airewardrop.xyz/wallboard](https://airdapp.airewardrop.xyz/wallboard)
- **Automatic Polling**: Fetches active tracked trades (`/api/trades?statuses=OPEN,PENDING`), historical candlestick charts (`/api/trades/:id/ohlcv`), and aggregate performance reports (`/api/reports?window=all`).
- **Studio Rendering**: Draws real-time Entry, Take Profit, Stop Loss, Unrealized PnL, candlestick graphs, and trade logs directly onto the studio's 3D video texture canvas.

To run the standalone background bridge manually:
```bash
npm run bridge:dapp
```

---

## REST API Reference

The following examples use the [live service routes](studio-broadcast/src/live-service.mjs). Example market values are illustrative.

### Authentication
Title updates and wallpanel snapshots accept an authorized producer or operator. The narration, directing and status examples below require operator access. The [service implementation](studio-broadcast/src/live-service.mjs) defines the role required for each route.

### Endpoints

#### 1. Dispatch Voice Narration & Lip-Sync
Enqueue speech text for the avatar to pronounce live:
```http
POST /api/live/narrations
Content-Type: application/json

{
  "text": "Welcome to the AIR3 live stream. Let's analyze the latest trading signals detected on the dApp.",
  "language": "en"
}
```
*Response (`202 Accepted`)*:
```json
{
  "id": "operator-8f1e29c1-...",
  "status": "pending"
}
```

#### 2. Update On-Screen Titles & Ticker
Update live on-screen lower-third banner and ticker:
```http
POST /api/live/titles
Content-Type: application/json

{
  "enabled": true,
  "label": "#AIR3 LIVE",
  "title": "New long signal on BTCUSDT",
  "subtitle": "Entry at 68,400 $ with Target at 72,000 $",
  "ticker": [
    "AIR3: 24h trading volume up 34%",
    "Wallboard updated with 2 new pending orders",
    "Track live execution on airdapp.airewardrop.xyz"
  ],
  "speed": 65,
  "ttlSeconds": 0
}
```

#### 3. Directing Commands & Monitor Movement
Direct the avatar to walk to a monitor or return home:
```http
POST /api/live/command
Content-Type: application/json

{
  "type": "monitor",
  "monitor": "center"
}
```
*(Values for `monitor`: `"center"` (Wallboard), `"right"` (Heatmap), `"left"` (Market Desk). Set `type: "home"` to return to the desk.)*

#### 4. Send Custom Wallboard Snapshot
Publish custom market data cards directly to the center monitor:
```http
POST /api/live/wallpanel
Content-Type: application/json

{
  "title": "AIRTrack Wallboard",
  "source": "AIRdApp Intelligence",
  "cards": [
    { "label": "Open Positions", "value": "4", "tone": "positive" },
    { "label": "Win Rate 30D", "value": "78.4%", "tone": "positive" }
  ],
  "rows": [
    { "label": "BTC Long", "value": "+4.2%", "tone": "positive", "detail": "Target 1 reached" }
  ],
  "ttlSeconds": 60
}
```

#### 5. Session & Streaming Status
Inspect real-time broadcast and encoder state:
```http
GET /api/live/status
```

---

## Hardware Acceleration

Chromium renders the studio with WebGL. The capture extension encodes the tab as VP8/Opus and sends WebM to FFmpeg over loopback. FFmpeg decodes that input and uses the selected H.264 encoder for the outgoing stream. On the production Linux host, Chrome uses the GPU for rendering and the CPU for VP8 capture. See the [production resource audit](ops/AUDIT_2026-11-21.md).

In automatic mode the [encoder selector](studio-broadcast/src/encoder.mjs) tries NVENC, then Quick Sync, then libx264. It picks the first encoder that completes a test encode. If you request an encoder explicitly, a failed probe stops startup. A working video encoder and GPU-accelerated WebGL rendering are separate checks.

| GPU Family | Recommended Encoder | Performance Profile |
| :--- | :--- | :--- |
| **NVIDIA GeForce / RTX** | `h264_nvenc` | Hardware H.264 output encoding |
| **Intel Arc / Core Ultra** | `h264_qsv` | Intel Quick Sync H.264 output encoding |
| **CPU Fallback** | `libx264` | Multi-threaded CPU encoding for testing |

To inspect or switch GPU affinity:
```bash
npm run gpu:status
npm run gpu:nvidia
npm run gpu:intel
```

---

## Testing & Quality Assurance

The [3.0 validation report](docs/LIVE_VALIDATION_3.0.md) records 216 passing tests, eight gateway and studio lifecycle checks and an RTMP capture with H.264 video and stereo AAC audio. Run the current checkout’s tests and syntax checks from the repository root.

```bash
# Run the test suite
npm test

# Check JavaScript module syntax
npm run check
```

---

## License

This project is licensed under the **0xfunboy Non-Commercial License Version 1.1**.  
See [LICENSE.md](LICENSE.md) for full license terms and conditions.

For commercial licensing, enterprise deployments, or custom integrations, contact:  
**0xfunboy** via GitHub: [https://github.com/0xfunboy](https://github.com/0xfunboy)

<p align="center">
  <strong>AIR3 Live</strong> · Virtual Broadcast Studio · Copyright &copy; 2026 0xfunboy
</p>
