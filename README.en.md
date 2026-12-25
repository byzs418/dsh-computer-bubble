# Computer progress bubble

A lightweight floating progress bubble for DeepSeek Harness (DSH). While the assistant operates your computer, it shows a few short Chinese lines: what it is doing now, what comes next, where it needs your permission, and what actually finished. It also shows per-round token usage and your signed-in DSH account balance without making you read the full reasoning trace.

> An independent community plugin, not an official DeepSeek / DSH component. Code is released under the [MIT License](LICENSE). No character artwork is bundled in this repository.

![Bubble preview (usage and balance values are demo data)](docs/preview.png)

## What it does

- **Compact progress card**: current message, live desktop activity and next step. When a round ends it reports the real outcome; without an explicit completion report it only uses a neutral closing state instead of claiming success.
- **Always-on-top native window on Windows**: stays visible while DSH is minimized or another app is active. Drag it by the header, use the reset arrow to return to the default position, and collapse it into a small status pill with `−`.
- **Permission prompts**: when the assistant needs approval, an orange card appears inside the bubble with **允许一次** (Allow once) and **拒绝这次操作** (Reject). It is another surface for DSH's existing approval flow; it does not bypass approval or remember consent.
- **Discussion box**: send a mid-task change, such as “don't open Settings; tidy the desk instead”. The suggestion goes into the current conversation without cancelling the task; the assistant replies with how it will adjust and continues.
- **Usage and balance**: collapsed to one line by default. Expand for current/previous round tokens (total, input, output, cache read/write, reasoning), session cumulative total, and the last 12 completed rounds. Balance comes from the signed-in DSH account service, combining regular and bonus wallets. Low-balance hints appear below CNY 10 or USD 1 available.
- **In-page fallback**: if the native window is unavailable, the bubble renders inside the DSH window and keeps progress, permissions, discussion, usage and balance.
- **Optional companion slot**: the native Windows bubble has an empty peek-a-boo slot at its top-right. Put two transparent PNGs into `assets/` and your own character peeks over the bubble, moves with it, reacts to hover/click, does a small double-hop when a round finishes, and can be hidden or shown from the small button in the header. **No character artwork is shipped in this repository.**

## Install

Requirements:

- DSH `0.3.0-rc.2` or a compatible newer version (see `engines.dsh` in `package.json`).
- **Windows 10 / 11** for the native always-on-top window. It uses the built-in Windows PowerShell 5.1 and WPF; no extra runtime or administrator rights are required.
- macOS / Linux falls back to the in-page bubble. The optional companion is only available in the native Windows window.

Steps:

1. Download the ZIP of this repository, or `git clone` it anywhere locally.
2. In DSH's plugin manager, choose **Add plugin / Install local plugin** and select this repository's root folder (the one containing `package.json`). Enable it or restart DSH if prompted.
3. Ask the assistant to use `progress_bubble` (or start any computer operation that takes a moment). The bubble appears.
4. Drag it by its header, use `↺` to reset its position, or `−` to collapse it.

> Button labels in DSH's plugin manager may differ slightly between releases; follow the current UI.

## Optional companion artwork

No whale-girl or other character images are included. Without the two files below, the native window automatically hides the companion slot and its toggle; the bubble works normally.

To bring your own character, place two transparent PNGs in `assets/`:

| File | Use | Suggested ratio |
|---|---|---|
| `whale-girl-peek.png` | Peeking head and two hands | about 1642 : 1449 |
| `whale-girl-tail.png` | Tail tip peeking from the right edge | about 352 : 236 |

See [`assets/README.md`](assets/README.md) for sizing and layout notes. Reload the plugin after adding them; if the companion was hidden, click **Show** in the “操作进度” title row. `assets/*.png` is in `.gitignore` so personal artwork is not committed by accident. Use artwork you have the right to use or redistribute; user-supplied artwork is separate from the MIT-licensed code.

## Data and limits

- **Tool**: `progress_bubble(phase, message, next?, reply?)` with `phase` in `working` / `waiting` / `done` / `error`. The assistant fills brief user-facing Chinese text, never hidden reasoning.
- **Local only**: native prefs (position, collapsed state, usage panel state, companion visibility) live in `%LOCALAPPDATA%\dsh-computer-bubble\overlay-prefs.json`; the in-page fallback uses browser localStorage. No telemetry or third-party uploads.
- **Usage scope**: token counts come from provider `usage` recorded in the current session log. They cover the conversation for the current bubble only; subagents, scheduled tasks and other sessions are not merged. Cache read/write and reasoning are reported separately and not double-counted. No monetary conversion.
- **Balance scope**: uses DSH's existing account service; it does not read API keys or call third-party balance APIs. Missing login/service failures are reported honestly; the last successful balance is kept and marked stale. Refreshes happen after a round, after more than 60 seconds visible, or when you click refresh.
- **Known boundaries**: the native window needs Windows + PowerShell/WPF; the in-page fallback is not always-on-top and has no companion slot. Companion motion uses transforms of a single illustration, not independently blinking eyes or gaze tracking. Progress state restarts when DSH restarts; usage history is restored from the session log with the latest 12 rounds kept. Disabling the plugin removes the bubble, automatic prompts and the `progress_bubble` tool.

## Development

```powershell
node --check index.js
node --check client.js
node tests/host.test.mjs
```

The host test uses Node assertions and a mocked DSH context; it does not require a live account. The Windows native window is verified on a local desktop; this public repository does not depend on any private screenshots or character artwork.

## License and credits

- Code: [MIT License](LICENSE), © 2026 `dsh-computer-bubble contributors`.
- No character artwork is included; the optional companion slot is only a local replacement point.
- Thanks to DeepSeek Harness for its plugin and UI extension interfaces.

[中文说明](README.md)
