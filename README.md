# workflow-studio

DAG workflow orchestration. You draw a graph of steps in the browser, the server validates it, and BullMQ workers run the steps in dependency order with per-step retries, exponential backoff and a dead letter queue you can inspect and requeue from the UI or the API. Every run is stored in Postgres.

Stack: Next.js (App Router), TypeScript, Drizzle ORM, Postgres 16, BullMQ on Redis 7, Vitest, Playwright.

## What it does

- **Workflows are DAGs.** Validation (shared by the editor and the API) reports unknown nodes, duplicate nodes, duplicate edges, self loops and cycles, and names the cycle.
- **Execution.** Starting a run snapshots the definition, creates one `run_nodes` row per node and enqueues the roots. When a node succeeds, one SQL statement flips every child whose parents have all succeeded from `pending` to `queued`, and those children are enqueued. A join node runs exactly once even when its parents finish in the same millisecond (tested with 30 parallel parents, 5 times).
- **Retries.** Each node has `attempts` and `backoffMs`. BullMQ schedules retries with exponential backoff (`backoffMs * 2^(n-1)`).
- **Dead letters.** A node that uses its last attempt is marked `dead`, its pending descendants are marked `skipped`, a row goes into `dead_letters` with the error and payload, and the run finishes as `failed` once nothing else is in flight. Requeue gives the node a fresh attempt budget under a new generation number, un-skips its descendants (unless another dead node still blocks them) and puts the run back to `running`.
- **Editor.** A hand-rolled SVG canvas: add nodes, drag them, click a right port then a left port to connect, edit retry settings and params, live validation. Save and run is disabled while the graph is invalid.
- **Run view** polls the run and colours each node by status. **Dead letters page** lists open dead letters, shows the payload and requeues.

Node types are demo executors: `noop`, `emit`, `sleep`, `flaky` (fails the first N attempts, or until requeued N times), `fail`, `http` (off unless `WORKFLOW_ALLOW_HTTP=1`, since an HTTP node in a multi-user deployment is an SSRF risk).

## Architecture

```
 browser (editor, run view, dead letters)
        |
 Next.js route handlers ---- Drizzle ---> Postgres  (workflows, runs, run_nodes, dead_letters)
        | startRun / requeue
        v
     BullMQ queue (Redis)  <----- worker process(es): claim row, execute, write result,
                                  release children, finalize run
```

- **Postgres is the source of truth for state, Redis only carries work.** A job is `{runId, nodeId, generation}`. The worker claims the node with a conditional `UPDATE ... WHERE generation = $g AND status IN ('queued','running')`, so a stale job from before a requeue does nothing.
- **Job ids are `runId__nodeId__generation`**, so enqueueing the same node twice in one generation is deduplicated by BullMQ.
- **Dependency release is one `UPDATE ... FROM jsonb_each(...)` with a `NOT EXISTS` over unfinished parents.** Concurrent parents race on the row lock and exactly one flips the child.
- **Run completion** is an `UPDATE runs ... WHERE NOT EXISTS (pending, queued or running nodes)`, run after every terminal node transition.
- The definition is copied into the run, so editing a workflow never changes a run in flight.

## Trade-offs

- **At least once, not exactly once.** If a worker dies mid-node, BullMQ's stall detection runs the node again. Executors should be idempotent. The attempt counter in Postgres counts the re-run.
- **A crash between "node marked succeeded" and "children enqueued" leaves a run stuck.** The children are `queued` in Postgres with no job in Redis. There is no reconciler yet. The fix is a periodic sweep that re-adds jobs for `queued` rows with no live job (the deterministic job ids make that safe). I did not build it.
- **Dead letters live in Postgres, not in a second BullMQ queue.** That makes inspection, history and requeue a query and a transaction instead of a Redis scan, at the cost of the final failure not being a queue event.
- **Retries use BullMQ delayed jobs.** Backoff survives a worker restart, but retry timing depends on Redis being up.
- **Node data flow is minimal.** A node's output is stored as jsonb and passed to executors keyed by parent id, but the demo executors barely use it. No expressions or templating.
- **No auth.** Anyone who can reach the API can run and requeue. Put it behind a gateway if it ever leaves a laptop.
- **500 node cap per workflow**, enforced by the validator, to keep the editor and the release statement bounded.
- Run page polls every 400 ms while running. SSE would be tidier, polling is simpler to test.

## Run it

Docker only:

```bash
docker compose up --build        # web on http://localhost:3000, set WEB_PORT to change it
```

Local development (Node 22 or newer, Docker for Postgres and Redis):

```bash
npm ci
eval "$(scripts/test-infra.sh up)"   # starts Postgres and Redis on random ports, exports DATABASE_URL and REDIS_URL
npm run migrate
npm run dev                          # web
npm run worker                       # workers, in another shell
scripts/test-infra.sh down
```

API summary: `GET/POST /api/workflows`, `GET/PUT /api/workflows/:id`, `POST /api/workflows/:id/runs`, `GET /api/runs`, `GET /api/runs/:id`, `GET /api/dead-letters`, `POST /api/dead-letters/:id/requeue`, `POST /api/validate`, `GET /api/health`.

## Tests

```bash
npm run lint && npm run typecheck
npm test            # Vitest: unit (DAG) and integration (real Postgres and Redis, in-process worker)
npm run e2e         # Playwright, builds and starts the app and a worker itself
```

Last local run: lint and typecheck clean, Vitest 18 of 18 passed (10 unit, 8 integration), Playwright 1 of 1 passed.

The integration tests cover: diamond ordering, a join node that runs exactly once under 30 racing parents, output passing, refusing a cyclic workflow, retry spacing (waits of 150 ms and 300 ms before attempt 3), burying a node and skipping descendants, requeue resuming a run (and a second requeue being a no-op), and a descendant staying skipped while another dead node still blocks it.

The Playwright test builds a DAG in the editor, makes a cycle and checks that the editor names it and blocks saving, removes the back edge, drags a node, runs the graph, checks the run ends `failed` with the right node states, opens the dead letter, inspects the payload and requeues it.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, migrations, Vitest and Playwright against Postgres and Redis service containers, and builds the Docker images.

## Benchmark

`npm run bench` runs the engine in one process with 50 concurrent worker slots and `noop` nodes, so it measures orchestration overhead (Postgres writes, Redis jobs, dependency release), not node work.

Machine: Apple Silicon Mac, 10 cores, Node 24.14, Postgres 16 and Redis 7 in Docker (Colima VM) on the same host. One run, numbers will vary by machine.

| Scenario | Result |
|---|---|
| Chain of 100 nodes, median of 5 runs | 613 ms per run, 6.1 ms per node (pure latency, nothing in parallel) |
| 1 root, 450 parallel nodes, 1 join (452 nodes), 5 runs | median 407 ms, median 1,111 nodes/s (range 1,000 to 1,205) |
| 200 runs of a 10 node chain started back to back (2,000 nodes) | 1,559 ms total, 1,283 nodes/s, run latency p50 126 ms, p95 150 ms, p99 156 ms |

Throughput is bounded by the per-node cost of about four round trips to Postgres (claim, read inputs, write result, release children) plus the Redis job. A single worker process is the limit here, more worker processes would raise it. I did not measure that.

## License

MIT
