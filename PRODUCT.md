# VeriBrain — Master Product Hub & Active Register

- **Owner:** Ian Mayor (`@neverbeenthemayor`) · **Release:** **`v1.5.0` (`2026-12-06`)** (`PRG-5` cut ready on `pre-staging` · `Playbook v2.0` · `npm`: `veribrain@1.4.0` live (`01c721b`, `main` synced))
- **Pitch:** Zero-dollar deterministic, provenance-verified context compiler and local stdio MCP shared brain for multi-agent engineering.
- **Stack:** TypeScript 5.x + Node.js 24 LTS (ESM) + Vitest + Git/GitHub Actions + Local `stdio` MCP (`@modelcontextprotocol/sdk`) + Google Colab / AI Studio + `gdocs`/`gslides`
- **GitHub:** `https://github.com/neverbeenthemayor/veribrain` (Public · `main` / `staging` / `pre-staging` · Tag `v1.4.0` live, `v1.5.0` cut ready) · **Local-First CLI (Zero Cloud Hosting)**
- **Pointers:** [README](./README.md) · [RFC-001](./docs/RFC-001-veribrain-architecture.md) · [Feedback Log](./docs/feedback/customer-zero-feedback-log.md) · [PRG-5 Brief](./docs/briefs/PM-704-prg5-prune-v1.5.md) · [PRG-4 Brief](./docs/briefs/PM-702-prg4-doctor-v1.4.md) · [CHANGELOG](./CHANGELOG.md)

---

## 1. Program Gate Dashboard (Weekend-Only Cadence · Cap: `15-20 pts`)

| Gate | Completed | Status | Focus |
|---|---|---|---|
| **Gates 0–4 (`v1.0.0` Launch)** | `2026-11-25` | `VERIFIED_CLOSED` | Architecture Lock, Deterministic CLI (`p95=5.67ms`), Wind Tunnel (`129/129` Red-Team, Gemini 4 `73.13%` T2–T6), `stdio` MCP, `v1.0.0` (`50.8 kB`) + Linux `RT-PRV-18` |
| **Post-Release Gate 1 (`PRG-1`)** | `v1.1.0` | `VERIFIED_CLOSED` | Customer-Zero DX (`PM-501`–`PM-504`, `18/20 pts`): `6/6` Chiefs, `67/67` tests, live (`7d51715`) |
| **Post-Release Gate 2 (`PRG-2`)** | `v1.2.0` | `VERIFIED_CLOSED` | Constitutional Cache & Verifier DX (`PM-601`–`PM-605`, `18/20 pts`): `6/6` Chiefs, `77/77` tests, live (`4aab244`) |
| **Post-Release Gate 3 (`PRG-3`)** | `v1.3.0` | `VERIFIED_CLOSED` | Local `$0` ROI Telemetry (`PM-701`, `3/20 pts`): `6/6` Chiefs, `83/83` tests, live (`6d8b90c`, npm `1.3.0`) |
| **Post-Release Gate 4 (`PRG-4`)** | `v1.4.0` | `VERIFIED_CLOSED` | `veribrain doctor` Guided Maturity (`PM-702`, `3/20 pts`): `6/6` Chiefs, `90/90` tests, live (`01c721b`, tag `v1.4.0`, npm `1.4.0`, `main` synced) |
| **Post-Release Gate 5 (`PRG-5`)** | `v1.5.0` | `VERIFIED_CLOSED` | `veribrain prune` Expired Claim/Scar Cleanup (`PM-704`, `2/20 pts`): `6/6` Chiefs, `25/25` suites (`97/97` tests), `129/129` red-team, `0` open `P0`–`P2` |

---

## 2. `PRG-5` (`v1.5.0`, `2/20 pts`) & Backlog Queue ([PRG-1/2 Archives](./docs/archive/prg-1-backlog.md))

| ID | Capability (`PRG-5` · `v1.5.0` & Queue) | Pri | ICE | Pts | Status | Owner |
|---|---|---:|---:|---:|---|---|
| **PM-704** | `veribrain prune` human-only expired `OBS`/`HYP`/`scar` cleanup & mirror sync | `P1` | `0.80` | `2` | `VERIFIED_CLOSED` | Builder + Security/Bench |
| **PM-703** | `veribrain stats --repos <csv>` multi-repo confined local fleet ROI rollup | `P2` | `0.64` | `3` | `PROPOSED` | Builder + Security |
| **PM-505** | Calibrated tokenizer profiles (`--tokenizer gemini4 \| default`) | `P2` | `0.48` | `3` | `PARKED` | Bench + Builder |

*Closed `PRG-4` (`v1.4.0`, `3/20 pts` — LIVE `01c721b`):* `PM-702` (`veribrain doctor`). *Closed `PRG-3` (`v1.3.0`, `3/20 pts` — LIVE `6d8b90c`):* `PM-701` (`veribrain stats` + `veribrain_stats`).

---

## 3. Standing Cadence Rules
- **Register Cap:** Keep all 7 active Chief registers strictly `< 8,192 B`; archive closed stages under `docs/archive/`.
- **Weekend Isolation:** Zero weekday interrupts to external repositories (`VERIBRAIN_ISOLATION_SEGMENTS`); never write into external isolated directories.
- **Tier 1 Launch Assets:** Live Google Doc & 10-Slide Google Slides URLs tracked in [`docs/blog-outline-veribrain.md`](./docs/blog-outline-veribrain.md) and [`docs/progress-reports.md`](./docs/progress-reports.md).
