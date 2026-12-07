# 0008 — Notification Retry Is Led by Notification Status

Date: 2026-12-07
Status: Accepted

## Context

`sendNotification` created a `WAIT` Notification when every notification queue
was overloaded, but WAIT had no OutBox row. The consumer acked processing
errors and left rows `PENDING/PROCESSING`; nothing wrote `FAILED`. There was no
process to drain the backlog, so a WAIT or crashed delivery stayed forever.

## Decision

- `Notification` is the retry aggregate. The cron scans `Notification` status
  `WAIT/FAILED` (`INTERNAL_NOTIFICATION` only), oldest first.
- `OutBox` is the per-Notification delivery slot, unique per
  `(referenceId, typeEvent)`. The retry path creates it lazily for old WAIT
  rows and reuses it on every retry.
- Before publishing, claim in one transaction: OutBox `PROCESSING`,
  Notification `PENDING`, `attempts++`. Publish only after the claim so a fast
  consumer cannot see a non-`PROCESSING` gate.
- `attempts` / `lastError` live on Notification. Retry stops at
  `NOTIFICATION_RETRY_MAX_ATTEMPTS` (10).
- A 30s cron (`NotificationRetryCron`) gates on
  `LoadBalancerService.areAllQueuesOverloaded()`, takes a Redis lock, and
  processes at most 100 candidates. `retryCore` gives one short in-tick
  re-attempt; the tick is the primary retry.
- OutBox `PROCESSING` older than 5 minutes is re-claimed because a message can
  be lost after publish.
- Consumer/publish failures mark both rows `FAILED`; the consumer still acks
  (no DLQ yet).

## Consequences

- Delivery is at-least-once; the existing OutBox `PROCESSING → DONE` gate keeps
  duplicates idempotent.
- Old WAIT notifications need no backfill: the cron creates their missing
  OutBox.
- After 10 attempts a FAILED notification is terminal for the cron; it remains
  visible through the API for manual inspection.
- `OUTBOX_STATUS.WAITING` is reserved for a future eager enqueue path; the
  current retry path creates the slot directly as `PROCESSING`.

## Considered Options

- **OutBox as retry trigger**: requires backfilling old WAIT notifications and
  makes the ledger, not the Notification, the source of truth.
- **Drop OutBox**: loses the consumer idempotency gate and changes the consumer
  contract.
- **In-memory retry only**: `retryCore` cannot bound retries across 30s ticks; a
  persistent `attempts` counter is required.
