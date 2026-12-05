# VeriBrain — Active Quality Gate & Defect Register

- **Owner:** Chief Quality Engineer (CQE) · **Release Baseline:** `PRG-6` (`v1.6.0`, `2026-12-06`)
- **Separation of Duties:** CQE owns `QUALITY.md`, Golden Context Eval verification (`tests/golden/**`), Stage 2 Colab benchmarks, and developer personas (`docs/qa-user-personas.md`); NEVER edits `src/**`, `tests/unit/**`, or `benchmarks/**`.

## 1. Release Gate Bar (`v1.6.0`)
- **Automated CI (Node 24):** `npm audit --omit=dev` (`& --audit-level=high`), `npx tsc --noEmit`, `npm run lint` (`0` warnings), `npm run build`, `npm test` (`27/27` Vitest Golden + Unit suites), Linux `RT-PRV-18` red-team (`129/129`), `dist/cli.js` LF shebang, `veribrain eval --strict`, `veribrain check-citations`, `npm publish --dry-run` (`0` warnings), and `bootstrap_startup.py --verify .`.
- **Verification Pillars:**
  1. **5 `$0` Golden Context Evals (`eval-1..5`):** Byte-identical Zone A prefix SHA-256; zero silent `P0`/`P1` truncation (`exit 3`); stale exclusion; fail-closed PII/secret quarantine (`exit 2`); `<untrusted_hint>` injection containment.
  2. **Stage 2 Wind Tunnel & Stage 3–4 (`mcp-stdio`, `prg1`–`prg2`):** Warm compile `p95 < 15 ms`, `129/129` red-team (`0%` escape), Gemini 4 AI Studio / Colab (`10/10`), real `stdio` MCP (`7` tools, `p95=4.728 ms`), `decide`/`sign`/`promote`, `Zone A0+A1`, `attest-test`, `check-citations`, `env-ttl`, `retro`, `diff`.
  3. **PRG-3..5 Telemetry, Doctor & Prune (`prg3`–`prg5`):** Opt-in `.metrics.jsonl` + `stats` + `veribrain_stats` (`7th` tool); read-only `doctor` (`L0`–`L4`); human-only `prune` (`>= 4,096 B` scar recovery & rollback).
  4. **PRG-6 Fleet Stats & General Docs (`prg6-fleet-stats.test.ts`, `prg6-v1.6.test.ts`):** Human-only read-only `stats --repos <csv>`, exact compile-weighted rollup (no avg-of-avgs drift, per-repo `A0` scoping), confinement/quarantine gates, and verified `v1.6.0` public documentation.

## 2. PRG-6 (`v1.6.0` · `PM-703` + Docs) Verification Sign-Off (`2026-12-06` — Verdict: `PASS`)

| Check / Suite | Verdict | Observed Evidence |
|---|---|---|
| Typecheck, Lint & Audit | `PASS` | `npx tsc --noEmit` (`0` errors), `npm run lint` (`54` files, `0` errors), `npm audit --omit=dev` & `--audit-level=high` (`0` vulns via `cross-spawn@7.1.2`). |
| Full Vitest Suite (`npm test`) | `PASS` | `27/27` test files passed, `103/103` tests passed (`prg6-fleet-stats.test.ts` `5/5`, `prg6-v1.6.test.ts` `1/1`, `cli-diff.test.ts` `3/3`, `prg2`–`prg5` updated `1.6.0`). |
| PRG-6 Fleet & Confinement Suites | `PASS` | Proved weighted rollup math, per-repo `(repo, zone_a0_sha256)` scoping, canonical dedup + collision labels (`app`, `app#2`, `app#3`), read-only SHA-256 invariance, `> 20` cap / empty CSV / incompatible flags (`Exit 1`), agent `Exit 4`, raw-flag quarantine (`Exit 2`), baseline segment walk & symlink-ancestor confinement (`Exit 4`), corrupt `.metrics.jsonl` rollup, `12`-line `stats --help`, and `20`-line `--help`. |
| Red-Team, Dogfood & Docs | `PASS` | `run_redteam.mjs` `129/129` (`0%` escape, `0` leaks); `eval --strict`, `check-citations` (`35` files, `3` citations, `0` drift), `doctor`, `prune --dry-run`, `stats --repos .`, `lint-text` (`0` violations across 5 rewritten docs), and `0` broken relative links (`Bench`, `CQE`, `CUDE`, `Security` verified). |

## 3. Closed Gate Sign-Off History (`Gates 1–4` & `PRG-1`–`PRG-5`)
- **PRG-5 (`v1.5.0` — `PASS`, LIVE `0ee1f56`, `2026-12-06`):** `veribrain prune` (`25/25` suites / `97/97` tests, `129/129` red-team, `cross-spawn@7.1.2`, npm `v1.5.0` & `main` synced).
- **PRG-4 (`v1.4.0` — `PASS`, LIVE `01c721b`, `2026-11-28`):** `veribrain doctor` (`23/23` suites / `90/90` tests, npm `v1.4.0`).
- **PRG-3 (`v1.3.0` — `PASS`, LIVE `6d8b90c`, `2026-11-28`):** `veribrain stats` + `veribrain_stats` (`21/21` suites / `83/83` tests, npm `v1.3.0`).
- **PRG-1–2 & Gates 1–4 (`v1.0.0`–`v1.2.0` — `PASS`, `2026-11-25..27`):** Live `7d51715` / `4aab244`, Linux `RT-PRV-18` Run `45621060408`, warm `p95=5.67–12.62 ms`, Gemini 4 KV-cache `73.13%` T2–T6 (`129/129` red-team).

## 4. Active Defect Register (`0` Open Defects)

| ID | Pri | Surface / Eval | Status | Summary / Pointer |
|---|---|---|---|---|
| **DEF-001** | `P1` | `loadBrain` / `compileContext` (`< 15 ms` p95) | `VERIFIED_CLOSED` | Stat-validated read cache + `--no-file-parallelism`: warm MCP `p95=4.728 ms`, latency bench `p95 < 15 ms`. |
| **DEF-002** | `P1` | `expandSubCandidates` (`src/quarantine.ts`) | `VERIFIED_CLOSED` | Splitting on `/[&:@]/` closes prose hash bypass while preserving validated `evidence_ref` allowlist (`eval-4` `12/12`). |
| **P2-G2-1** | `P2` | `scanDecodedJsonStrings` (`src/schema.ts`) | `VERIFIED_CLOSED` | Hash-ref exemption scoped strictly to top-level `observed/*.json` `evidence_ref` (`depth===1`). |
