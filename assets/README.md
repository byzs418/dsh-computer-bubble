# Optional companion artwork slot

No character artwork is bundled in this repository. The Windows native bubble works normally without it: when both files below are missing, the companion and its **隐藏 / 显示** button are simply absent.

To add your own companion, put two transparent PNGs in this folder:

- `whale-girl-peek.png` — the peeking head and two hands. The current layout is tuned for a roughly **1642 : 1449** transparent image, with the bottom edge resting on the bubble. The image is shown about 150 DIP wide.
- `whale-girl-tail.png` — the tail tip that peeks from behind the right edge. Current tail slot is about **352 : 236** and shown about 32 DIP wide.

Then reload the plugin (or restart DSH). If the companion is hidden, click **显示** in the "操作进度" title row to bring her back.

Use artwork you have the right to redistribute. Any illustration you add locally is separate from the MIT-licensed code and is not part of this repository. `.gitignore` ignores PNG/WebP files in this folder by default so personal artwork is not committed accidentally.
