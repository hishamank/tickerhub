#!/usr/bin/env bash
#
# Verify the published package works end-to-end: build, pack, install the
# tarball into a clean throwaway project, then exercise the CJS, ESM, and
# subpath (/sqlite, /redis) entry points and a custom provider end to end. This is the only true test that
# `exports`, `files`, and the dual build are correct for real consumers.
#
# Usage: npm run verify:package
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "▸ Building…"
npm run build >/dev/null

echo "▸ Packing…"
TARBALL="$ROOT/$(npm pack 2>/dev/null | tail -1)"
trap 'rm -f "$TARBALL"' EXIT

TMP="$(mktemp -d)"
trap 'rm -f "$TARBALL"; rm -rf "$TMP"' EXIT
cd "$TMP"

echo "▸ Installing tarball into a clean project…"
npm init -y >/dev/null 2>&1
npm install "$TARBALL" better-sqlite3 >/dev/null 2>&1

echo "▸ CJS require…"
node -e '
const { createAggregator, NoopLogger } = require("tickerhub");
const { service } = createAggregator({ logger: new NoopLogger() });
service.getRegisteredProviders().then((p) => {
  if (p.length < 12) { console.error("expected >= 12 providers"); process.exit(1); }
  console.log("  CJS OK (" + p.length + " providers)");
});
'

echo "▸ ESM import + subpaths…"
cat > verify.mjs <<'EOF'
import { createAggregator, InMemoryCache, NoopLogger } from "tickerhub";
import { openSqliteStores } from "tickerhub/sqlite";
import { RedisCache } from "tickerhub/redis";

const { configStore, healthStore, db } = await openSqliteStores(":memory:");
const { service } = createAggregator({
  logger: new NoopLogger(),
  cache: new InMemoryCache(),
  configStore,
  healthStore,
});
const providers = await service.getRegisteredProviders();
if (providers.length < 12) { console.error("expected >= 12 providers"); process.exit(1); }
if (typeof RedisCache !== "function") { console.error("RedisCache missing"); process.exit(1); }
db.close();
console.log("  ESM + /sqlite + /redis OK");

// A custom provider, end to end through the real wiring (no network).
const custom = createAggregator({
  logger: new NoopLogger(),
  priorities: { prices: ["smoke-feed"] },
  providers: [{
    name: "smoke-feed",
    requiresKey: false,
    rateLimits: {},
    reliabilityScore: 5,
    capabilities: ["prices"],
    create: () => ({
      name: "smoke-feed",
      fetchQuote: async (symbol) => ({ symbol, price: 42, timestamp: new Date() }),
    }),
  }],
});
const quote = await custom.service.getQuote("SMOKE");
const cached = await custom.service.getQuote("SMOKE");
await custom.close();
if (quote.data?.price !== 42 || quote.metadata.servedBy !== "smoke-feed") {
  console.error("custom provider did not serve the quote", quote); process.exit(1);
}
if (cached.metadata.source !== "cache" || !(cached.data.timestamp instanceof Date)) {
  console.error("cache hit lost its shape", cached); process.exit(1);
}
console.log("  custom provider + cache + close OK");
EOF
node verify.mjs

echo "✓ Package verification passed"
