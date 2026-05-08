---
description: "Project-wide Copilot instructions: ensure test impact is assessed after changes"
---

When updating this project:
- After any code change, assess whether external behavior changed (API shape, UI flow, request/response fields, auth, DB schema).
- If behavior changed, update or add automated tests (API and/or E2E) in the same PR.
- If behavior did not change, explicitly state why test updates are not needed.
- For new features or flows, add coverage for the happy path and at least one failure/edge case.
- Prefer small, focused tests; avoid duplicating coverage across API and E2E unless it adds value.
