# Remembered-post search lab

**Keep strict search as the default.** Try a separate, opt-in “similar wording” action next, not automatic fusion on every keystroke. Potion found seven of eight zero-overlap memories in five results. Equal-weight fusion found the same seven but usually pushed them lower. MiniLM improved their order, at the cost of indexing everything or embedding a candidate pool per query. None of these results establishes real archive quality.

## Separate public snapshot experiment

For an explicitly authorized, read-only public account trial only. This is separate from the synthetic server below. No sign-in, bookmarks, incoming reply crawl, follow graph, existing browser data or transformer indexing. The snapshot is sensitive even though its source records are public.

1. From the project root, `D=$(mktemp -d /tmp/local-search.XXXXXXXX)`. Create a private `$D/config.json` with `did` and `pds` strings from the verified public DID document. `pds` must be the HTTPS origin without a trailing slash. Never put the config, snapshot, queries or results in the repo.
2. `pnpm lab:public import "$D"` once. The existing checked repository reader uses the PDS head and attempts one Hubble STAR-lite or PDS CAR body. Public AppView `getPosts` sees requested subject URIs, 25 per sequential batch. At most 12,500 distinct post subjects, 175 ms between batches plus request time, up to three attempts with backoff. After transient failure rerun in the same directory to reuse completed pages. Never change accounts or refresh in place. The command prints only aggregate coverage. Moderation covers (including signed-out warnings), missing, malformed, oversized and textless views are excluded. This does not apply personalized moderation settings. A snapshot can become stale, including after deletion.
3. `pnpm lab:public serve "$D"`, then open <http://127.0.0.1:58440/>. Paste the temporary code from `$D/key.txt`. The code rotates on server restart. Strict works immediately. **Load Potion** explicitly downloads the pinned files or reads the model cache, then embeds post bodies locally (fallback to indexed media or quote description). **Compare** shows the first ten of each list. Select a result to compare its vector with other posts under the last search's hard constraints. Excludes itself. Use `in:posts is:reply` for outgoing replies. Blank or filter-only queries list newest posts. No query or result history is saved.
4. **Lock** drops the worker, results and vectors. **Clear model files** also deletes the local model cache. Stop the foreground server with Ctrl+C, close the tab, then remove the specific temporary directory and all its contents. Files are not encrypted. The server binds to loopback only, serves a fixed in-memory asset map and requires a same-origin POST with the local code for the no-store snapshot. No CORS, filesystem browser or remote proxy. Use a trusted browser without extensions that read page content.

## Run the synthetic lab

From the app root with Node 24 and pnpm 12.28.0:

```sh
pnpm install --frozen-lockfile
pnpm lab
```

Open <http://127.0.0.1:58436/lab/semantic/>. This is a separate loopback Vite server, not a SvelteKit route. Try `bicycle theft` or pick an example and **Compare**. Click a result to search using its text without returning itself. **Benchmark** tests the currently enabled modes. Expand a group to see each target and its rank. The 10k button tests only the first two or four modes, depending on whether Potion is loaded.

1. Strict (Newest) and BM25 need no model files.
2. Load Potion to add static similarity and hybrid retrieval.
3. Load MiniLM to rerank up to 12 hybrid candidates without building a full transformer index.
4. Index all with MiniLM for a sixth, independent baseline. Then benchmark again.

Stop resets the worker. Hiding the tab during a run cancels it. Clear models also deletes the lab Cache Storage bucket. No model files are committed. Only six pinned public assets are cached, with SHA-256 checks on both weight files. Loading contacts Hugging Face and its delivery network, disclosing network address, request origin and model choice. Fetch omits credentials and referrers. ONNX Runtime and its WASM binary are served locally. No inference service, account access, sync, recents, query parameters, analytics or persistent vectors. This synthetic worker only indexes the fictional corpus. A separate dev origin deliberately cannot see the signed-in archive; accessing that safely would require session change, moderation, membership, provider and deletion handling. Don't point this lab at a real archive.

### Reproduce with disposable Chromium profiles

Stop `pnpm lab` first (Vite locks its dev cache). `LAB_MODELS=1` explicitly opts into model downloads for each browser context. Without it, external downloads in the failure test are intercepted and the suite exercises offline lexical modes only.

```sh
pnpm exec playwright install chromium --only-shell
pnpm exec vitest run tests/semantic.test.ts
mkdir -p /tmp/bluesky-semantic-lab
SEMANTIC_LAB=1 TEST_PORT=58437 LAB_MODELS=1 SHOTS=/tmp/bluesky-semantic-lab pnpm exec playwright test --workers=1
```

The desktop test saves `metrics.json` (numeric IDs, ranks, candidate flags and timings, no query text) plus screenshots. The first samples are lexical only; use the 288-sample block for all six modes, then the 192-sample speed run. `target` is the index in `corpus()`, rank zero is a miss. Phone is viewport emulation, not a phone CPU test.

## Method

- `corpus.ts`: 48 pre-labelled original queries, one intended post and four hand-written distractors each, all 240 posts searched together. Eight queries per kind. Synthetic dates, authors, collection overlaps and provider assignments. No parameter fitting or test-driven model selection. No independent validation set. If tuning, freeze these as development cases and write fresh held-out cases before comparing.
- Production `indexPost`, `parse`, `predicate` and Newest comparator, one entry per URI. For non-strict modes only, unquoted positive words are optional. Quoted phrases, exclusions and recognized filters constrain every list before ranking. No following graph is fetched. Filter-only searches return Newest. BM25 uses folded Unicode word tokens including indexed author fields, global document frequencies, k1 1.2, b 0.75. No stemming. Embeddings use post text only. All vector scores are flat normalized dot products, Float32. Rank ties use Newest.
- Hybrid sums `1/(20 + rank)` across the first 50 results of each lexical and static list. Rerank sorts its first 12 by independent MiniLM similarity, not a cross-encoder. Each cold run embeds the entire candidate pool from scratch even with a full index present. An immediate second run recomputes retrieval and both query embeddings but reuses just that pool, an optimistic 100% hit scenario. The cache is then discarded. No timing subtraction.
- Each mode redoes query parsing and scoring. One warm model per kind; document indexes shared where appropriate. Timings inside the worker, one pass in fixed order, excluding model load, index construction, messaging and rendering. Nearest-rank percentiles. Browser timer resolution, JIT, background load and short texts matter. MRR averages reciprocal rank over the returned list, missing = zero, so truncated lists can differ from full scans. Hit@k means the intended URI appears in the first k. No credit for plausible alternatives.

### Models

- [minishlab/potion-base-8M](https://huggingface.co/minishlab/potion-base-8M/tree/bf8b056651a2c21b8d2565580b8569da283cab23), MIT. Static 256-dimensional token lookup, skip unknowns and special tokens, sum and normalize. Smaller than the prior 131 MB retrieval model, more capacity than the [2M variant](https://huggingface.co/minishlab/potion-base-2M); comparable with the earlier experiment.
- [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/751bff37182d3f1213fa05d7196b954e230abad9), Apache-2.0. Quantized ONNX weights, one unpadded sentence at a time, max 256 tokens, mean pooling and normalization, 384 dimensions. Comparable model size to Arctic XS, smaller than BGE small q8, symmetric for query and similar-post use. Both chosen models are English-oriented. No GPU requirement. `@huggingface/tokenizers` 0.2.0 and `onnxruntime-web` 1.31.1 (one WASM thread). No additional Int8 vector compression: 10k static vectors occupy just 10.24 MB of raw floats here; measure quality before trading precision at larger scales.

## One measured run

Apple M1 Pro, Chromium 160.0.8195.19 headless, desktop viewport, Vite dev. File times include cache writes and weight checks. Host load varied. Decimal MB.

| Mode              | Hit@5 | Hit@10 |  MRR | Query p50 / p95 ms |
| ----------------- | ----: | -----: | ---: | -----------------: |
| Strict            | 50.0% |  50.0% | .436 |          0.1 / 0.2 |
| BM25              | 52.1% |  52.1% | .446 |          0.1 / 0.3 |
| Potion            | 85.4% |  89.6% | .552 |          0.3 / 1.0 |
| Hybrid            | 81.3% |  85.4% | .508 |          0.3 / 0.9 |
| Rerank, cold pool | 85.4% |  87.5% | .624 |      107.7 / 163.6 |
| MiniLM full       | 85.4% |  89.6% | .649 |          5.8 / 9.3 |

Candidate recall@12: **42/48 (87.5%)**. Candidate embedding alone took 101.8 / 153.2 ms p50 / p95. Warm rerank took 6.4 / 9.3 ms including retrieval. The full model's faster query time requires paying the full index cost first.

Each cell below is **hits at 5 / hits at 10 / MRR** for eight memories; last column is candidate hits at 12.

| Kind           | Strict    | BM25      | Potion   | Hybrid   | Rerank   | MiniLM   | Pool |
| -------------- | --------- | --------- | -------- | -------- | -------- | -------- | ---: |
| Exact          | 8/8/1.000 | 8/8/1.000 | 8/8/.917 | 8/8/.938 | 8/8/.938 | 8/8/.938 |    8 |
| Name           | 8/8/.760  | 8/8/.760  | 8/8/.698 | 8/8/.698 | 8/8/.719 | 8/8/.719 |    8 |
| Paraphrase     | 0/0/.000  | 0/0/.000  | 7/7/.376 | 7/7/.245 | 8/8/.629 | 8/8/.629 |    8 |
| Noisy          | 0/0/.000  | 1/1/.042  | 6/8/.278 | 4/6/.169 | 6/6/.442 | 7/7/.578 |    6 |
| Filter         | 5/5/.479  | 5/5/.500  | 7/7/.605 | 7/7/.563 | 7/7/.729 | 7/8/.747 |    7 |
| German / mixed | 3/3/.375  | 3/3/.375  | 5/5/.439 | 5/5/.437 | 4/5/.287 | 3/4/.284 |    5 |

- `bicycle theft` → “Someone stole my bike outside the bakery this morning.” Strict and BM25 missed, Potion ranked it second, fusion fourth, MiniLM first. `cheap airfare` → the Madrid flight ranked 11th with hybrid and fifth after reranking.
- `somebody mapped all the quiet places` → the sensory-break map was fourth with Potion but 15th after fusion, outside reranking. Full MiniLM put it first. `night train Vienna` fell from first to second in hybrid. `rent increase` → “Mieterhöhung” was 177th even with full MiniLM.
- Potion files 30.92 MB in 5.16 s, setup including warm-up 19 ms, 240 posts in 7.3 ms. MiniLM files 23.68 MB in 3.14 s, setup 1.51 s including local runtime load (14.85 MB WASM), 240 posts in 2.27 s (106/s). Model cache payload 54.61 MB. Raw vectors by dimensions: 246 kB static, 369 kB full, up to 18 kB temporary pool. These exclude JS maps, strings, indexes and WASM allocations, not measured peak RAM.
- **Speed check only:** 10,000 synthetic texts with repetitive templated distractors, lexical setup 62 ms, Potion indexing 223 ms. p50 / p95 ms: strict 3.2 / 4.7, BM25 3.7 / 7.3, Potion 12.7 / 17.2, hybrid 13.9 / 18.9. Templates amplify near-duplicates and can crowd out targets. These timings do not predict a production archive, longer posts, downloads on other networks or phone performance.
