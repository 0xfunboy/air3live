# Live V2 Production Operations — November 2, 2026

Primary Twitch channel: `airewardrop`; chat bot identity: `air3agent`. Legacy V1 broadcast and test-channel bot remain disabled. Broadcasting remains cleanly decoupled from trading execution.

## Components & Credentials

- **Production Gateway**: `air3-live.service` running from `/home/funboy/air3live` on `main` with isolated private production state (`editorial` production mode).
- **Speech Service**: Dedicated editorial TTS server on loopback port `8882` (`air3-tts-air3agent-canary.service`, qualified for the primary broadcaster—do not run a second worker on port `8882`).
- **dApp Bridge**: `air3-dapp-bridge.service`, read-only snapshot adapter consuming public endpoints with TTL caching and explicit empty states.
- **Eliza Client**: `air3-twitch-v2-production.service` as an independent process managing Twitch OAuth renewal atomically (`lock` + atomic write). Uses Twitch GemRouter model configuration rather than trading models.

All credentials reside outside Git. Never place bearer tokens, OAuth secrets, stream keys, or live runtime configs in Git or browser assets. Both gateway and bridge share the private production `gateway.env`. Video output targets RTMPS and verifies the approved target hash at startup/recovery.

## Read-Only Health Checks (Zero Trading Side Effects)

```bash
/home/funboy/.local/bin/node /home/funboy/air3live/tools/prepare-airewardrop-production.mjs status
```

Confirm increasing frame counters, expected channel, hardware renderer active, and `wallpanel.fresh=true`. To re-sync only the dApp wallpanel bridge without restarting video, TTS, or Eliza:

```bash
/home/funboy/.local/bin/node /home/funboy/air3live/tools/prepare-airewardrop-production.mjs bridge
```

When zero open trades exist, the bridge publishes explicit empty state without inventing synthetic candles, positions, or PnL.

## Weekly Scheduled Broadcast Restart

The optional `air3-live-weekly-restart.timer` opens a weekly maintenance window every Sunday between `04:00:00` and `04:00:59 UTC`. Restarting causes a brief RTMPS interruption and also restarts `air3-dapp-bridge.service` (`PartOf=air3-live.service`). Missed triggers while powered off or past the window are ignored.

Run a non-mutating readiness check anytime:

```bash
cd /home/funboy/air3live
/home/funboy/.local/bin/node tools/weekly-live-restart.mjs --check
```

The weekly runner verifies capture-extension patches and frontend manifest file hashes before requesting a restart (`node studio-broadcast/scripts/verify-installation.mjs`).

To install/enable the timer:

```bash
cd /home/funboy/air3live
install -m 0644 ops/air3-live-weekly-restart.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now air3-live-weekly-restart.timer
systemctl --user list-timers --all air3-live-weekly-restart.timer
```

To skip upcoming automated restarts cleanly before `04:00 UTC`: `systemctl --user disable --now air3-live-weekly-restart.timer`.

## Resource Monitor & Ephemeral Profiles

The resource maintenance timer collects per-minute CPU, RAM, swap, PSI stall metrics, and Chrome/FFmpeg child RSS:

```bash
install -d -m 0755 ~/.config/systemd/user/air3-live.service.d
install -m 0644 ops/70-air3-resources.conf ~/.config/systemd/user/air3-live.service.d/
install -m 0644 ops/air3-maintenance.service ops/air3-maintenance.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now air3-maintenance.timer
journalctl --user -u air3-maintenance.service --since '10 minutes ago' -o cat
```

Inspect stale ephemeral capture profiles safely via `python3 ops/air3-maintenance.py --dry-run`. Full measurements, limits, and rollback steps live in [the November 21 Operational Audit](AUDIT_2026-11-21.md).

## Intentional Stop & Rollback

Always drain and disable the active broadcaster before switching paths so duplicate encoders or voice sinks never collide:

- `prepare-airewardrop-production.mjs stop` halts output and revokes automatic recovery.
- `start` resumes intentionally only after confirming the prior encoder stopped, re-arming boot recovery approval.
- `rollback-to-test` halts production, clears overrides, and reverts to the test profile cleanly without discarding SQLite journals or sequence logs.

## Single Repository Consolidation

All active services (`air3-live`, `air3-dapp-bridge`, editorial TTS, and optional preview) execute directly from the canonical repository `/home/funboy/air3live` (`main`) while maintaining separate private state directories, ports, and credentials (`preview` remains disabled at boot).

Post-consolidation verification recorded `249` tests (`245` passed, `4` pre-existing optional asset skips), `147` syntactically valid JS modules, verified Twitch `airewardrop` livestream continuity (~`30.9 FPS`), fresh wallpanel data, and confirmed Rhubarb voice playback.

## Initial Audit Summary

Initial audit validation passed `246` remote suite checks (`242` passed, `4` pre-existing asset skips), `8` Python TTS unit tests, `47` frontend bundle manifest hashes, `60` Node + `19` TypeScript Eliza Twitch client tests, and read-only dApp runtime verification with zero unintended orders or risk modifications.
