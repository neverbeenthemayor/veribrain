# VeriBrain — Active Quality Gate & Defect Register

- **Owner:** Chief Quality Engineer (CQE) · **Release Baseline:** `PRG-7` (`v1.7.2` hotfix, `2026-12-08`)
- **Separation of Duties:** CQE owns `QUALITY.md`, Golden Context Eval verification (`tests/golden/**`), Stage 2 Colab benchmarks, and developer personas (`docs/qa-user-personas.md`); NEVER edits `src/**`, `tests/unit/**`, or `benchmarks/**`.

## 1. Release Gate Bar (`v1.7.2`)
- **Automated CI (Node 24):** `npm audit --omit=dev` (`& --audit-level=high`), `npx tsc --noEmit`, `npm run lint` (`0` warnings), `npm run build`, `npm test` (`29/29` Vitest Golden + Unit suites), Linux `RT-PRV-18` red-team (`129/129`), `dist/cli.js` LF shebang, `veribrain eval --strict`, `veribrain check-citations`, `npm publish --dry-run` (`0` warnings), and `bootstrap_startup.py --verify .`.
- **Verification Pillars:**
  1. **5 `$0` Golden Context Evals (`eval-1..5`):** Byte-identical Zone A prefix SHA-256; zero silent `P0`/`P1` truncation (`exit 3`); stale exclusion; fail-closed PII/secret quarantine (`exit 2`); `<untrusted_hint>` injection containment.
  2. **Stage 2 Wind Tunnel & Stage 3–4 (`mcp-stdio`, `prg1`–`prg2`):** Warm compile `p95 < 15 ms`, `129/129` red-team (`0%` escape), Gemini 4 AI Studio / Colab (`10/10`), real `stdio` MCP (`7` tools, `p95=4.728 ms`), `decide`/`sign`/`promote`, `Zone A0+A1`, `attest-test`, `check-citations`, `env-ttl`, `retro`, `diff`.
  3. **PRG-3..6 Telemetry, Doctor, Prune & Fleet (`prg3`–`prg6`):** Opt-in `.metrics.jsonl` + `stats` + `stats --repos` + `veribrain_stats` (`7th` tool); read-only `doctor` (`L0`–`L4`); human-only `prune` (`>= 4,096 B` scar recovery & rollback).
  4. **PRG-7 Bundle & Tarball Guard (`prg7-bundle-packaging.test.ts`, `prg7-v1.7.test.ts`):** Air-gapped standalone bundle execution (`node <bundle>/dist/cli.js --version` & `7`-tool MCP from isolated cwd), deterministic `manifest.sha256.json`, hoisted/nested dep preservation, and `doctor` `package.tarball` guard.

## 2. PRG-7 (`v1.7.0` · `PM-705` + `PM-706`) Verification Sign-Off (`2026-12-07` — Verdict: `PASS`)

| Check / Suite | Verdict | Observed Evidence |
|---|---|---|
| Typecheck, Lint & Audit | `PASS` | `npx tsc --noEmit` (`0` errors), `npm run lint` (`57` files, `0` errors), `npm audit --omit=dev` & `--audit-level=high` (`0` vulns via `cross-spawn@7.1.2`). |
| Full Vitest Suite (`npm test`) | `PASS` | `29/29` test files passed, `112/112` tests passed (`quarantine.test.ts` `9/9`, `prg7-bundle-packaging.test.ts` `7/7`, `prg7-v1.7.test.ts` `1/1`, `cli-diff.test.ts` `3/3`, `prg2`–`prg6` updated `1.7.2`). |
| PRG-7 Bundle & Guard Suites | `PASS` | Proved deterministic SHA-256 manifest, zero `.brain`/`.git`/`src`/`tests`/`benchmarks` bundled, standalone isolated-cwd CLI + `7`-tool MCP, hoisted/nested dep closure & collision guard, `--dry-run` invariance, `--no-deps`, `--force` guard, agent `Exit 4`, quarantine `Exit 2`, symlink/ancestor/dep confinement (`Exit 4`), `12`-line `bundle --help`, and all `package.tarball` branches (`.npmignore` subpath negation, `"files"`, `private: true`, `--strict` `Exit 1`). |
| Red-Team, Dogfood & Docs | `PASS` | `run_redteam.mjs` `129/129` (`0%` escape, `0` leaks); `eval --strict`, `check-citations` (`35` files, `3` citations, `0` drift), `doctor` (`[PASS] package.tarball`), `bundle --out ../veribrain-offline --dry-run` (`exit 0`), `lint-text` (`0` hits on 4 updated docs), `0` broken links. |

## 3. Closed Gate Sign-Off History (`Gates 1–4` & `PRG-1`–`PRG-6`)
- **PRG-6 (`v1.6.0` — `PASS`, LIVE `5a68539`, `2026-12-06`):** `veribrain stats --repos` + General Docs (`27/27` suites / `103/103` tests, `129/129` red-team, npm `v1.6.0` & `main` synced).
- **PRG-5 (`v1.5.0` — `PASS`, LIVE `0ee1f56`, `2026-12-06`):** `veribrain prune` (`25/25` suites / `97/97` tests, `cross-spawn@7.1.2`, npm `v1.5.0`).
- **PRG-3–4 (`v1.3.0`–`v1.4.0` — `PASS`, LIVE `6d8b90c`/`01c721b`):** `stats`/`veribrain_stats` (`83/83`) & `doctor` (`90/90`).
- **PRG-1–2 & Gates 1–4 (`v1.0.0`–`v1.2.0` — `PASS`):** Live `7d51715` / `4aab244`, Linux `RT-PRV-18` Run `45621060408`, warm `p95=5.67–12.62 ms`, Gemini 4 KV-cache `73.13%` T2–T6 (`129/129` red-team).

## 4. Active Defect Register (`0` Open Defects)

| ID | Pri | Surface / Eval | Status | Summary / Pointer |
|---|---|---|---|---|
| **DEF-001** | `P1` | `loadBrain` / `compileContext` (`< 15 ms` p95) | `VERIFIED_CLOSED` | Stat-validated read cache + `--no-file-parallelism`: warm MCP `p95=4.728 ms`, latency bench `p95 < 15 ms`. |
| **DEF-002** | `P1` | `expandSubCandidates` (`src/quarantine.ts`) | `VERIFIED_CLOSED` | Splitting on `/[&:@]/` closes prose hash bypass while preserving validated `evidence_ref` allowlist (`eval-4` `12/12`). |
| **P2-G2-1** | `P2` | `scanDecodedJsonStrings` (`src/schema.ts`) | `VERIFIED_CLOSED` | Hash-ref exemption scoped strictly to top-level `observed/*.json` `evidence_ref` (`depth===1`). |
| **DEF-PRG7-1** | `P1` | `runCliEntrypoint` (`src/cli.ts`, POSIX CI) | `VERIFIED_CLOSED` | Replaced `process.exit(...)` with `process.exitCode` so ~724 KB `bundle --format json` drains cleanly on Linux (`v1.7.1`, regression test, `16 MiB` `maxBuffer`; CQE `PASS`). |
| **DEF-PRG7-2** | `P1` | Path-option quarantine (`src/quarantine.ts`, `bundle.ts`, POSIX) | `VERIFIED_CLOSED` | Hardened `assertPathOptionQuarantineClean` (16..24 transitions, compact/multi-slash AWS keys, `://`/NFKC/control gates) + `configs/*` path allowlist (`v1.7.2`, `112/112`; Security & CQE `PASS`). |
