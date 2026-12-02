# F1-D Performance Benchmark

## 1. Purpose

F1-D adds a repeatable k6 workload for measuring the FraudGuard risk-evaluation API under concurrent load. The benchmark records measured request volume, latency percentiles, HTTP failures, response checks, and duplicate-request behavior.

These are local development-environment measurements. They are not production capacity guarantees or claims about performance under every deployment configuration.

## 2. Workload

The benchmark script is `k6/risk-evaluate.js`.

The December F1-D runs used:

- Local execution against `http://127.0.0.1:8082`
- 15-second warm-up with 5 virtual users
- 100-second measured phase
- Up to 25 virtual users during the measured phase
- Two-stage ramp-up
- A 200-wallet test pool
- Unique event IDs, replay attempts, and payload-mismatch attempts

The script checks expected responses, response event IDs, unexpected client errors, server errors, other statuses, duplicate assertions, measured HTTP failure rate, and P95 latency.

Configured thresholds:

| Metric | Threshold |
|---|---|
| Checks | `rate==1.0` |
| Unexpected 4xx | `count==0` |
| Server 5xx | `count==0` |
| Other statuses | `count==0` |
| Duplicate assertion failures | `count==0` |
| Measured HTTP failure rate | `rate<0.01` |
| Measured latency P95 | `p(95)<500` |

## 3. Saved benchmark results

### November 14, 2026

The three saved JSON result files contain the following measurements:

| Result file | Measured requests | P95 | P99 | Checks passed | Checks failed | Measured HTTP failure rate |
|---|---:|---:|---:|---:|---:|---:|
| `results-20261114223633-2df0f5e3.json` | 54,487 | 41.94 ms | 52.09 ms | 116,988 | 0 | 0% |
| `results-20261114224547-be6812ab.json` | 57,050 | 43.61 ms | 54.38 ms | 127,926 | 0 | 0% |
| `results-20261114225005-1e90a466.json` | 57,471 | 42.25 ms | 52.52 ms | 127,978 | 0 | 0% |

All three files also record zero unexpected 4xx responses, zero server 5xx responses, zero other statuses, and zero duplicate assertion failures.

**Threshold metadata qualification:** the exported JSON marks the threshold flags as `false`, including thresholds whose underlying measurements satisfy the configured limits. For example, the first run records a P95 of 41.94 ms against a 500 ms limit, zero failed checks, and a measured HTTP failure rate of zero. The exported threshold flags therefore cannot be treated as reliable pass/fail evidence for these three historical runs. The raw measurements are retained and reported separately; the original JSON files have not been modified.

### December 1, 2026 — Run `f1d-20261201-214251`

The console log records:

- 34,580 measured requests
- P95 latency: 81.91 ms
- P99 latency: 112.78 ms
- 76,258 checks passed and zero failed
- Measured HTTP failure rate: 0%
- All seven displayed threshold checks passed
- Zero unexpected 4xx, server 5xx, other statuses, and duplicate assertion failures

**Reporting limitation:** after the k6 workload completed and printed its threshold results, the custom `handleSummary()` function raised a `TypeError` (`Object has no member 'map'`) while constructing the custom summary. This is a summary-generation failure, not a recorded performance-threshold failure. The console log preserves the measurements and displayed threshold results.

### December 1, 2026 — Run `f1d-20261201-214930`

The saved summary records:

- 32,230 measured requests
- P95 latency: 92.25 ms
- P99 latency: 122.10 ms
- Zero failed checks
- Measured HTTP failure rate: 0%
- All seven configured thresholds passed
- Overall status: `PASS`

The custom summary was generated successfully and is preserved as `k6/results-f1d-20261201-214930-summary.json`.

The accompanying metadata records:

- Windows environment
- Java 21.0.11
- k6 v2.2.0
- Docker 29.9.3
- PostgreSQL 17 Alpine
- Redis 7 Alpine
- Local benchmark target at `127.0.0.1:8082`

The metadata identifies the benchmark commit as `a48cecd2f531e3f498fe44484f93de7a7fa673a1` on `feature/f1d-k6-latency`.

### December 2, 2026 — 20,000-wallet wide workload

Run ID: `f1d-wide-20261202-3cb0811c443c442295c1a9d6faffad94`

The run used `WALLET_COUNT=20000` and `WALLET_DISTRIBUTION=wide`, selecting source wallets uniformly across the generated wallet pool. It targeted the local API at `http://127.0.0.1:8082`.

Workload configuration:

- 15-second warm-up with 5 virtual users
- 100-second measured phase
- Up to 25 virtual users during the measured phase
- Two-stage ramp-up
- 20,000 generated wallet IDs
- Existing fresh-event, exact-replay, and changed-payload replay workload

Measured results:

| Metric | Result |
|---|---:|
| Measured HTTP requests | 52,527 |
| Throughput | 525.27 requests/second |
| P50 latency | 21.0193 ms |
| P90 latency | 40.80878 ms |
| P95 latency | 45.75694 ms |
| P99 latency | 58.97448 ms |
| Checks passed | 116,258 |
| Checks failed | 0 |
| Measured HTTP failure rate | 0% |
| Measured unique event IDs | 41,516 |
| Warm-up unique event IDs | 5,602 |
| Total unique event IDs | 47,118 |

All seven configured thresholds passed: checks, unexpected 4xx, server 5xx, other statuses, duplicate assertion failures, measured HTTP failure rate, and measured P95 latency.

Measured decision counters cover successful fresh measured requests only:

| Decision | Measured count |
|---|---:|
| ALLOW | 39,528 |
| REVIEW | 894 |
| BLOCK | 1,094 |
| Unknown | 0 |

The run also recorded 10,500 exact duplicate attempts and 511 changed-payload attempts, with all 511 mismatch attempts receiving the expected 422 response and zero duplicate assertion failures.

Persistence verification after the run found 47,118 run-specific database rows with 47,118 distinct event IDs and zero incomplete decision rows. The overall `risk_decisions` table increased from 210,951 to 258,069 rows. Across all run records (warm-up and measured combined), the persisted decision counts were 45,009 ALLOW, 894 REVIEW, and 1,215 BLOCK.

Infrastructure observations:

| Measurement | Before run | After run |
|---|---:|---:|
| Redis memory | 1.39 MiB | 31.05 MiB |
| Redis keys | 5 | 90,350 |
| PostgreSQL container memory | 61.84 MiB | 172.9 MiB |
| Redis container memory | 7.008 MiB | 38.76 MiB |

The Redis baseline was captured after the separate one-request smoke test. Ten sampled Redis keys had positive TTLs after the benchmark; this sample does not establish the TTL of every key. No Redis data was flushed or manually deleted.

The complete generated summary is preserved as `k6/results-f1d-wide-20261202-3cb0811c443c442295c1a9d6faffad94-summary.json`.
## 4. Interpretation and limitations

- The saved runs demonstrate successful local workload execution and low measured P95 latency relative to the configured 500 ms threshold.
- Results are specific to the recorded local environment, workload, and application configuration.
- November threshold booleans are inconsistent with their underlying measurements and must not be presented as verified threshold failures or passes.
- The December 21:42 run has valid console measurements but an unsuccessful custom summary-generation step.
- The December 2 wide-workload run is the latest complete benchmark record; both the workload and custom summary completed successfully.
- These local results do not establish production capacity or multi-instance scaling behavior. The December 2 run covers a 20,000-wallet workload, but does not establish production capacity at that scale.

## 5. Reproduction

From the repository root, start the required application and infrastructure services, configure the benchmark API key, and run:

```powershell
$env:FRAUDGUARD_API_KEY = "<benchmark-api-key>"
$env:RUN_ID = "manual-benchmark"
k6 run .\k6\risk-evaluate.js
```

The benchmark script validates the API key and records a run-specific summary. Use a fresh run ID for each new execution so that generated test identifiers do not collide with earlier runs.

## 6. Evidence files

The saved benchmark evidence is retained in `k6/`:

- Three November JSON result files
- December 1 console logs
- December 1 benchmark metadata
- December 1 successful custom summary JSON
- December 2 20,000-wallet wide-workload summary JSON
- `risk-evaluate.js`, the workload script

Historical result files are retained as generated. Their contents have not been rewritten to conceal the reporting limitations described above.
