# Development

Use Node 24 LTS (24.14+) and pnpm 12.28.0. No secrets, environment variables, database bindings or remote jobs.

```sh
pnpm install --frozen-lockfile
pnpm dev --port 5189
```

Open `http://127.0.0.1:5189/` (not `localhost`). Vite dev uses a loopback OAuth client with the actual port. Use a dedicated test account for any real consent test. Use `/search?demo` for fictional posts without auth, `/search?demo&fail&q=coffee` for an interrupted sync, or `/search?demo#source=bookmarks&q=from%3Amina`. Demo mode requires the dev build on `127.0.0.1`, never initializes OAuth, and uses a separate `atmo-local-demo` database. It exercises the real index and UI, not account sync.

```sh
pnpm exec playwright install chromium --only-shell
pnpm test                # parser, fake IndexedDB, cancellation, pagination, mocked XRPC
pnpm test:e2e            # desktop + phone, starts or reuses port 5189
pnpm check
pnpm lint
pnpm build
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 8796
```

Set `SHOTS` to an absolute directory for Playwright screenshots. `pnpm art` regenerates the SVG, PNG icons and share preview from the Sketchy Icons magnifier and local Figtree font. The build in `build/` uses **production** OAuth metadata: check public pages and headers locally, but use Vite dev for loopback sign-in. The large HLS player chunk is loaded on demand, not on sign-in.

The [semantic search lab](../lab/semantic/README.md) runs separately with `pnpm lab` on port 58436. That demo uses only fictional posts, with optional local models. The same guide covers a separate, code-protected public snapshot trial. Neither is included in the production site.

## Deployment

Cloudflare Workers Builds watches `main` in `flo-bit/bluesky-atmo-tools`. A push runs `pnpm run build` and `pnpm exec wrangler deploy` with Node 24.15.0 and pnpm 12.28.0. Worker `bluesky-atmo-tools-search` serves only the static `build/` directory at https://bluesky.atmo.tools. Branch previews and workers.dev are disabled. `atmo.tools` redirects here via a Cloudflare redirect rule.

## Local performance check

For an isolated **import** comparison with mocked requests, use a free port:

```sh
TEST_PORT=58435 SYNC_SIZE=10000 SYNC_MS=15 pnpm exec playwright test tests/bootstrap.spec.ts --project=desktop
```

One local Chromium run, Vite dev, 10k each of likes, posts and reposts, 20k distinct views: list-only versus hybrid took **30.18 s vs 15.56 s** of active work (994 vs 1,928 records/s). First 100 views committed in 120 vs 96 ms, before the archive started in either case. The baseline ran first; startup noise is not a first-page improvement. `listRecords` calls fell from 372 to 75, plus two status/head reads and one 7,199,194-byte STAR-lite body. Both made 1,200 `getPosts` calls. Each run used 75 real five-page passes and IndexedDB writes, with 15 ms artificial latency per request, but **no scheduler sleeps**, bandwidth limit, real service, authorization, reply or bookmark work, search indexing or rendering. Paired hydration contributes to the difference. This is not a measured live end-to-end speedup. Smaller histories and slow downloads can make the archive slower. Peak browser memory was not measured.

After installation and Playwright setup, run `pnpm benchmark` (10k and 50k) or compare two commits serially:

```sh
REF=dce84be SIZES=50000,100000 RUNS=10 OUT=/tmp/before.json pnpm benchmark
REF=a30d417 SIZES=50000,100000 RUNS=10 OUT=/tmp/after.json pnpm benchmark
MIXED=1 SIZES=50000,100000 RUNS=10 OUT=/tmp/mixed.json pnpm benchmark
```

This builds a disposable production copy with offline dependencies, synthetic identity and no network sync. Chromium seeds a new IndexedDB with varied authors, post dates, facets, embeds, replies and overlapping collections. It measures the actual worker and result DOM; no customer data or real login. `COLD=3` navigations reopen the archive in one context (not a cold OS cache); two warm-ups precede `RUNS=12` trials per query/sort. Timings include input dispatch through a frame with updated results, not physical paint. JSON includes raw samples; p95 is effectively the maximum at this sample size.

The comparable seed puts every record in Likes, with overlapping reposts, replies and bookmarks: old Likes and new All public must return the same set. `MIXED=1` instead distributes public rows between Likes and Posts and adds another 10% bookmark-only rows, real-shaped source dates and multi-provider metadata. Use it with the unified implementation, not the old tabs. The script checks analytical counts and stale bursts; the browser suite checks exact URI sets across pages and cross-tab updates.

Example on an Apple M1 Pro, headless Chromium 160 at 1366×900, 50k comparable seed, `dce84be` → `a30d417`, 10 trials, milliseconds: median first partial **75 → 86**, complete **1542 → 1568**. Warm p50/p95: `coffee Lisbon` **33/36 → 33/37**, `trip` **33/34 → 32/34**, `"rare orchid" has:image` **35/38 → 34/36**, next page **18/42 → 20/41**, switch to reposts **20/95 → 17/33** (three switches). The union `in:reposts in:likes` took **17/29**. At 100k median complete **3083 → 3239**; typical p50 **50 → 51**. No stale final results in five bursts per size. These are local results, not import, OAuth, mobile or network performance. Host load varies; rerun before drawing conclusions about small differences. The mocked 100-record sync test checks four public hydration requests initially and one on unchanged refresh, excluding the repository read.

On the mixed 50k + 5k private-only seed the median full public open was **2033 ms**. Adding bookmarks to Likes the first time took **616 ms**, then **32/33 ms** warm. At 100k + 10k those were **4310 ms**, **1233 ms**, **18/31 ms**. Before accounting for the bookmark extension separately, the 110k union missed the cache on every switch (**1100/1146 ms** warm). The initial cost and the cost of rebuilding invalidated or oversized views remain; the active search is never truncated.
