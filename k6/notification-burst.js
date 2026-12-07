import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Gauge, Trend } from 'k6/metrics';

// One VU submits one batch containing ALL notifications in parallel.
// No pacing, no 200-request window, no client-side POST retries.
// batch AND batchPerHost must equal TOTAL; otherwise k6 queues requests.
// Actual concurrency still depends on the client, OS, network and server.
//
// Run (app and notification consumers must already be running):
//   export K6_LOADTEST_KEY="$(sed -n 's/^LOADTEST_BYPASS_KEY=//p' .env.development)"
//   k6 run --include-system-env-vars k6/notification-burst.js
//
// Env:
//   K6_TOTAL                 default 20000
//   K6_BASE_URL              default http://localhost:4000
//   K6_ADMIN_EMAIL           default admin@test.local
//   K6_ADMIN_PASSWORD        default Test1234
//   K6_RECEIVERS             comma-separated receiverIds; default 5 seed users
//   K6_RUN_ID                default generated once in setup(); must be fresh
//   K6_REQUEST_TIMEOUT_MS    default 120000 (each burst request)
//   K6_VERIFY_TIMEOUT_MS     default 600000 (after the batch returns)
//   K6_VERIFY_POLL_S         default 1
//
// Timing starts immediately before http.batch(), excluding setup/payload prep.
// Completion is OBSERVED via the API, with polling/request overhead, not a
// per-message latency measurement. API verification checks SENT only; see
// notification-burst.md for independent OutBox and RabbitMQ checks.

function positiveNumber(name, fallback, integer = false) {
  const value = Number(__ENV[name] === undefined ? fallback : __ENV[name]);
  if (
    !Number.isFinite(value) ||
    value <= 0 ||
    (integer && !Number.isSafeInteger(value))
  ) {
    throw new Error(
      `${name} must be a positive ${integer ? 'integer' : 'number'}`,
    );
  }
  return value;
}

const BASE_URL = (__ENV.K6_BASE_URL || 'http://localhost:4000').replace(
  /\/+$/,
  '',
);
const TOTAL = positiveNumber('K6_TOTAL', 20_000, true);
const REQUEST_TIMEOUT_MS = positiveNumber(
  'K6_REQUEST_TIMEOUT_MS',
  120_000,
  true,
);
const VERIFY_TIMEOUT_MS = positiveNumber('K6_VERIFY_TIMEOUT_MS', 600_000, true);
const VERIFY_POLL_S = positiveNumber('K6_VERIFY_POLL_S', 1);
const LOADTEST_KEY = __ENV.K6_LOADTEST_KEY || '';
const ADMIN_EMAIL = __ENV.K6_ADMIN_EMAIL || 'admin@test.local';
const ADMIN_PASSWORD = __ENV.K6_ADMIN_PASSWORD || 'Test1234';
const RECEIVERS = (
  __ENV.K6_RECEIVERS ||
  'user01@test.local,user02@test.local,user03@test.local,user04@test.local,user05@test.local'
)
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

if (!LOADTEST_KEY) {
  throw new Error(
    'Missing K6_LOADTEST_KEY. Set it to LOADTEST_BYPASS_KEY and use ' +
      '--include-system-env-vars (or -e). The bypass is for non-production only.',
  );
}
if (!RECEIVERS.length) {
  throw new Error('K6_RECEIVERS must contain at least one receiverId');
}
// Environment options override script options. Do not silently run a capped
// test if the caller has exported these native k6 settings previously.
for (const name of ['K6_BATCH', 'K6_BATCH_PER_HOST']) {
  if (__ENV[name] !== undefined && Number(__ENV[name]) !== TOTAL) {
    throw new Error(`Unset ${name}, or set it to K6_TOTAL (${TOTAL})`);
  }
}
if (__ENV.K6_RPS !== undefined && Number(__ENV.K6_RPS) !== 0) {
  throw new Error('Unset K6_RPS: this test must not be rate-limited');
}

const attempted = new Counter('notification_attempted_total');
const created = new Counter('notification_created_total');
const rateLimited = new Counter('notification_rate_limited');
const serverErrors = new Counter('notification_server_errors');
const transportErrors = new Counter('notification_transport_errors');
const sentVerified = new Counter('notification_sent_verified');
const sentCount = new Gauge('notification_sent');
const postDuration = new Trend('notification_post_duration', true);
const burstDuration = new Trend('notification_burst_duration', true);
const drainDuration = new Trend('notification_drain_duration', true);
const endToEndDuration = new Trend('notification_end_to_end_duration', true);
const acceptanceRps = new Gauge('notification_acceptance_rps');
const endToEndRps = new Gauge('notification_end_to_end_rps');

export const options = {
  scenarios: {
    burst: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: `${Math.ceil((REQUEST_TIMEOUT_MS + VERIFY_TIMEOUT_MS) / 1000) + 120}s`,
      gracefulStop: '0s',
    },
  },
  batch: TOTAL,
  batchPerHost: TOTAL,
  rps: 0,
  setupTimeout: '60s',
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(95)', 'p(99)'],
  thresholds: {
    'http_req_failed{phase:burst}': ['rate==0'],
    checks: ['rate==1'],
    notification_attempted_total: [`count==${TOTAL}`],
    notification_created_total: [`count==${TOTAL}`],
    notification_rate_limited: ['count==0'],
    notification_server_errors: ['count==0'],
    notification_transport_errors: ['count==0'],
    // A timeout or an exception must fail even if every POST returned 201.
    notification_sent_verified: ['count==1'],
  },
};

function headers(token) {
  return {
    'Content-Type': 'application/json',
    'x-loadtest-key': LOADTEST_KEY,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function login() {
  const res = http.post(
    `${BASE_URL}/v1/auth/login`,
    JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    {
      headers: headers(),
      timeout: '10s',
      responseType: 'none',
      tags: { name: 'auth_login', phase: 'auth' },
    },
  );
  if (res.status !== 200) {
    throw new Error(`Admin login failed: HTTP ${res.status}`);
  }
  const token = res.cookies.accessToken?.[0]?.value;
  if (!token) {
    throw new Error('Admin login did not return an accessToken cookie');
  }
  return token;
}

function findCount(data, status, timeoutMs = 10_000) {
  const request = () =>
    http.post(
      `${BASE_URL}/v1/notification/find`,
      JSON.stringify({
        page: 1,
        limit: 1,
        search: `[${data.runId}]`,
        typeEvent: 'INTERNAL_NOTIFICATION',
        ...(status ? { status } : {}),
      }),
      {
        headers: headers(data.token),
        timeout: timeoutMs,
        responseType: 'text',
        tags: { name: `verify_${status || 'ALL'}`, phase: 'verify' },
      },
    );

  let res = request();
  // Long WAIT/retry drains can outlive the original access token.
  if (res.status === 401) {
    data.token = login();
    res = request();
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`find ${status || 'ALL'} failed: HTTP ${res.status}`);
  }
  let count;
  try {
    count = res.json().data.total;
  } catch {
    throw new Error(
      `find ${status || 'ALL'} returned an invalid response body`,
    );
  }
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`find ${status || 'ALL'} returned an invalid total`);
  }
  return count;
}

function snapshot(data) {
  const counts = {};
  for (const status of [undefined, 'WAIT', 'PENDING', 'SENT', 'FAILED']) {
    try {
      counts[status || 'ALL'] = findCount(data, status);
    } catch (error) {
      counts[status || 'ALL'] = error.message;
    }
  }
  return counts;
}

export function setup() {
  for (const metric of [
    attempted,
    created,
    rateLimited,
    serverErrors,
    transportErrors,
    sentVerified,
  ]) {
    metric.add(0);
  }
  sentCount.add(0);

  const health = http.get(`${BASE_URL}/health`, {
    headers: headers(),
    timeout: '5s',
    responseType: 'none',
    tags: { name: 'setup_health', phase: 'setup' },
  });
  if (health.status !== 200) {
    throw new Error(
      `Health check failed: HTTP ${health.status} at ${BASE_URL}`,
    );
  }

  const runId =
    __ENV.K6_RUN_ID ||
    `notif-burst-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (runId.length > 98 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(runId)) {
    throw new Error(
      'K6_RUN_ID must be 1-98 letters, digits, dots, dashes or underscores',
    );
  }
  const data = { token: login(), runId };
  if (findCount(data) !== 0) {
    throw new Error(`runId ${runId} already exists; choose a fresh K6_RUN_ID`);
  }

  console.log(
    `[setup] runId=${runId} total=${TOTAL} batch=${TOTAL} batchPerHost=${TOTAL}; ` +
      'one VU dispatches the entire batch, no pacing',
  );
  console.warn(
    '[setup] This burst may exhaust client/server connections. HTTP 201 is ' +
      'admission only. WAIT rows may take much longer to drain via the retry cron.',
  );
  return data;
}

export default function (data) {
  const params = {
    headers: headers(data.token),
    timeout: REQUEST_TIMEOUT_MS,
    responseType: 'none',
    tags: { name: 'POST /v1/notification', phase: 'burst' },
  };
  let requests = Array.from({ length: TOTAL }, (_, seq) => ({
    method: 'POST',
    url: `${BASE_URL}/v1/notification`,
    body: JSON.stringify({
      content: `[${data.runId}] notification ${seq + 1}/${TOTAL}`,
      typeEvent: 'INTERNAL_NOTIFICATION',
      receiverId: RECEIVERS[seq % RECEIVERS.length],
    }),
    params,
  }));

  const startedAt = Date.now();
  let responses = http.batch(requests);
  const submittedAt = Date.now();
  const submittedMs = submittedAt - startedAt;
  burstDuration.add(submittedMs);
  attempted.add(responses.length);

  let accepted = 0;
  const statuses = {};
  for (const res of responses) {
    statuses[res.status] = (statuses[res.status] || 0) + 1;
    if (res.status === 201) accepted += 1;
    if (res.status === 429) rateLimited.add(1);
    if (res.status >= 500) serverErrors.add(1);
    if (res.status === 0) transportErrors.add(1);
    postDuration.add(res.timings.duration);
    check(res, {
      'notification admitted (201)': (value) => value.status === 201,
    });
  }
  created.add(accepted);
  acceptanceRps.add((accepted * 1000) / Math.max(submittedMs, 1));
  // Do not retain a 20k response/request array throughout a long retry drain.
  requests = null;
  responses = null;

  console.log(
    `[burst] runId=${data.runId} HTTP_201=${accepted}/${TOTAL} ` +
      `submit_s=${(submittedMs / 1000).toFixed(3)} ` +
      `accepted_per_s=${((accepted * 1000) / Math.max(submittedMs, 1)).toFixed(2)} ` +
      `statuses=${JSON.stringify(statuses)}`,
  );
  if (accepted !== TOTAL) {
    console.warn(
      '[burst] Some POSTs failed; no POSTs will be retried by this script. ' +
        'The run will fail thresholds even if delivery later recovers.',
    );
  }

  const deadline = submittedAt + VERIFY_TIMEOUT_MS;
  let lastLogAt = 0;
  while (Date.now() < deadline) {
    let sent;
    try {
      sent = findCount(
        data,
        'SENT',
        Math.max(1, Math.min(10_000, deadline - Date.now())),
      );
    } catch (error) {
      console.warn(`[verify] ${error.message}`);
    }
    if (sent !== undefined) {
      sentCount.add(sent);
      if (Date.now() - lastLogAt >= 10_000 || sent >= TOTAL) {
        console.log(`[verify] SENT ${sent}/${TOTAL} (runId=${data.runId})`);
        lastLogAt = Date.now();
      }
      if (sent > TOTAL) {
        throw new Error(`Unexpected extra SENT rows for runId ${data.runId}`);
      }
      if (sent === TOTAL) {
        // Also reject extra WAIT/PENDING/FAILED rows with the same marker.
        if (findCount(data) !== TOTAL) {
          throw new Error(`Unexpected total row count for runId ${data.runId}`);
        }
        const completedAt = Date.now();
        const elapsedMs = completedAt - startedAt;
        drainDuration.add(completedAt - submittedAt);
        endToEndDuration.add(elapsedMs);
        endToEndRps.add((TOTAL * 1000) / Math.max(elapsedMs, 1));
        sentVerified.add(1);
        console.log(
          `[complete] SENT=${TOTAL}/${TOTAL} ` +
            `submit_s=${(submittedMs / 1000).toFixed(3)} ` +
            `drain_s=${((completedAt - submittedAt) / 1000).toFixed(3)} ` +
            `end_to_end_s=${(elapsedMs / 1000).toFixed(3)} ` +
            `end_to_end_per_s=${((TOTAL * 1000) / Math.max(elapsedMs, 1)).toFixed(2)} ` +
            `(observed via API, poll=${VERIFY_POLL_S}s)`,
        );
        return;
      }
    }
    sleep(Math.min(VERIFY_POLL_S, Math.max(0, deadline - Date.now()) / 1000));
  }

  throw new Error(
    `Delivery verification timed out after ${VERIFY_TIMEOUT_MS / 1000}s; ` +
      `runId=${data.runId}, counts=${JSON.stringify(snapshot(data))}. ` +
      'No successful end-to-end throughput is reported for an incomplete run.',
  );
}
