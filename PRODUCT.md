# VeriBrain — Master Product Hub & Active Register

- **Owner:** Ian Mayor (`@neverbeenthemayor`) · **Release:** **`v1.6.0` (`2026-12-06`)** (`PRG-6` cut ready on `pre-staging` · `Playbook v2.0` · `npm`: `veribrain@1.5.0` live (`0ee1f56`, `main` synced))
- **Pitch:** Zero-dollar deterministic, provenance-verified context compiler and local stdio MCP shared brain for multi-agent engineering.
- **Stack:** TypeScript 5.x + Node.js 24 LTS (ESM) + Vitest + Git/GitHub Actions + Local `stdio` MCP (`@modelcontextprotocol/sdk`) + Google Colab / AI Studio + `gdocs`/`gslides`
- **GitHub:** `https://github.com/neverbeenthemayor/veribrain` (Public · `main` / `staging` / `pre-staging` · Tag `v1.5.0` live, `v1.6.0` cut ready) · **Local-First CLI (Zero Cloud Hosting)**
- **Pointers:** [README](./README.md) · [RFC-001](./docs/RFC-001-veribrain-architecture.md) · [Feedback Log](./docs/feedback/customer-zero-feedback-log.md) · [PRG-6 Brief](./docs/briefs/PM-703-prg6-fleet-stats-v1.6.md) · [PRG-5 Brief](./docs/briefs/PM-704-prg5-prune-v1.5.md) · [CHANGELOG](./CHANGELOG.md)

---

## 1. Program Gate Dashboard (Weekend-Only Cadence · Cap: `15-20 pts`)

| Gate | Completed | Status | Focus |
|---|---|---|---|
| **Gates 0–4 (`v1.0.0` Launch)** | `2026-11-25` | `VERIFIED_CLOSED` | Architecture Lock, Deterministic CLI (`p95=5.67ms`), Wind Tunnel (`129/129` Red-Team, Gemini 4 `73.13%` T2–T6), `stdio` MCP, `v1.0.0` + Linux `RT-PRV-18` |
| **Post-Release Gate 1 (`PRG-1`)** | `v1.1.0` | `VERIFIED_CLOSED` | Customer-Zero DX (`PM-501`–`PM-504`, `18/20 pts`): `6/6` Chiefs, `67/67` tests, live (`7d51715`) |
| **Post-Release Gate 2 (`PRG-2`)** | `v1.2.0` | `VERIFIED_CLOSED` | Constitutional Cache & Verifier DX (`PM-601`–`PM-605`, `18/20 pts`): `6/6` Chiefs, `77/77` tests, live (`4aab244`) |
| **Post-Release Gate 3 (`PRG-3`)** | `v1.3.0` | `VERIFIED_CLOSED` | Local `$0` ROI Telemetry (`PM-701`, `3/20 pts`): `6/6` Chiefs, `83/83` tests, live (`6d8b90c`, npm `1.3.0`) |
| **Post-Release Gate 4 (`PRG-4`)** | `v1.4.0` | `VERIFIED_CLOSED` | `veribrain doctor` Guided Maturity (`PM-702`, `3/20 pts`): `6/6` Chiefs, `90/90` tests, live (`01c721b`, npm `1.4.0`) |
| **Post-Release Gate 5 (`PRG-5`)** | `v1.5.0` | `VERIFIED_CLOSED` | `veribrain prune` Expired Cleanup (`PM-704`, `2/20 pts`): `6/6` Chiefs, `97/97` tests, live (`0ee1f56`, tag `v1.5.0`, npm `1.5.0`, `main` synced) |
| **Post-Release Gate 6 (`PRG-6`)** | `v1.6.0` | `VERIFIED_CLOSED` | Fleet `stats --repos` (`PM-703`, `3/20 pts`) + General-Audience GitHub Docs: `6/6` Chiefs, `27/27` suites (`103/103` tests), `129/129` red-team, `0` open `P0`–`P2` |

---

## 2. `PRG-6` (`v1.6.0`, `3/20 pts`) & Backlog Queue ([PRG-1/2 Archives](./docs/archive/prg-1-backlog.md))

| ID | Capability (`PRG-6` · `v1.6.0` & Queue) | Pri | ICE | Pts | Status | Owner |
|---|---|---:|---:|---:|---|---|
| **PM-703** | `veribrain stats --repos <csv>` read-only human-only fleet ROI rollup + `v1.6.0` General Docs | `P1` | `0.64` | `3` | `VERIFIED_CLOSED` | Builder + Security/Bench/CUDE |
| **PM-505** | Calibrated tokenizer profiles (`--tokenizer gemini4 \| default`) | `P2` | `0.48` | `3` | `PARKED` | Bench + Builder |

*Closed `PRG-5` (`v1.5.0`, `2/20 pts` — LIVE `0ee1f56`):* `PM-704` (`veribrain prune`). *Closed `PRG-4` (`v1.4.0`, `3/20 pts` — LIVE `01c721b`):* `PM-702` (`veribrain doctor`).

---

## 3. Standing Cadence Rules
- **Register Cap:** Keep all 7 active Chief registers strictly `< 8,192 B`; archive closed stages under `docs/archive/`.
- **Weekend Isolation:** Zero weekday interrupts to external repositories (`VERIBRAIN_ISOLATION_SEGMENTS`); never write into external isolated directories.
- **Tier 1 Launch Assets:** Live Google Doc & 10-Slide Google Slides URLs tracked in [`docs/blog-outline-veribrain.md`](./docs/blog-outline-veribrain.md) and [`docs/progress-reports.md`](./docs/progress-reports.md).
