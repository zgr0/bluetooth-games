---
description: Parse BTGAME_METRIC lines from both attached devices via adb
allowed-tools: Bash(npm run bench:*), Bash(adb devices:*)
argument-hint: "[--file <saved-logcat.txt>]"
---

Run `npm run bench -- $ARGUMENTS` and report the result per device.

For each device give: sample count, latest rtt_p50 / rtt_p95 / rtt_p99, worst
p99 seen, jitter, max send-queue depth, rollbacks and tick.

Rules:
- Never compute or report an average RTT. p99 is what ruins a match.
- Call out any device whose worst p99 is far above its p95, and any send-queue
  depth above 1 — the coalescer must replace, never append (CLAUDE.md →
  Network timing).
- If adb is missing or no device is attached, say so and stop. Do not guess at
  radio behaviour you cannot observe from this machine.
