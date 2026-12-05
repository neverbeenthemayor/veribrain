# VeriBrain — Active Quality Gate & Defect Register

- **Owner:** Chief Quality Engineer (CQE) · **Release Baseline:** `PRG-5` (`v1.5.0`, `2026-12-06`)
- **Separation of Duties:** CQE owns `QUALITY.md`, Golden Context Eval verification (`tests/golden/**`), Stage 2 Colab benchmarks, and developer personas (`docs/qa-user-personas.md`); NEVER edits `src/**`, `tests/unit/**`, or `benchmarks/**`.

## 1. Release Gate Bar (`v1.5.0`)
- **Automated CI (Node 24):** `npm audit --omit=dev` (`& --audit-level=high`), `npx tsc --noEmit`, `npm run lint` (`0` warnings), `npm run build`, `npm test` (`25/25` Vitest Golden + Unit suites), Linux `RT-PRV-18` red-team (`129/129`), `dist/cli.js` LF shebang, `veribrain eval --strict`, `veribrain check-citations`, `npm publish --dry-run` (`0` warnings), and `bootstrap_startup.py --verify .`.
- **Verification Pillars:**
  1. **5 `$0` Golden Context Evals (`eval-1..5`):** Byte-identical Zone A prefix SHA-256; zero silent `P0`/`P1` truncation (`exit 3`); stale exclusion; fail-closed PII/secret quarantine (`exit 2`); `<untrusted_hint>` injection containment.
  2. **Stage 2 Wind Tunnel & Stage 3–4 (`mcp-stdio`, `prg1`–`prg2`):** Warm compile `p95 < 15 ms`, `129/129` red-team (`0%` escape), Gemini 4 AI Studio / Colab (`10/10`), real `stdio` MCP (`7` tools), `decide`/`sign`/`promote`, `Zone A0+A1`, `attest-test`, `check-citations`, `env-ttl`, `retro`, `diff`.
  3. **PRG-3 Telemetry & PRG-4 Doctor (`prg3`–`prg4`):** Opt-in `.metrics.jsonl` + `stats` + `veribrain_stats` (`7th` tool); read-only `doctor` (`L0`–`L4` maturity, full-tree SHA-256 invariance, `Exit 4` pre-read confinement).
  4. **PRG-5 Expired Hygiene (`prg5-v1.5.test.ts`, `prg5-prune.test.ts`):** Human-only `veribrain prune` (`Exit 4`), `--dry-run` SHA-256 invariance, `nowMs > expiresMs` boundary parity, `>= 4,096 B` scar overrun recovery, HTML-comment safety & round-trip check, mirror pre-flight & full rollback.

## 2. PRG-5 (`v1.5.0` · `PM-704`) Verification Sign-Off (`2026-12-06` — Verdict: `PASS`)

| Check / Suite | Verdict | Observed Evidence |
|---|---|---|
| Typecheck, Lint & Audit | `PASS` | `npx tsc --noEmit` (`0` errors), `npm run lint` (`52` files, `0` errors), `npm audit --omit=dev` & `--audit-level=high` (`0` vulns via `cross-spawn@7.1.2`). |
| Full Vitest Suite (`npm test`) | `PASS` | `25/25` test files passed, `97/97` tests passed (`prg5-prune.test.ts` `6/6`, `prg5-v1.5.test.ts` `1/1`, `cli-diff.test.ts` `3/3`, `prg2-v1.2.test.ts` `5/5`). |
| PRG-5 Golden & Unit Suites | `PASS` | Proved `--dry-run` SHA-256 invariance, selective `--tier`/`--env` pruning, `nowMs === expiresMs` vs `+1 ms`, `>= 4,096 B` scar recovery & over-budget refusal, preamble/standalone HTML comment preservation & cross-boundary rejection, mirror pre-flight (`Exit 4`) & atomic rollback (`hashDirectoryTree`), symlink-parent OS mount compatibility (`P2-PRG5-1`), post-`resolveBrainPaths` blocked path guard (`P2-PRG5-2`), agent `Exit 4`, flag quarantine `Exit 2`, and `11`-line `prune --help`. |
| Red-Team & Dogfood Checks | `PASS` | `run_redteam.mjs` `129/129` (`0%` escape, `0` leaks); `eval --strict`, `check-citations`, `doctor`, and `prune --dry-run` `exit 0`. |

## 3. Closed Gate Sign-Off History (`Gates 1–4` & `PRG-1`–`PRG-4`)
- **PRG-4 (`v1.4.0` — `PASS`, `2026-11-28`):** `23/23` suites (`90/90`), `129/129` red-team, `6/6` Chiefs (`0` open `P0`–`P2`), live at `01c721b` + tag `v1.4.0` + `veribrain@1.4.0` on npm & `main`.
- **PRG-3 (`v1.3.0` — `PASS`, `2026-11-28`):** `21/21` suites (`83/83`), `129/129` red-team, `6/6` Chiefs (`0` open `P0`–`P2`), live at `6d8b90c` + tag `v1.3.0` + npm `v1.3.0`.
- **PRG-2 (`v1.2.0` — `PASS`, `2026-11-27`):** `19/19` suites (`77/77`), `129/129` red-team, `6/6` Chiefs (`0` open `P0`–`P3`), live at `4aab244` + npm `v1.2.0`.
- **PRG-1 & Gates 1–4 (`v1.0.0`–`v1.1.0` — `PASS`, `2026-11-25..26`):** `17/17` (`67/67`), Linux `RT-PRV-18` Run `45621060408`, warm `p95=5.67–12.62 ms`, Gemini 4 KV-cache `73.13%` T2–T6.

## 4. Active Defect Register (`0` Open Defects)

| ID | Pri | Surface / Eval | Status | Summary / Pointer |
|---|---|---|---|---|
| **DEF-001** | `P1` | `loadBrain` / `compileContext` (`< 15 ms` p95) | `VERIFIED_CLOSED` | Stat-validated read cache + `--no-file-parallelism`: warm MCP `p95=4.728 ms`, latency bench `p95 < 15 ms`. |
| **DEF-002** | `P1` | `expandSubCandidates` (`src/quarantine.ts`) | `VERIFIED_CLOSED` | Splitting on `/[&:@]/` closes prose hash bypass while preserving validated `evidence_ref` allowlist (`eval-4` `12/12`). |
| **P2-G2-1** | `P2` | `scanDecodedJsonStrings` (`src/schema.ts`) | `VERIFIED_CLOSED` | Hash-ref exemption scoped strictly to top-level `observed/*.json` `evidence_ref` (`depth===1`). |
