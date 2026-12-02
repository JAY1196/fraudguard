import http from 'k6/http';
import { check } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:8082').replace(/\/$/, '');
const API_KEY = __ENV.FRAUDGUARD_API_KEY;
const RUN_ID = __ENV.RUN_ID || Date.now().toString(16);

const WARMUP_DURATION = '15s';
const MEASURED_DURATION_SECONDS = 100;
const WALLET_COUNT = Number(__ENV.WALLET_COUNT || 200);
const WALLET_DISTRIBUTION = __ENV.WALLET_DISTRIBUTION || 'hot';

if (!Number.isSafeInteger(WALLET_COUNT) || WALLET_COUNT < 21 || WALLET_COUNT > 65536) {
    throw new Error('WALLET_COUNT must be an integer between 21 and 65536');
}

if (!['hot', 'wide'].includes(WALLET_DISTRIBUTION)) {
    throw new Error("WALLET_DISTRIBUTION must be 'hot' or 'wide'");
}

const measuredLatency = new Trend('measured_latency', true);
const measuredRequests = new Counter('measured_requests');
const measuredUniqueIds = new Counter('measured_unique_event_ids');
const warmupUniqueIds = new Counter('warmup_unique_event_ids');

const expected422 = new Counter('expected_422');
const expected400 = new Counter('expected_400');
const unexpected4xx = new Counter('unexpected_4xx');
const server5xx = new Counter('server_5xx');
const otherStatus = new Counter('other_status');
const duplicateAssertionFailures = new Counter('duplicate_assertion_failures');
const duplicateAttempts = new Counter('duplicate_attempts');
const mismatchAttempts = new Counter('mismatch_attempts');
const decisionAllow = new Counter('measured_decision_allow');
const decisionReview = new Counter('measured_decision_review');
const decisionBlock = new Counter('measured_decision_block');
const decisionUnknown = new Counter('measured_decision_unknown');

const runHex = RUN_ID.toLowerCase().replace(/[^0-9a-f]/g, '').slice(-8).padStart(8, '0');

const walletPool = Array.from({ length: WALLET_COUNT }, (_, index) => {
    return `00000000-0000-4000-8000-${runHex}${index.toString(16).padStart(4, '0')}`;
});

// Each VU has its own local replay cache.
const replayCache = [];

const thresholdDefinitions = {
    'checks': ['rate==1.0'],
    'unexpected_4xx': ['count==0'],
    'server_5xx': ['count==0'],
    'other_status': ['count==0'],
    'duplicate_assertion_failures': ['count==0'],
    'http_req_failed{phase:measured}': ['rate<0.01'],
    'measured_latency': ['p(95)<500'],
};
export const options = {
    scenarios: {
        warmup: {
            executor: 'constant-vus',
            exec: 'warmup',
            vus: 5,
            duration: WARMUP_DURATION,
            gracefulStop: '5s',
        },
        measured: {
            executor: 'ramping-vus',
            exec: 'default',
            startTime: '20s',
            startVUs: 5,
            stages: [
                { duration: '40s', target: 10 },
                { duration: '60s', target: 25 },
            ],
            gracefulRampDown: '15s',
            gracefulStop: '5s',
        },
    },
    summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(50)', 'p(90)', 'p(95)', 'p(99)'],
    thresholds: thresholdDefinitions,
};

if (!API_KEY || API_KEY.length < 32) {
    throw new Error('FRAUDGUARD_API_KEY must be set and contain at least 32 characters');
}

http.setResponseCallback(http.expectedStatuses(200, 400, 422));

function uuidV4() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
        const random = Math.floor(Math.random() * 16);
        const value = character === 'x' ? random : ((random & 0x3) | 0x8);
        return value.toString(16);
    });
}

function createPayload() {
    const walletIndex = WALLET_DISTRIBUTION === 'hot'
        ? (Math.random() < 0.80
            ? Math.floor(Math.random() * 20)
            : 20 + Math.floor(Math.random() * (WALLET_COUNT - 20)))
        : Math.floor(Math.random() * WALLET_COUNT);
    const source = walletPool[walletIndex];
    const destination = walletPool[(walletIndex + 1) % WALLET_COUNT];

    // Mostly ordinary transactions, with occasional high-value transactions.
    const highAmount = Math.random() < 0.025;
    const amountPaise = highAmount
        ? 6000000 + Math.floor(Math.random() * 4000000)
        : 100000 + Math.floor(Math.random() * 400000);

    return {
        event_id: uuidV4(),
        source_wallet_id: source,
        destination_wallet_id: destination,
        amount_paise: amountPaise,
        type: 'TRANSFER',
        currency: 'INR',
        timestamp: new Date().toISOString(),
    };
}

function classifyStatus(response, expectedStatus) {
    const status = response.status;

    if (status === expectedStatus && status === 400) {
        expected400.add(1);
    } else if (status === expectedStatus && status === 422) {
        expected422.add(1);
    } else if (status >= 400 && status < 500) {
        unexpected4xx.add(1);
    } else if (status >= 500 && status < 600) {
        server5xx.add(1);
    } else if (status !== expectedStatus) {
        otherStatus.add(1);
    }
}

function sameDecision(first, second) {
    return first.event_id === second.event_id
        && first.decision === second.decision
        && first.score === second.score
        && JSON.stringify(first.reason_codes) === JSON.stringify(second.reason_codes)
        && first.degraded === second.degraded;
}

function sendRequest(payload, phase, isNewEvent, expectedStatus = 200, originalResponse = null) {
    const started = Date.now();

    const response = http.post(
        `${BASE_URL}/api/v1/risk/evaluate`,
        JSON.stringify(payload),
        {
            headers: {
                'Content-Type': 'application/json',
                'X-API-Key': API_KEY,
            },
            tags: { phase },
        }
    );

    if (phase === 'measured') {
        measuredRequests.add(1);
        measuredLatency.add(response.timings.duration);
        classifyStatus(response, expectedStatus);

        if (isNewEvent) {
            measuredUniqueIds.add(1);
        }
    } else if (isNewEvent) {
        warmupUniqueIds.add(1);
    }

    let body = null;
    try {
        body = response.json();
    } catch (_) {
        // Non-JSON response is classified by HTTP status.
    }

    if (phase === 'measured' && expectedStatus === 200 &&
        isNewEvent && response.status === 200) {
        switch (body?.decision) {
            case 'ALLOW':
                decisionAllow.add(1);
                break;
            case 'REVIEW':
                decisionReview.add(1);
                break;
            case 'BLOCK':
                decisionBlock.add(1);
                break;
            default:
                decisionUnknown.add(1);
        }
    }

    const statusOk = response.status === expectedStatus;

    const checks = {
        [`${phase}: expected HTTP ${expectedStatus}`]: () => statusOk,
    };

    if (expectedStatus === 200 && isNewEvent) {
        checks[`${phase}: response event ID matches`] = () =>
            body !== null && body.event_id === payload.event_id;
    }

    if (expectedStatus === 200 && originalResponse !== null) {
        checks[`${phase}: replay returns identical decision`] =
            () => body !== null && sameDecision(originalResponse, body);

        if (body === null || !sameDecision(originalResponse, body)) {
            if (phase === 'measured') {
                duplicateAssertionFailures.add(1);
            }
        }
    }

    if (expectedStatus === 422 && phase === 'measured') {
        checks['changed payload returns mismatch response'] = () =>
            response.status === 422 &&
            typeof response.body === 'string' &&
            response.body.includes('EVENT_PAYLOAD_MISMATCH');
    }

    check(response, checks);

    return {
        body,
        duration: Date.now() - started,
        status: response.status,
    };
}

function remember(payload, responseBody) {
    if (!responseBody || !responseBody.event_id) {
        return;
    }

    replayCache.push({
        payload: JSON.parse(JSON.stringify(payload)),
        response: JSON.parse(JSON.stringify(responseBody)),
    });

    // Keep memory bounded while preserving recent replay candidates.
    if (replayCache.length > 100) {
        replayCache.shift();
    }
}

function freshRequest(phase) {
    const payload = createPayload();
    const result = sendRequest(payload, phase, true, 200);

    if (result.status === 200 && result.body) {
        remember(payload, result.body);
    }
}

export function warmup() {
    freshRequest('warmup');
}

export default function () {
    // If the cache is empty, create a successful original event first.
    if (replayCache.length === 0) {
        freshRequest('measured');
        return;
    }

    const selection = Math.random();

    // 20% exact replay, 1% changed-payload replay, 79% fresh request.
    if (selection < 0.20) {
        duplicateAttempts.add(1);
        const original = replayCache[
            Math.floor(Math.random() * replayCache.length)
        ];

        sendRequest(
            original.payload,
            'measured',
            false,
            200,
            original.response
        );
        return;
    }

    if (selection < 0.21) {
        mismatchAttempts.add(1);
        const original = replayCache[
            Math.floor(Math.random() * replayCache.length)
        ];

        const changedPayload = {
            ...original.payload,
            amount_paise: original.payload.amount_paise + 12345,
        };

        sendRequest(
            changedPayload,
            'measured',
            false,
            422
        );
        return;
    }

    freshRequest('measured');
}

export function handleSummary(data) {
    const metrics = data.metrics;

    const value = (name, property = 'count') => {
        const metric = metrics[name];
        return metric && metric.values ? (metric.values[property] ?? 0) : 0;
    };

    const thresholdResults = Object.entries(thresholdDefinitions).flatMap(
        ([metricName, expressions]) =>
            expressions.map((expression) => {
                const threshold = metrics[metricName]?.thresholds?.[expression];

                return {
                    metric: metricName,
                    expression,
                    status: threshold?.ok === true ? 'PASS' : 'FAIL',
                };
            })
    );

    const overallStatus = thresholdResults.every(
        (result) => result.status === 'PASS'
    ) ? 'PASS' : 'FAIL';

    const requestCount = value('measured_requests');
    const duplicateCount = value('duplicate_attempts');
    const mismatchCount = value('mismatch_attempts');
    const duplicatePercentage = requestCount > 0 ? duplicateCount / requestCount * 100 : 0;
    const mismatchPercentage = requestCount > 0 ? mismatchCount / requestCount * 100 : 0;
    const uniqueMeasured = value('measured_unique_event_ids');
    const uniqueWarmup = value('warmup_unique_event_ids');
    const latency = metrics.measured_latency ? metrics.measured_latency.values : {};

    const report = {
        run_id: RUN_ID,
        base_url: BASE_URL,
        wallet_count: WALLET_COUNT,
        wallet_distribution: WALLET_DISTRIBUTION,
        measured_duration_seconds: MEASURED_DURATION_SECONDS,
        overall_status: overallStatus,
        threshold_results: thresholdResults,
        checks: {
            passes: value('checks', 'passes'),
            fails: value('checks', 'fails'),
            rate: value('checks', 'rate'),
        },
        measured_http_request_failure_rate: value('http_req_failed{phase:measured}', 'rate'),
        measured_requests: requestCount,
        measured_requests_per_second: requestCount / MEASURED_DURATION_SECONDS,
        measured_unique_event_ids: uniqueMeasured,
        warmup_unique_event_ids: uniqueWarmup,
        total_unique_event_ids_sent: uniqueMeasured + uniqueWarmup,
        decision_counts: {
            allow: value('measured_decision_allow'),
            review: value('measured_decision_review'),
            block: value('measured_decision_block'),
            unknown: value('measured_decision_unknown'),
        },
        expected_422: value('expected_422'),
        duplicate_attempts: duplicateCount,
        mismatch_attempts: mismatchCount,
        duplicate_percentage: Number(duplicatePercentage.toFixed(2)),
        mismatch_percentage: Number(mismatchPercentage.toFixed(2)),
        expected_400: value('expected_400'),
        unexpected_4xx: value('unexpected_4xx'),
        server_5xx: value('server_5xx'),
        other_status: value('other_status'),
        duplicate_assertion_failures: value('duplicate_assertion_failures'),
        latency_ms: {
            p50: latency['p(50)'] ?? null,
            p90: latency['p(90)'] ?? null,
            p95: latency['p(95)'] ?? null,
            p99: latency['p(99)'] ?? null,
        },
    };

    const output = [
        `\nFraudGuard k6 benchmark - ${RUN_ID}`,
        JSON.stringify(report, null, 2),
        '',
    ].join('\n');

    const safeRunId = RUN_ID.replace(/[^a-zA-Z0-9_-]/g, '_');
    const summaryPath = `k6/results-${safeRunId}-summary.json`;

    return {
        stdout: output,
        [summaryPath]: JSON.stringify(report, null, 2) + '\n',
    };
}
