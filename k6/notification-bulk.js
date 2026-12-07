import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter, Rate } from 'k6/metrics';

// Full normal notification flow (dev only):
//   POST /v1/notification
//     -> Notification (PENDING) + OutBox (PROCESSING) in one transaction
//     -> RabbitMQ notification.{0,1,2}
//     -> NotificationConsumer marks OutBox DONE + Notification SENT
//
// Paced by constant-arrival-rate so the consumer can keep up and the run
// produces ~20k SENT notifications instead of queue-overload WAIT rows.
// This intentionally does NOT exercise the retry cron; use burst mode later
// for that.
//
// Run (k6 does not expose shell env to __ENV by default):
//   export K6_LOADTEST_KEY="$(sed -n 's/^LOADTEST_BYPASS_KEY=//p' .env.development)"
//   k6 run --include-system-env-vars k6/notification-bulk.js
//
// Optional env (same flag):
//   K6_BASE_URL            default http://localhost:4000
//   K6_TOTAL               default 20000
//   K6_RATE                default 50 (iterations/second)
//   K6_ADMIN_EMAIL         default admin@test.local
//   K6_ADMIN_PASSWORD      default Test1234
//   K6_RECEIVERS           comma-separated receiverIds
//                          default user01..user05@test.local
//   K6_VERIFY_TIMEOUT_MS   default 600000 (10 min)
//   K6_VERIFY_POLL_S       default 10
//   K6_RUN_ID              default generated once in setup()
//   K6_TAIL_S              default 2 (extra seconds to guarantee TOTAL)
//   K6_PRE_VUS / K6_MAX_VUS

const BASE_URL = (__ENV.K6_BASE_URL || 'http://localhost:4000').replace(
  /\/+$/,
  '',
);
const TOTAL = Number(__ENV.K6_TOTAL || 20_000);
const RATE = Number(__ENV.K6_RATE || 50);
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
const VERIFY_TIMEOUT_MS = Number(__ENV.K6_VERIFY_TIMEOUT_MS || 10 * 60 * 1000);
const VERIFY_POLL_S = Number(__ENV.K6_VERIFY_POLL_S || 10);
const ENV_RUN_ID = __ENV.K6_RUN_ID || '';
const TAIL_S = Number(__ENV.K6_TAIL_S || 2);
// Extra tail so a constant-arrival-rate run still reaches exactly TOTAL
// iterations when the scheduler misses the last few ticks at the duration
// boundary. Iterations with seq >= TOTAL are no-ops.
const DURATION_S = TOTAL / RATE + TAIL_S;
const PRE_VUS = Number(__ENV.K6_PRE_VUS || Math.max(10, Math.ceil(RATE / 2)));
const MAX_VUS = Number(__ENV.K6_MAX_VUS || Math.max(50, RATE * 2));
const TEARDOWN_TIMEOUT_S = Math.ceil(VERIFY_TIMEOUT_MS / 1000) + 120;

if (!LOADTEST_KEY) {
  throw new Error(
    'Missing K6_LOADTEST_KEY. Pass it with --include-system-env-vars (or -e) ' +
      'and set it to the server LOADTEST_BYPASS_KEY so the global 50 req/min ' +
      'throttle does not turn this run into a 429 test.',
  );
}
if (!Number.isInteger(TOTAL) || TOTAL <= 0) {
  throw new Error(`K6_TOTAL must be a positive integer, got ${TOTAL}`);
}
if (!Number.isInteger(RATE) || RATE <= 0) {
  throw new Error(`K6_RATE must be a positive integer, got ${RATE}`);
}
if (TOTAL % RATE !== 0) {
  throw new Error(
    `K6_TOTAL (${TOTAL}) must be divisible by K6_RATE (${RATE}) so the ` +
      'arrival-rate scenario produces exactly that many iterations',
  );
}
if (RECEIVERS.length === 0) {
  throw new Error('K6_RECEIVERS must contain at least one receiverId');
}
if (!Number.isFinite(TAIL_S) || TAIL_S < 0) {
  throw new Error(`K6_TAIL_S must be a non-negative number, got ${TAIL_S}`);
}

const created = new Rate('notification_created');
const createdTotal = new Counter('notification_created_total');
const rateLimited = new Counter('notification_rate_limited');
const serverErrors = new Counter('notification_server_errors');

export const options = {
  scenarios: {
    normal_flow: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: `${DURATION_S}s`,
      preAllocatedVUs: PRE_VUS,
      maxVUs: MAX_VUS,
      gracefulStop: '30s',
      tags: { scenario: 'normal_flow' },
    },
  },
  // The verify loop polls until every notification is SENT; k6's default
  // 60s teardown timeout is far too short for a queue drain.
  teardownTimeout: `${TEARDOWN_TIMEOUT_S}s`,
  thresholds: {
    http_req_failed: ['rate<0.001'],
    http_req_duration: ['p(95)<1000', 'p(99)<3000'],
    checks: ['rate>0.999'],
    dropped_iterations: ['count==0'],
    notification_created: ['rate>0.999'],
    notification_created_total: [`count==${TOTAL}`],
    notification_rate_limited: ['count==0'],
    notification_server_errors: ['count==0'],
  },
};

function extractCookie(res, name) {
  const raw = res.headers['Set-Cookie'] || res.headers['set-cookie'] || '';
  const match = new RegExp(`(?:^|,\\s*)${name}=([^;]+)`).exec(raw);
  return match ? match[1] : '';
}

function dataOf(res) {
  try {
    const body = res.json();
    return body && body.data !== undefined ? body.data : body;
  } catch {
    return null;
  }
}

export function setup() {
  const health = http.get(`${BASE_URL}/health`, {
    tags: { name: 'setup_health' },
  });
  if (health.status !== 200) {
    throw new Error(
      `Health check failed: HTTP ${health.status}. Is the app running at ${BASE_URL}?`,
    );
  }

  const login = http.post(
    `${BASE_URL}/v1/auth/login`,
    JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    {
      headers: {
        'Content-Type': 'application/json',
        'x-loadtest-key': LOADTEST_KEY,
      },
      tags: { name: 'setup_login' },
    },
  );
  if (login.status !== 200) {
    throw new Error(`Admin login failed: HTTP ${login.status} ${login.body}`);
  }

  const token = extractCookie(login, 'accessToken');
  if (!token) {
    throw new Error(
      'Admin login succeeded but the accessToken cookie was not found',
    );
  }

  // Init context runs once per VU, so a runId generated there would differ
  // between VUs. Setup runs once and is shared with every VU and teardown.
  const runId =
    ENV_RUN_ID ||
    `notif-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  console.log(
    `[setup] runId=${runId} total=${TOTAL} rate=${RATE}/s ` +
      `duration=${DURATION_S}s receivers=${RECEIVERS.length}`,
  );

  return { token, runId };
}

export default function (data) {
  const seq = exec.scenario.iterationInTest;
  // The tail of the arrival-rate window is intentionally a no-op: it exists
  // to let the scheduler reach exactly TOTAL iterations.
  if (seq >= TOTAL) return;

  const receiverId = RECEIVERS[seq % RECEIVERS.length];

  const res = http.post(
    `${BASE_URL}/v1/notification`,
    JSON.stringify({
      content: `[${data.runId}] notification ${seq + 1}/${TOTAL}`,
      typeEvent: 'INTERNAL_NOTIFICATION',
      receiverId,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.token}`,
        'x-loadtest-key': LOADTEST_KEY,
      },
      tags: { name: 'POST /v1/notification' },
    },
  );

  const ok = res.status === 201;
  created.add(ok);
  if (ok) createdTotal.add(1);
  if (res.status === 429) rateLimited.add(1);
  if (res.status >= 500) serverErrors.add(1);

  check(res, {
    'notification created (201)': () => ok,
  });
}

function findByStatus(headers, runId, status) {
  return http.post(
    `${BASE_URL}/v1/notification/find`,
    JSON.stringify({
      page: 1,
      limit: 1,
      search: runId,
      typeEvent: 'INTERNAL_NOTIFICATION',
      status,
    }),
    {
      headers,
      tags: { name: `verify_${status.toLowerCase()}` },
    },
  );
}

function is2xx(status) {
  return status >= 200 && status < 300;
}

export function teardown(data) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.token}`,
    'x-loadtest-key': LOADTEST_KEY,
  };
  const deadline = Date.now() + VERIFY_TIMEOUT_MS;
  let sent = 0;

  while (Date.now() < deadline) {
    const res = findByStatus(headers, data.runId, 'SENT');
    // POST /v1/notification/find is a POST, so Nest answers 201.
    if (is2xx(res.status)) {
      sent = Number(dataOf(res)?.total ?? 0);
      console.log(`[teardown] SENT ${sent}/${TOTAL} (runId=${data.runId})`);
      if (sent === TOTAL) {
        console.log('[teardown] all notifications reached SENT');
        return;
      }
      if (sent > TOTAL) {
        throw new Error(
          `runId ${data.runId} already has ${sent} SENT notifications; ` +
            'choose a fresh K6_RUN_ID',
        );
      }
    } else {
      console.warn(`[teardown] find SENT failed: HTTP ${res.status}`);
    }

    sleep(VERIFY_POLL_S);
  }

  const counts = {};
  for (const status of ['WAIT', 'PENDING', 'SENT', 'FAILED']) {
    const res = findByStatus(headers, data.runId, status);
    counts[status] = is2xx(res.status)
      ? Number(dataOf(res)?.total ?? 0)
      : `HTTP ${res.status}`;
  }

  throw new Error(
    `Verification failed after ${VERIFY_TIMEOUT_MS / 1000}s: ` +
      `SENT=${sent}/${TOTAL}, counts=${JSON.stringify(counts)}`,
  );
}
