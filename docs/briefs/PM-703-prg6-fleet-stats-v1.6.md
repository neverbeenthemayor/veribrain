# Brief: PM-703 (`PRG-6` · `v1.6.0` — `veribrain stats --repos <csv>` Fleet ROI Rollup)

- **Gate:** Post-Release Gate 6 (`PRG-6`, `v1.6.0`, release train `pre-staging` -> `staging` -> `main`)
- **Features:** `PM-703` (`veribrain stats --repos <csv>`, human-only read-only fleet rollup) + General-Audience GitHub Documentation Modernization
- **Story Points & Priority:** `3 pts` · `P1` · **ICE:** `0.64` (`4 x 4 x 5 / 125`)
- **Deferred:** `PM-505` (calibrated tokenizer profiles, `3 pts`) remains `PARKED`.
- **Owners:** Author: `Builder` · Verifiers: `Security`, `CQE`, `CIE`, `CUDE`, `Bench`, `CFOE` (zero self-verification)

---

## 1. Customer Problem

Teams adopting VeriBrain across multiple repositories already track single-repo `$0` ROI, Zone `A0` prefix reuse, and baseline doc compression via `veribrain stats`. Operators managing multiple local clones have no read-only way to aggregate those metrics into a single portfolio view without writing ad-hoc scripts — and any multi-repo reader must stay strictly confined, read-only, and closed to agent-mode invocation so prompt-injected agents cannot enumerate sibling repositories.

---

## 2. Requirements & Design Decisions

### A. Command & Library Surface (`v1.6.0`)
- **Syntax:** `veribrain stats --repos <csv> [--since 30d|7d|24h|all] [--format text|md|json] [--baseline-paths <csv>]`
- **Scope:** CLI + library exports (`MAX_FLEET_REPOS = 20`, `FleetStatsOptions`, `FleetRepoStatsEntry`, `FleetStatsResult`, `runFleetStats`, `formatFleetStatsText`, `formatFleetStatsMarkdown`).
- **No New MCP Tool:** MCP tool count remains strictly `7`; `veribrain_stats` remains strictly single-repo confined. Zero new runtime dependencies (`$0.00/mo`).
- **Flag Compatibility (`Exit 1`):** Reject `--repos` combined with `--enable`, `--disable`, `--reset`, `--brain-dir`/`--brain`, or `--repo-root` (`Exit 1`). Reject empty `--repos` CSV or `> 20` raw entries (`Exit 1`).

### B. Security, Provenance & Confinement (`Exit 4` / `Exit 2` / `Exit 1`)
- **Human-Only Enforcement (`Exit 4`):** Both pre-flag guard in `src/cli.ts` (`!hasHelpOrVersion && isAgentEnvironment(envVars) && peekCliCommand(argv) === "stats" && (hasStatsMutatorFlag || hasStatsReposFlag)`) AND `isAgentEnvironment(envVars)` inside `runFleetStats()` refuse agents with `Exit 4` (`agent_fleet_stats_denied`). Single-repo read-only `veribrain stats` stays allowed in agent mode & MCP.
- **Quarantine-First Flag Scan (`Exit 2`):** Quarantine-check raw `--repos`, `--since`, `--format`, and `--baseline-paths` values BEFORE enum/empty/limit validation (`Exit 2` wins over `Exit 1`, zero raw/truncated reflection).
- **Pre-Stat & Canonical Path Confinement (`Exit 4` / `Exit 1`):**
  1. For each trimmed CSV entry: reject control/bidi chars, `isUncOrDevicePath`, or `isBlockedSystemOrIsolationPath` (honoring `VERIBRAIN_ISOLATION_SEGMENTS`) BEFORE `lstatSync` (`Exit 4`, zero raw path echo).
  2. Call `lstatSync(resolvedRepo)`: `ENOENT` -> `Exit 1` (`REPO_ROOT_NOT_FOUND`, zero raw path echo); `ENOTDIR` / symlink / non-directory / Windows non-directory ancestor -> `Exit 4`.
  3. Call `realpathSync(resolvedRepo)` and re-check `isUncOrDevicePath` and `isBlockedSystemOrIsolationPath` (`Exit 4`). Real non-symlink repos inside OS mount symlinks remain supported.
- **Deduplication & Zero Raw Path Leakage:** Deduplicate identical canonical `realRepoRoot` entries in first-seen order. Never emit raw absolute filesystem paths in `text`, `md`, `json`, or errors; render sanitized display labels (`path.basename(realRepoRoot)`, deterministically disambiguated as `<name>#2`, `<name>#3` on collisions). Quarantine-scan all target repo outputs and `assertQuarantineClean(..., { allowHashRefExemption: false })` across `text`, `md`, and `json`. Zero disk writes in any target repo.

### C. Exact Weighted Fleet Math & UX
- **Single-Repo Core Refactor:** Share an internal helper in `src/commands/stats.ts` returning both `StatsResult` and exact unrounded sums (`sumA0`, `sumA`, `sumB`, `sumTotal`, `sumMs`, active baseline opportunity vs active compiled tokens) so fleet averages and compression ratios have zero average-of-averages drift.
- **No False Cross-Repo KV Pooling:** Scope unique Zone `A0` keys by `(repo, zone_a0_sha256)` and sum per-repo `estimated_cache_discount_tokens_at_90pct`; never pool identical starter hashes across distinct repositories.
- **Weighted Compression:** Compute `weighted_compression_ratio_pct` strictly across repos with `compiles_total > 0 && baseline_docs_tokens_est > 0` (`((sumOpportunity - sumActiveCompiled) / sumOpportunity) * 100`, clamped `0..100`, `1` decimal; `null` when zero active baseline opportunity). Include explicit `FLEET_METHODOLOGY_NOTE`.
- **Help & Output Budgets:** `stats --help` `<= 12` lines (`<= 80` cols, plain ASCII); global `--help` `<= 20` lines; `formatFleetStatsText` `<= 80` cols plain ASCII; release version bumped cleanly to `1.6.0`.

---

## 3. Acceptance Bar

1. `npm run build && npm run typecheck && npm run lint && npm test` green; `129/129` red-team; `eval --strict`, `check-citations`, `doctor`, `prune --dry-run`, and `stats --repos . --format text` exit `0`.
2. Unit + golden tests verify weighted math (zero avg-of-avgs drift), zero-compile/disabled repos, deduplication + collision labels (`app`, `app#2`), agent-mode `Exit 4`, incompatible flags `Exit 1`, `> 20` cap `Exit 1`, quarantine `Exit 2` precedence, symlink/UNC/blocked/isolation `Exit 4` and `ENOENT` `Exit 1` with zero raw path echo, and full read-only invariance.
3. General-audience GitHub documentation (`README.md`, `docs/user-guide.md`, `docs/user-guide-plain-english.md`, `docs/mcp-clients.md`, `CONTRIBUTING.md`) modernized to `v1.6.0` with `check-citations` passing and `6/6` Chief sign-off (`0` open `P0`–`P2`).
