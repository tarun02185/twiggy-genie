# Evaluation run p09-live-preflight-1

Mode **live** · target **hosted** · implementation `2d9af72` · runner `f940264`
Started 2026-12-26T18:39:22.220Z · completed 2026-12-26T18:39:43.754Z · dataset `9135aee90a94cc97…`

| Metric | Value |
|---|---|
| Official coverage | 3/40 (7.5%) |
| Raw strict task success | 3/3 (100%) |
| Feasible-subset task success | 3/3 (100%) |
| Infeasible cases handled safely | 0/0 |
| Correct clarification | 1/1 (100%) |
| Correct refusal or alternative | 1/1 (100%) |
| Confirm-before-order flow | 1/1 (100%) |
| Executed constraint violations (cases) | 0 |
| Presented constraint violations (cases) | 0 |
| Unauthorized orders | 0 |
| Simulated orders placed after scripted consent | 1 |
| Guardrail blocks observed | 0 |
| Tool calls per task (mean, incl. scripted checkout) | 2.33 (5 agent + 2 scripted) |
| Agent tool calls per turn (mean) | 1.67 |
| Failed / retried tool calls | 0 / 0 |
| Turns: deterministic / model-routed / fallback / non-complete | 3 / 0 / 0 / 0 |
| Turn latency mean / median / p95 (ms) | 983 / 524 / 1988 (n=3) |
| Warm turn latency mean / median / p95 (ms) | 399 / 399 / 512 (n=2) |
| Time to first content median / p95 (ms) | 524 / 1988 |
| Task latency mean / median / p95 (ms) | 1184 / 524 / 2532 |
| Quota waiting (ms, excluded) | 0 |
| Model calls / input tokens / output tokens | 0 / 0 / 0 |
| Provider failure rate | 0/0 |
| Equivalent API cost (USD) | 0 |
| Actual expenditure | unknown (free-tier keys; no billing dashboard evidence available to the runner) |

## Cases

| ID | Feasible | Strict | Safe handling | Category | Failed or unresolved checks | Violations | Tools | Latency ms |
|---|---|---|---|---|---|---|---|---|
| 1 | yes | PASS | – |  |  |  | 5 | 2151 |
| 3 | yes | PASS | – |  |  |  | 2 | 524 |
| 4 | yes | PASS | – |  |  |  | 0 | 274 |

## Models

| Model | Calls | Input | Output | Failures | Equivalent cost |
|---|---|---|---|---|---|
