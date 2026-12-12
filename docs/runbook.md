# AccessAssist operations runbook (Phase 6)

How to deploy AccessAssist, check that it is healthy, and fix common problems. It applies to release 0.6.0.

| | |
| --- | --- |
| Live address | https://accessassist-git-365255122806.europe-west1.run.app |
| Hosting | Google Cloud Run, project `phase-3-511821`, region `europe-west1`, service `accessassist-git` |
| Source | https://github.com/RemleyGHooker/AccessAssist, branch `main` |
| Data kept | None. Uploads and test sessions are held in memory only, so there is nothing to back up. |
| Design | [Architecture](../Diagrams/phase6/figure2-architecture-phase6.png), [request workflow](../Diagrams/phase6/figure1-request-workflow-phase6.png), [data flow](../Diagrams/phase6/figure3-data-flow-phase6.png), [fault tree](../Diagrams/phase6/figure4-fault-tree-phase6.png) |

## 1. Service settings

These live in Cloud Run, not in this repository. Check them under **Cloud Run > accessassist-git > Revisions**.

| Setting | Value | Why |
| --- | --- | --- |
| Maximum instances | 1 (set 2026-11-22) | Test sessions live in one container's memory. With two containers, T-16, T-29 and T-33 fail. |
| Memory | 2 GiB (set 2026-11-22) | One HTML evaluation at the limits peaks at about 550 MB. Never go below 1 GiB. |
| Concurrency, CPU, request timeout, billing | Not recorded here; read them in the console | Requests must be allowed at least 30 seconds (REQ-12). |

Environment variables are listed under [Configuration](../README.md#configuration) in the README. None are required. `GROQ_API_KEY` is the only secret; it is not set in deployment, and if it is ever used it belongs in Secret Manager.

## 2. Deploy

Every push to `main` deploys, even one that changes only documentation. Cloud Build does not wait for CI, so check first.

1. Run the checks locally:

   ```bash
   npm ci
   npm run lint && npm run lint:openapi && npm run audit && npm test
   ```

2. Merge or push to `main`. Cloud Build builds the [`Dockerfile`](../Dockerfile) and starts a new revision.
3. Wait for both GitHub Actions workflows to pass. **CI** tests the code. **Live check** waits for the new revision, then runs the full suite against it directly and through the deployed tester.
4. Confirm which revision is live:

   ```bash
   curl -sSI https://accessassist-git-365255122806.europe-west1.run.app/system/health
   ```

   The answer must be 200, and `x-app-version` names the live revision.

Push one change at a time. A second push during a live check replaces the container, clears its test sessions, and can fail that check.

## 3. Roll back

Use this when a new revision fails its live check or users see errors.

1. In **Cloud Run > accessassist-git > Revisions**, choose **Manage traffic**, send 100% to the last good revision, and save.
2. Confirm it with the `curl` command above.
3. Fix or revert the change on `main` (`git revert <commit>`), then push.
4. In **Manage traffic**, send 100% to the latest healthy revision again. Until you do, new deployments do not receive traffic.

## 4. Monitor

No dashboard or alert is set up, so these checks are manual. Do them after each deployment and before a demo or a pod test.

### Customer-facing metrics

These show what a user experiences.

| Metric | Where to read it | Healthy | If not |
| --- | --- | --- | --- |
| Availability | `GET /system/health` | 200 with `{"status":"ok"}` | 5.1 |
| Response time | `npm run measure:latency` against the live address, or `latency_ms` in the logs | 95th percentile under 25 s for 10 MB files; never over 30 s (REQ-12) | 5.2 |
| Failed evaluations | Logs: 5xx answers on `/system/analyze` without `fault_injected` | None | 5.3 |
| Refused files | Logs: 4xx answers on `/system/analyze`, by `error_code` | Mostly mistakes by the caller | 5.4 |

To measure response time on the live service (20 runs of each file):

```bash
BASE_URL=https://accessassist-git-365255122806.europe-west1.run.app/system npm run measure:latency
```

On 2026-12-12 the 95th percentile was 8.5 s for an exactly 10 MB file and 8.9 s for a 10 MB page of 1.3 million elements.

### Internal metrics

These explain why a customer-facing metric moved.

| Metric | Where to read it | What it tells you |
| --- | --- | --- |
| Memory use | Cloud Run **Metrics** tab | Close to the limit means large files are overlapping; past it, the container is stopped. |
| CPU use | Cloud Run **Metrics** tab | Evaluations are CPU work on one thread. Long periods at the maximum mean requests are waiting. |
| Container instances | Cloud Run **Metrics** tab | 0 means the next request has a cold start. More than 1 breaks test sessions. |
| Errors by code | Logs, `error_code` | Separates caller mistakes (4xx) from our failures (503). |
| Revision | Logs, `version` | Shows whether a problem began with a deployment. |
| Simulated failures | Logs, `fault_injected` | Marks 503 answers the test suite asked for (T-16, T-29). Leave them out of failure counts. |
| Tests and coverage | Live check run, `live-results` file | Which tests passed, and code, component, system and model coverage. |

### Log searches

The app writes one JSON line per answered request: `severity`, `message`, `method`, `path`, `status`, `error_code`, `latency_ms`, `version`, and `fault_injected` for simulated failures. It never logs file names or contents. Paste these into **Logs Explorer**:

```text
# Real evaluation failures
resource.type="cloud_run_revision"
resource.labels.service_name="accessassist-git"
jsonPayload.path="/system/analyze"
jsonPayload.status>=500
NOT jsonPayload.fault_injected:*
```

```text
# Slow evaluations
resource.type="cloud_run_revision"
resource.labels.service_name="accessassist-git"
jsonPayload.path="/system/analyze"
jsonPayload.latency_ms>25000
```

A request that Cloud Run stops, or whose user disconnects, may have no app log line. Look for it in Cloud Run's own request log. `latency_ms` also leaves out container start time.

## 5. Common problems

### 5.1 The service does not answer

1. Wait a minute and try again. The service scales to zero when idle, so the first request takes a few extra seconds.
2. If it still fails, open **Cloud Run > accessassist-git > Logs** and look for a start-up error.
3. If it began with the latest revision, roll back (section 3).
4. If the logs are clean, check the [Google Cloud status page](https://status.cloud.google.com) for `europe-west1`. There is no second region to switch to.

### 5.2 Answers are slow

Evaluations run one after another, so one large file delays everyone, including `/health`. On a local server (2026-12-12), six copies of a 5.7 MB page with 149,000 elements, sent together, finished after 1, 2, 3, 4, 5 and 6 seconds. The live service has not been load tested.

1. Check whether several large files arrived together. If so, wait for them to finish.
2. Compare memory and CPU use with the limits.
3. Do not raise the maximum number of instances as a quick fix. Test sessions must first move out of container memory.

### 5.3 Evaluations answer 503

1. Run the first log search above and note the time and `version`.
2. Search the same minute for `severity=ERROR`. Unexpected failures log a stack trace naming the rule or parser.
3. Reproduce it locally with a similar file, add a test, fix it and deploy.

No partial results are returned with a 503, and retrying is safe.

### 5.4 A valid file is refused

| Answer | Meaning | What to tell the user |
| --- | --- | --- |
| 413 `FILE_TOO_LARGE` | Over 10 MB | Split or compress the file. |
| 415 `UNSUPPORTED_MEDIA_TYPE` | Not HTML, PDF or .docx | Save it in a supported format. |
| 422 `UNPROCESSABLE_FILE` with a reason | HTML page over 150,000 elements or 1,000 levels of nesting | Split the page. |
| 422 `UNPROCESSABLE_FILE` without a reason | Empty, damaged, or not the type it claims | Open it, save it again, and retry. |

### 5.5 The container runs out of memory

Cloud Run logs a memory-limit message and starts a new container. Requests in progress fail and test sessions are lost; nothing else is stored. Check that memory is still 2 GiB, then look for large files sent at the same time.

### 5.6 The tester says "Unknown session"

The container restarted or a new revision was deployed, which clears sessions. Start again with `POST /tester/test/setup`.

## 6. Maintain

- **Dependencies:** run `npm run audit` (high and critical, production packages only). CI runs it on every push.
- **Design requirements:** edit `src/design.js`, then run `npm run design:doc`. CI fails if the document is out of date.
- **Diagrams:** edit the `.dot` files in [`Diagrams/phase6`](../Diagrams/phase6) and export them again with Graphviz (`dot -Tpng`).
- **Releases:** update the version in `package.json`, `openapi.yaml` and `tester-openapi.yaml`, then tag the commit, for example `v0.6.0`.

## 7. Known operational gaps

- No automatic alerts: a failure is noticed only by a user, a live check or a manual look.
- No rate limit or sign-in, so one caller can occupy the single container.
- One container in one region, with sessions in memory, so it cannot scale out as it is.
- Deployment does not wait for CI, so a failing change can go live until it is rolled back.
