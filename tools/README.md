# tools

Helpers for working on D-Harness. Nothing here is part of the app, and CI ignores changes under `tools/`.

## dharness-recon.js

A paste-in browser console recorder for chat.deepseek.com. It records how the page is built and how it behaves (DOM structure, send/stop button states, reply streams, network shapes, layout, themes, errors) until you press **Stop & download**, then saves one JSON file.

1. Open chat.deepseek.com in Chrome, open the console, paste the whole file and press Enter.
2. A small dot appears at the screen edge. Tap it to open the bar; drag it to move it.
3. Use the **⋯** marks ("sent a message", "reply with tool call", ...) while you work, then press **Stop & download**.

Privacy: by default only structure is recorded (text becomes a length, request/response values are not stored, tokens and cookies are masked). The **⋯** panel has switches to include message text or bodies. Nothing leaves the page.
