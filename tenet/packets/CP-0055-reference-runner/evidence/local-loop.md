# CP-0055 local loop evidence

## Method

Both scenarios used a real Git checkout and a real local bare `origin`. The
runner created the work branch and draft PR-equivalent receipt, stopped at the
approval request, released its lease, resumed after approval, ran the selected
adapter, committed and pushed the result, emitted `run.started` and `run.ended`,
marked the PR-equivalent receipt ready, and stopped with a released reservation.

The core and forge were deterministic contract fakes at the CP-0020 and forge
boundaries. This proves runner behavior and real Git/process behavior, but it is
not proof of public-host sandbox isolation, branch protection, hosted CI, or a
live public pull-request API.

## Command adapter

- Platform: Windows, Node 24.22.1.
- Branch: `tenet/cp-e2e-command-careful`.
- Pushed commit: `8381565df3a00dafd39624be85305853b2bc300e`.
- Reservation attempts: 1 at approval, 2 after resume.
- Run records: 2 (`run.started`, `run.ended`).
- Transcript SHA-256: `86e59cba146767b4d018ca893562d94e5d46ba7c3397e621f98e297bc5f3fe3f`.
- Result: pass.

## Copilot CLI adapter

- Host: Copilot CLI 1.0.126.
- Platform: Windows, Node 24.22.1.
- Candidate qualification: `copilot-cli-1.0.126-win32.json`.
- Branch: `tenet/cp-e2e-copilot-careful`.
- Pushed commit: `b5e04c6da071e2fc232da3674c4608cd3b0535a3`.
- Reservation attempts: 1 at approval, 2 after resume.
- Run records: 2 (`run.started`, `run.ended`).
- Transcript SHA-256: `ecad57a8ba66a4c4e7f8e6e18789de8e4d27d10ec8c6cf3ca8f8bf89ccbdc365`.
- Result: pass.

## Real-sandbox gaps

- Hosted forge PR creation and readiness transitions.
- Hosted branch protection and required checks.
- Public sandbox network and filesystem policy enforcement.
- macOS and Linux named-host qualification.
