# Notification burst: one batch of 20,000 requests

This is separate from the paced `notification-bulk.js` test. It sends all
requests in a single parallel batch, with **no 50 req/s pacing and no
200-request concurrency window**. Both `batch` and `batchPerHost` equal
`K6_TOTAL`.

One VU dispatches the batch; it does **not** send the requests sequentially.
The k6 summary will show **one iteration**, not 20,000. Use
`notification_attempted_total` and `notification_created_total` for request
counts. The OS, network and server can still constrain actual concurrency;
requests cannot literally arrive at the exact same instant.

## Run

Start the app with `pnpm dev` and wait for the notification consumers to
subscribe. Then, from the repository root:

```bash
export K6_LOADTEST_KEY="$(sed -n 's/^LOADTEST_BYPASS_KEY=//p' .env.development)"
export K6_RUN_ID="notif-burst-$(date +%s%3N)"

k6 run --include-system-env-vars k6/notification-burst.js
```

The run creates real development data and does not delete existing rows.
Use a new run ID every time. The script rejects an existing run ID before
submitting anything. The load-test throttle bypass must be enabled on the
non-production server.

Do not add `--rps`, `--batch`, `--batch-per-host`, `--vus` or `--iterations`
overrides. Unset any previously exported `K6_RPS`, `K6_BATCH` or
`K6_BATCH_PER_HOST` limits.

Check the open-file limit in the terminal that runs k6:

```bash
ulimit -Sn
ulimit -Hn
```

A 20k-connection burst needs headroom above 20k descriptors on both client
and server. Connection refusal, timeout, port exhaustion or `too many open
files` means the result includes those limits; it is not a pure measurement
of notification consumer speed. A load generator on a separate machine gives
cleaner results than sharing CPU/RAM with the app and infrastructure.

## What the output means

- `notification_created_total`: POST responses with HTTP **201**, including
  notifications initially admitted as `WAIT` or `PENDING`. Not a SENT count.
- `notification_post_duration`: latency of burst POST requests only; excludes
  login, preflight and verification requests.
- `submit_s` / `notification_burst_duration`: time for the batch to return all
  responses, excluding login and payload preparation.
- `drain_s` / `notification_drain_duration`: additional time after the batch
  returns until the API verification observes all rows SENT.
- `end_to_end_s` / `notification_end_to_end_duration`: burst start to observed
  completion. Includes submission and subsequent verification overhead.
- `notification_acceptance_rps`: HTTP 201 count / batch duration.
- `notification_end_to_end_rps`: total / observed end-to-end duration. Only
  recorded when all notifications reach SENT.

The script polls every second by default. Completion times are observed
upper bounds, not exact per-notification delivery latency. It fails if any
POST is not 201, even if the database later recovers all deliveries. It does
not retry POSTs because that could create duplicates. A timeout prints
`ALL/WAIT/PENDING/SENT/FAILED` counts and fails the completion threshold.

There is intentionally no arbitrary latency SLO copied from the paced test:
this test measures burst timing rather than requiring p95 < 1 second.

## WAIT/retry can make completion slow

The current retry cron runs every 30 seconds and handles at most 100
notifications per tick. If most of the burst lands in WAIT, draining 20k
could take roughly 100 minutes or longer. The default verification timeout
is **10 minutes after submission**, so a large backlog can time out while
the app continues processing it.

To allow a two-hour verification window:

```bash
export K6_VERIFY_TIMEOUT_MS=7200000
```

The script logs in again if verification receives 401 during a long drain.
`K6_REQUEST_TIMEOUT_MS` separately controls each burst request's timeout
(default 120000 ms). `K6_VERIFY_POLL_S` controls polling (default 1 second).
`K6_TOTAL` changes the batch size; `K6_RATE` is not used. Leave native k6
VU/iteration options unset: this script uses one VU and one iteration to
dispatch and verify the entire batch.

## Independently verify OutBox and RabbitMQ

The API exposes Notification counts, not OutBox counts or queue state.
Therefore the script's completion check is **SENT verification only**.
Afterward, in the same terminal with `K6_RUN_ID` still exported, check the
database independently:

```bash
docker exec -i order-cinema-db psql -X -v ON_ERROR_STOP=1 \
  -U postgres -d order_cinema_db -v run_id="$K6_RUN_ID" <<'SQL'
WITH run AS (
  SELECT * FROM "Notification"
  WHERE "typeEvent" = 'INTERNAL_NOTIFICATION'
    AND left(content, length(:'run_id') + 3) = '[' || :'run_id' || '] '
)
SELECT n.status AS notification_status, o.status AS outbox_status, count(*)
FROM run n
LEFT JOIN "OutBox" o
  ON o."referenceId" = n.id AND o."typeEvent" = n."typeEvent"
GROUP BY n.status, o.status
ORDER BY n.status, o.status;
SQL

docker exec order-cinema-rabbitmq rabbitmqctl list_queues \
  name consumers messages_ready messages_unacknowledged
```

Expect 20,000 rows in `SENT / DONE` and zero ready/unacknowledged messages in
`notification.0`, `notification.1` and `notification.2`. Queue counts are
global, not scoped to the run; other traffic can keep them nonzero.
