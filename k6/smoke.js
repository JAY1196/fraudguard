import http from 'k6/http';
import { check } from 'k6';

export const options = {
    vus: 1,
    iterations: 1,
};

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:8082').replace(/\/$/, '');
const API_KEY = __ENV.FRAUDGUARD_API_KEY;
const RUN_ID = __ENV.RUN_ID || 'smoke-test';

export default function () {
    if (!API_KEY || API_KEY.length < 32) {
        throw new Error('FRAUDGUARD_API_KEY is missing or invalid');
    }

    const hex = RUN_ID.toLowerCase().replace(/[^0-9a-f]/g, '').slice(-8).padStart(8, '0');
    const suffix = Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');

    const payload = {
        event_id: `00000000-0000-4000-8000-${hex}${suffix}`,
        source_wallet_id: `00000000-0000-4000-8000-${hex}0000`,
        destination_wallet_id: `00000000-0000-4000-8000-${hex}0001`,
        amount_paise: 250000,
        type: 'TRANSFER',
        currency: 'INR',
        timestamp: new Date().toISOString(),
    };

    http.setResponseCallback(http.expectedStatuses(200, 422));

    const params = {
        headers: {
            'Content-Type': 'application/json',
            'X-API-Key': API_KEY,
        },
    };

    const first = http.post(`${BASE_URL}/api/v1/risk/evaluate`, JSON.stringify(payload), params);
    const replay = http.post(`${BASE_URL}/api/v1/risk/evaluate`, JSON.stringify(payload), params);

    console.log(`SMOKE_EVENT_ID=${payload.event_id}`);
    console.log(`FIRST_STATUS=${first.status}`);
    console.log(`FIRST_BODY=${first.body}`);
    console.log(`REPLAY_STATUS=${replay.status}`);
    console.log(`REPLAY_BODY=${replay.body}`);

    let firstBody = null;
    let replayBody = null;

    try {
        firstBody = first.json();
        replayBody = replay.json();
    } catch (_) {}

    const sameDecision = firstBody !== null &&
        replayBody !== null &&
        firstBody.event_id === replayBody.event_id &&
        firstBody.decision === replayBody.decision &&
        firstBody.score === replayBody.score &&
        JSON.stringify(firstBody.reason_codes) === JSON.stringify(replayBody.reason_codes) &&
        firstBody.degraded === replayBody.degraded;

    check(first, {
        'new transaction returns 200': (r) => r.status === 200,
    });

    check(replay, {
        'exact replay returns 200': (r) => r.status === 200,
        'exact replay returns identical decision fields': () => sameDecision,
    });

    const changed = {
        ...payload,
        amount_paise: payload.amount_paise + 10000,
    };

    const mismatch = http.post(`${BASE_URL}/api/v1/risk/evaluate`, JSON.stringify(changed), params);

    check(mismatch, {
        'changed payload returns 422': (r) => r.status === 422,
        'mismatch identifies payload conflict': (r) =>
            typeof r.body === 'string' &&
            r.body.includes('EVENT_PAYLOAD_MISMATCH'),
    });
}
