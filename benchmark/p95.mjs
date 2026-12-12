#!/usr/bin/env node
/**
 * p95 latency benchmark: cached (Redis + Kafka) vs direct (MongoDB only).
 *
 *   node benchmark/p95.mjs --base https://api.example.com --users 4 --iterations 100
 *
 * Every virtual user requests BOTH endpoints in each iteration, in random
 * order, so network drift and load hit both variants equally. Latency is
 * measured client-side to the last byte of the body (what Postman reports).
 *
 * Writes benchmark/results/<timestamp>.json and .md, and appends the markdown
 * to $GITHUB_STEP_SUMMARY when running in GitHub Actions.
 */
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    base: { type: "string", default: process.env.API_BASE_URL || "http://localhost:3000" },
    users: { type: "string", default: "4" },
    iterations: { type: "string", default: "100" },
    warmup: { type: "string", default: "10" },
    out: { type: "string", default: "benchmark/results" },
  },
});

const BASE = args.base.replace(/\/$/, "");
const USERS = Number(args.users);
const ITERATIONS = Number(args.iterations);
const WARMUP = Number(args.warmup);

// ---------------------------------------------------------------- statistics
/** Nearest-rank percentile (no interpolation), the usual definition for p95. */
export function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

function summarize(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return {
    count: s.length,
    min: s[0],
    p50: percentile(s, 50),
    p90: percentile(s, 90),
    p95: percentile(s, 95),
    p99: percentile(s, 99),
    max: s[s.length - 1],
    mean,
  };
}

// ------------------------------------------------------------------- requests
async function timedGet(path) {
  const t0 = performance.now();
  const res = await fetch(BASE + path, { headers: { "cache-control": "no-cache" } });
  await res.arrayBuffer(); // include body transfer
  const ms = performance.now() - t0;
  return { ms, status: res.status, cache: res.headers.get("x-cache") };
}

async function resolveBookId() {
  const res = await fetch(`${BASE}/api/v1/books/direct/allBooks`);
  if (res.status === 429) throw new Error("Rate limited by the gateway (HTTP 429). Raise RATE_LIMIT_MAX_REQUESTS.");
  if (!res.ok) throw new Error(`GET /direct/allBooks -> HTTP ${res.status}. Is the book-service deployed with the /direct routes?`);
  const books = await res.json();
  if (!Array.isArray(books) || !books.length) throw new Error("Catalog is empty: upload at least one book first.");
  return books[0].id;
}

// ---------------------------------------------------------------------- main
const bookId = await resolveBookId();

const scenarios = [
  { name: "List books", cached: "/api/v1/books/allBooks", direct: "/api/v1/books/direct/allBooks" },
  { name: "Book by id", cached: `/api/v1/books/${bookId}`, direct: `/api/v1/books/direct/${bookId}` },
];

const samples = {};
const errors = {};
const cacheHeaders = {};
for (const sc of scenarios) {
  for (const variant of ["cached", "direct"]) {
    const key = `${sc.name}|${variant}`;
    samples[key] = [];
    errors[key] = 0;
    cacheHeaders[key] = {};
  }
}

let rateLimited = false;

async function virtualUser() {
  for (let i = 0; i < WARMUP + ITERATIONS && !rateLimited; i++) {
    for (const sc of scenarios) {
      const order = Math.random() < 0.5 ? ["cached", "direct"] : ["direct", "cached"];
      for (const variant of order) {
        const key = `${sc.name}|${variant}`;
        try {
          const r = await timedGet(sc[variant]);
          if (r.status === 429) rateLimited = true;
          if (i < WARMUP) continue; // fills the cache and warms connections
          if (r.status !== 200) { errors[key]++; continue; }
          samples[key].push(r.ms);
          cacheHeaders[key][r.cache ?? "none"] = (cacheHeaders[key][r.cache ?? "none"] ?? 0) + 1;
        } catch {
          if (i >= WARMUP) errors[key]++;
        }
      }
    }
  }
}

console.log(`Benchmarking ${BASE} with ${USERS} concurrent users x ${ITERATIONS} iterations (+${WARMUP} warm-up)...`);
const started = new Date();
await Promise.all(Array.from({ length: USERS }, virtualUser));

if (rateLimited) {
  console.error("Aborted: the gateway returned HTTP 429. Raise RATE_LIMIT_MAX_REQUESTS or lower --iterations.");
  process.exit(1);
}

// -------------------------------------------------------------------- report
const fmt = (n) => (Number.isFinite(n) ? n.toFixed(1) : "-");
const results = scenarios.map((sc) => {
  const cached = summarize(samples[`${sc.name}|cached`]);
  const direct = summarize(samples[`${sc.name}|direct`]);
  return {
    scenario: sc.name,
    endpoints: { cached: sc.cached, direct: sc.direct },
    cached,
    direct,
    p95ReductionPct: ((direct.p95 - cached.p95) / direct.p95) * 100,
    errors: { cached: errors[`${sc.name}|cached`], direct: errors[`${sc.name}|direct`] },
    xCache: cacheHeaders[`${sc.name}|cached`],
  };
});

const md = [
  `## Book service p95 latency: Redis cache vs direct MongoDB`,
  ``,
  `Target \`${BASE}\` · ${USERS} concurrent users · ${ITERATIONS} iterations per user · ${started.toISOString()}`,
  ``,
  `| Scenario | Variant | n | p50 ms | p95 ms | p99 ms | mean ms | errors |`,
  `|---|---|---:|---:|---:|---:|---:|---:|`,
  ...results.flatMap((r) => [
    `| ${r.scenario} | direct (MongoDB) | ${r.direct.count} | ${fmt(r.direct.p50)} | **${fmt(r.direct.p95)}** | ${fmt(r.direct.p99)} | ${fmt(r.direct.mean)} | ${r.errors.direct} |`,
    `| ${r.scenario} | cached (Redis) | ${r.cached.count} | ${fmt(r.cached.p50)} | **${fmt(r.cached.p95)}** | ${fmt(r.cached.p99)} | ${fmt(r.cached.mean)} | ${r.errors.cached} |`,
  ]),
  ``,
  ...results.map(
    (r) =>
      `- **${r.scenario}:** p95 ${fmt(r.direct.p95)} ms → ${fmt(r.cached.p95)} ms ` +
      `(**${fmt(r.p95ReductionPct)}% lower**). X-Cache on cached route: ${JSON.stringify(r.xCache)}`,
  ),
  ``,
].join("\n");

console.log("\n" + md);

mkdirSync(args.out, { recursive: true });
const stamp = started.toISOString().replace(/[:.]/g, "-");
writeFileSync(`${args.out}/${stamp}.json`, JSON.stringify({ base: BASE, users: USERS, iterations: ITERATIONS, started, results }, null, 2));
writeFileSync(`${args.out}/${stamp}.md`, md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);

// Fail loudly if the cached route never actually hit Redis: the comparison would be meaningless.
const hits = results.reduce((n, r) => n + (r.xCache.HIT ?? 0), 0);
if (!hits) {
  console.error("No X-Cache: HIT responses: Redis is not being used, so this run does not measure the cache.");
  process.exit(2);
}
