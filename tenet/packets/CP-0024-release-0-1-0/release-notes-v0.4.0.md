# Tenet 0.4.0

- The core CLI adds work commands and host bindings for creating, assigning, and recording governed changes.
- The reference runner coordinates a change through the command, Claude Code, or Copilot CLI adapters. The runner depends on exactly `@vedprakash-m/tenet@0.4.0`.
- The quick start covers new and existing repositories. The release workflow builds and tests the same core and runner tarballs together on Linux, macOS, and Windows.
- Kit integrity now covers each file's exact bytes. Tenet writes Git attributes that preserve vendored kit line endings across checkouts.

**Pending real-sandbox observation.** The real-sandbox careful-lane proof for CP-0055, CP-0013, and CP-0024 is pending under L-0061 decision 4. It requires the public synthetic sandbox, pull requests opened by a `bots[]` identity, and hosts run by the Owner. The remaining 0.4.0 release gates still apply. [L-0061 decision 4](https://github.com/vedprakash-m/tenet/blob/main/tenet/ledger/L-0061-owner-decisions-2026-12-13.md)
