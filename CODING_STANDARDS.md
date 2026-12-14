# Vela Coding Standards (Reviewer Agent Guide)
**Version:** 1.0 (2026-11-14)

This document specifies reviewer-enforced coding standards for pull requests and code modifications in Vela. Mechanical syntax and style rules are handled automatically by linters (Ruff and ESLint); this file is reserved strictly for non-mechanical architectural and behavioural judgement calls.

---

## 1. Async Cancellation & Lifecycle Hygiene

- **Synchronous Cancellation Flags**: Any async class or hook exposing `cancel()` / `abort()` that guards in-flight initialization or work must set a boolean flag (`this.cancelRequested = true` / `cancelInProgress = true`) **synchronously at the start of the method**, before its first `await`. Do not rely on awaited promises to check cancellation, as microtask FIFO ordering allows new async operations to start before older cleanup handlers resume.
  ```typescript
  // CORRECT: synchronous flag set before any microtask boundary
  async cancel() {
    this.cancelRequested = true;
    if (this.initPromise) {
      await this.initPromise.catch(() => {});
    }
  }
  // ANTI-PATTERN: awaiting before setting flag lets pending ticks race
  async cancel() {
    await this.cleanupAsync(); // race condition: in-flight worker proceeds
    this.isCancelled = true;
  }
  ```
- **Fail-Safe Cleanup in `finally`**: Cleanup operations inside `finally` blocks must wrap `await` calls in explicit `try / catch` blocks. Chaining `.catch()` directly on a promise in `finally` fails to catch synchronous exceptions and can swallow the original error or corrupt teardown.
- **State Reset on Init Rejections**: If an async runner or downloader asserts a re-entrancy guard (e.g. `if (this.isDownloading) return;`), it must guarantee the flag is reset on every initialization rejection or failure branch; otherwise all subsequent retries remain permanently bricked.

---

## 2. Streaming State & UI Store Isolation

- **Divert-Aware Token Buffering**: High-frequency streaming tokens must be routed to an ephemeral UI store (`useActiveStreamStore`) rather than directly appending to the persisted conversation history store (`useChatStore`). Writing tokens directly to persisted stores on every token causes $O(N^2)$ React tree reconciliations and UI jank.
- **Finalization & Flush Folding**: Stream finalization must fold all buffered tokens into the persistent message store via a single sanitizing and debounce-clearing commit (`updateLastMessageContent`), ensuring cross-thread background streams do not wipe active overlays or orphan placeholder turns.
- **Non-Swallowed Stream Errors**: Background runners and stream controllers must never swallow non-abort errors; fire-and-forget call sites must cleanly catch or route errors to user-facing diagnostic banners.

---

## 3. Evaluation Seams & Fail-Closed Safety

- **Fail-Closed Execution**: Evaluation pipelines (`VELA_EVAL_MODE=1` or `eval-thread-*`) must never execute destructive production actions (e.g., sending emails, deleting events, running physical ADB shell commands, or inserting into production database tables).
- **Honest Provenance Disclosure**: Offline evaluations and heuristic fallbacks must explicitly disclose their evaluation mode (e.g. `evaluation_mode="heuristic"` or `provider="mock"`). A test run must never mask an unreached or missing live provider as a fake green live pass.

---

## 4. Mobile Hardware & Native Bridge Boundaries

- **Physical Device Safety Policy**: Physical ADB-connected devices are personal hardware. Automated test harnesses must enforce explicit serial checks to reject physical devices and require emulator environments.
- **C++ / JNI String Boundary Guards**: JNI native modules must guard against null pointers (`GetStringUTFChars`, `ReleaseStringUTFChars`) to avoid `SIGABRT` crashes under Android CheckJNI. Empty optional string parameters must collapse to `"[]"` or empty tokens rather than null pointers.

---

## 5. Discriminated Union Micro-Reducer Pattern & State Receipts

- **Explicit Phase Unions over Boolean Flags**: Stateful client stores and lifecycle controllers must model mutually exclusive phases as TypeScript discriminated unions (`TaskPhase`, `SafetyTask`) or enums (`StreamPhase`) driven by pure micro-reducers with `never` exhaustiveness checks and fail-closed illegal-transition handling. Never represent mutually exclusive states with independent booleans (`isRunning`, `isPaused`, `awaitingApproval`) that can enter impossible combinations.
- **Python State Guards (`str, Enum` + `VALID_TRANSITIONS`)**: Backend stateful coordinators (`ActiveStreamTurn` with `TurnPhase`, `MailboxEntry` with `MailboxState`) must enforce an explicit `VALID_TRANSITIONS` table and raise `ValueError` on illegal transitions, with idempotent `persist_once` / `release_once` guards that still await in-flight work.
- **Zero-Dependency & Streaming Fast-Path Preservation**: Do not add third-party statechart libraries (XState, Robot3, Immer) to the client bundle, and never model per-token streaming chunks as state transitions—keep token chunks in the 100ms throttle buffer and `useActiveStreamStore`.
- **Serializable Store State & Resolver Isolation**: Zustand stores must hold only JSON-serializable data. Promise `resolve` callbacks and `setTimeout` handles belong in module-scoped registries keyed by `taskId` with explicit timeout tokens (`useSafetyStore`).
- **Telemetry-Only `state_receipt` Emission**: Machine-readable `state_receipt` events belong in structured logs (`backend/agent/main.py`) and bounded client telemetry (`useSafetyStore`), never in the public SSE wire protocol.
