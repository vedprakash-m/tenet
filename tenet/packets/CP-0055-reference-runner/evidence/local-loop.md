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
- Pushed commit: `8704a506bb9369490cbf0ebfdd50ed457d14e2c4`.
- Reservation attempts: 1 at approval, 2 after resume.
- Run records: 2 (`run.started`, `run.ended`).
- Transcript SHA-256: `afd5478a981dfdafc8a79a0790f6f18810010453ed54d659d021d1d70af6db9e`.
- Result: pass.

## Copilot CLI adapter

- Host: Copilot CLI 1.0.126.
- Platform: Windows, Node 24.22.1.
- Candidate qualification: `copilot-cli-1.0.126-win32.json`.
- Branch: `tenet/cp-e2e-copilot-careful`.
- Pushed commit: `f4394c8d40877d83871e86359c2d379b4e355147`.
- Reservation attempts: 1 at approval, 2 after resume.
- Run records: 2 (`run.started`, `run.ended`).
- Transcript SHA-256: `1e22bb1f84962498b9e2ffb396d8e6d65610fdef2c8134f165b2870308581bc9`.
- Result: pass.

## Real-sandbox gaps

- Hosted forge PR creation and readiness transitions.
- Hosted branch protection and required checks.
- Public sandbox network and filesystem policy enforcement.
- macOS and Linux named-host qualification.
