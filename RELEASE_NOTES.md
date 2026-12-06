# D-Harness 1.43.0

Only the tool call is hidden; what the model says around it stays visible.

## New
- Write blocks: the model saves a file by sending `@@ write <path>` and the raw content; it shows as a live "Writing …" line, then a tool chip

## Changed
- The model is told to send only the call; any words it still adds show as a muted thinking note
- Text before a call now stays on screen, with the tool chip under it
- A call that is still being written is hidden as soon as it is the last thing in the reply

## Install
Releases are signed with one key. If an older build was signed differently, uninstall it first.
