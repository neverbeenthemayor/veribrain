# VeriBrain — Active Cloud, CI & Token FinOps Ledger

- **Owner:** Chief FinOps Engineer (CFOE) · **Effective Date:** `2026-11-25`
- **Hard Monthly Cash Cap:** **`<= $10.00/mo`** (Core VeriBrain CLI & MCP runtime is strictly **`$0.00/mo`**)
- **Billing Alerts:** **`$5.00 (50%)`** / **`$9.00 (90%)`** / **`$10.00 (100%)`**
- **CFOE Early-Warning Review Trigger:** **`$2.00/mo`**
- **Prepay / LLM API Guardrail:** Always keep **`Auto-reload: OFF`**; **UNANIMOUS `6/6` BAN** on nightly LLM sleep consolidation (`50k–200k` tok/night eliminated -> `$0.00`).

## 1. Zero-Dollar Runtime & Bounded Stage 2 Benchmark Budget

| Surface | Hard Configured Guardrail | Target Spend |
|---|---|---|
| **VeriBrain CLI Compiler (`Stage 1`)** | Zero runtime LLM SDK dependencies, pure local Node.js 24 (`< 15 ms`) | **`$0.00/mo`** |
| **Weekly Brain Diff (`veribrain diff`)** | Pure local Git diff + metadata parser (`<= 5` bullets, `0` LLM tokens) | **`$0.00/mo`** |
| **Local `stdio` MCP (`Stage 3`)** | Local `@modelcontextprotocol/sdk` process; zero hosted Vector DB/Cloud Run | **`$0.00/mo`** |
| **Stage 2 AI Studio Calibration** | Bounded `countTokens` + `cachedContentTokenCount` benchmark runs (`run_with_key.*`) | **`< $5.00` one-off** |
| **Stage 2 Google Colab Harness** | Included in Owner's existing Google AI Ultra subscription (no extra GPU top-up) | **`$0.00` incremental** |
| **GitHub Actions CI (`ci.yml`)** | `paths-ignore: ['docs/**', '*.md']`, concurrency cancel, `<= 5m` Node 24 job | **`$0.00` (`< 2,000` free min)** |
| **Active Chief Registers (`Ruling #9`)** | `< 8,192 B` UTF-8 byte cap enforced by CI & `bootstrap_startup.py --verify` | `~60-80%` token reduction |
| **Playbook `apphosting*.yaml` Guards** | Retained strictly at `minInstances: 0` for `--verify` compliance (not deployed) | **`$0.00/mo`** |

## 2. Weekend Gate Spend Packet (5 Lines)
1. MTD Cash vs. `$10.00` cap (`$0.00` expected in Stages 0, 1, 3, 4; `< $5.00` in Stage 2).
2. GitHub Actions CI `% of 2,000` free private min/mo.
3. Observed Gemini KV-cache hit savings (`cachedContentTokenCount / promptTokenCount`, target `80%–92%`).
4. All 7 active Chief registers verified `< 8,192 B`.
5. Binding FinOps Verdict: `APPROVED` | `OPTIMIZE_FIRST` | `REJECTED`.

## 3. Observed Gate Verdicts
- **Gates 1–4 (`2026-11-25`, `v1.0.0` Launch):** **`$0.4851 / $10.00` Nov MTD** (`$0.00` Gates 1/3/4; Gate 2 one-off live `gemini-4-hydrogen` calibration `$0.1368 + $0.1718 + $0.1765 = $0.4851`, `9.7%` of `< $5.00` cap, Arm B **`73.1%` T2–T6 / `75.0%` peak** cached vs. **`0.0%`** Arm A, `32,938` tok discounted `95%`; runtime strictly OSS `@modelcontextprotocol/sdk@1.32.2` + `zod@4.6.7`, `0` LLM SDKs/cloud/nightly jobs, `< 2%` CI free tier) — **`APPROVED`** (CFOE).
- **PRG-1–PRG-3 (`2026-11-26..28`, `v1.1.0`–`v1.3.0`):** **`$0.4851 / $10.00` Nov MTD** (`$0.00` incremental across `PM-501`–`PM-701`; `0` new runtime deps, `$0` Zone `A0`+`A1` split, `$0` opt-in `.metrics.jsonl` capped `1 KiB..10 MiB` w/ 50%-tail compaction & bounded baseline scan, `7/7` registers `< 8,192 B`) — **`APPROVED`** (CFOE).
- **PRG-4 (`2026-11-28`, `v1.4.0` `veribrain doctor`):** **`$0.4851 / $10.00` Nov MTD** (`$0.00` incremental for `PM-702` `3/20 pts`; `0` new runtime deps, `0` new MCP tools, strictly read-only `doctor.ts` w/ `recordMetrics: false` & `64 KiB` hook cap, `ci.yml` untouched) — **`APPROVED`** (CFOE).
- **PRG-5 (`2026-12-06`, `v1.5.0` `veribrain prune` — LIVE `0ee1f56`):** **`$0.00 / $10.00` Dec MTD (`$0.4851` cumulative)** (`$0.00` incremental for `PM-704` `2/20 pts`; `0` new runtime deps, `0` new MCP tools, human-only local `prune.ts` w/ flat scans, targeted rollback & `< 4,096 B` scars guard) — **`APPROVED`** (CFOE).
- **PRG-6 (`2026-12-06`, `v1.6.0` Fleet `stats --repos` & General Docs — LIVE `5a68539`):** **`$0.00 / $10.00` Dec MTD (`$0.4851` cumulative)** (`$0.00` incremental for `PM-703` `3/20 pts` + docs, `PM-505` parked; `0` new runtime deps, `7`-tool MCP unchanged, human-only read-only fleet rollup capped `<= 20` repos w/ per-repo 90% KV-cache estimate, zero cross-repo cache pooling & exact compile-weighted averages, `ci.yml` untouched, `7/7` registers `< 8,192 B`) — **`APPROVED`** (CFOE).
- **PRG-7 (`2026-12-07`, `v1.7.0` Offline `bundle` & `package.tarball` Guard):** **`$0.00 / $10.00` Dec MTD (`$0.4851` cumulative)** (`$0.00` incremental for `PM-705` + `PM-706`; `0` new runtime deps, `7`-tool MCP unchanged, human-only local `bundle.ts` w/ `--no-deps`, allowlist-only prod deps & `20k`-file/`32`-depth caps, read-only `doctor.ts` `package.tarball` guard capped `256 KiB`/`64 KiB`, `ci.yml` untouched, `7/7` registers `< 8,192 B`) — **`APPROVED`** (CFOE).
