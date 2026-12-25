---
id: L-0068
kind: decision
date: 2026-12-25
packet: null
title: "Owner decision of 2026-12-25: the setup that init writes for Python projects"
---
# L-0068 · The setup that `init` writes for Python projects

## Context

Rehearsals on invented Python projects found that the test check `init` writes can fail because pytest is not installed, or is installed where the check does not look:

- `pip install -e ".[test]"` only warns when `pyproject.toml` declares no `test` extra;
- `uv sync` installs into the project's own `.venv`, which `python -m pytest` does not use.

## Decision

At about 00:30 on 2026-12-25 the Owner answered "Approve both rows" for release in 0.4.7. In tech-spec/ci.md, section 2:

1. `uv.lock`: `pip install uv && uv sync --all-extras --all-groups`, and a synthesized pytest command starts with `uv run --no-sync`.
2. `pyproject.toml` without a `test` extra: `pip install -e . pytest`. With a `test` extra nothing changes.

Not decided here: the tag and publishing.

## Evidence

The Owner gave the answer in chat; it is recorded here as relayed by the coordinating session.
