# AI Guide

This document is a tool-agnostic guide for any AI assistant working on this repository.

## Change and Test Policy

- After any code change, assess whether external behavior changed (API shape, UI flow, request/response fields, auth, DB schema).
- If behavior changed, update or add automated tests (API and/or E2E) in the same change.
- If behavior did not change, explicitly state why test updates are not needed.
- For new features or flows, add coverage for the happy path and at least one failure/edge case.
- Prefer small, focused tests; avoid duplicating coverage across API and E2E unless it adds value.

## Testing Tooling

- API tests: Vitest + Supertest (see tests/api/).
- E2E tests: Playwright (see tests/e2e/).

## How to Use This Guide

- Always include this file in the AI context before asking for changes.
- Keep this guide updated as project workflows evolve.
