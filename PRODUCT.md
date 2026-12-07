# VeriBrain — Master Product Hub & Active Register

- **Owner:** Ian Mayor (`@neverbeenthemayor`) · **Release:** **`v1.7.0` (`2026-12-07`)** (`PRG-7` cut ready on `pre-staging` · `Playbook v2.0` · `npm`: `veribrain@1.6.0` live (`5a68539`, `main` synced))
- **Pitch:** Zero-dollar deterministic, provenance-verified context compiler and local stdio MCP shared brain for multi-agent engineering.
- **Stack:** TypeScript 5.x + Node.js 24 LTS (ESM) + Vitest + Git/GitHub Actions + Local `stdio` MCP (`@modelcontextprotocol/sdk`) + Google Colab / AI Studio + `gdocs`/`gslides`
- **GitHub:** `https://github.com/neverbeenthemayor/veribrain` (Public · `main` / `staging` / `pre-staging` · Tag `v1.6.0` live, `v1.7.0` cut ready) · **Local-First CLI (Zero Cloud Hosting)**
- **Pointers:** [README](./README.md) · [RFC-001](./docs/RFC-001-veribrain-architecture.md) · [Feedback Log](./docs/feedback/customer-zero-feedback-log.md) · [PRG-7 Brief](./docs/briefs/PM-705-706-prg7-bundle-packaging-v1.7.md) · [PRG-6 Brief](./docs/briefs/PM-703-prg6-fleet-stats-v1.6.md) · [CHANGELOG](./CHANGELOG.md)

---

## 1. Program Gate Dashboard (Weekend-Only Cadence · Cap: `15-20 pts`)

| Gate | Completed | Status | Focus |
|---|---|---|---|
| **Gates 0–4 (`v1.0.0`)** | `2026-11-25` | `VERIFIED_CLOSED` | Deterministic CLI (`p95=5.67ms`), Wind Tunnel (`129/129`, Gemini 4 `73.13%` T2–T6), `stdio` MCP, `v1.0.0` |
| **Post-Release Gate 1 (`PRG-1`)** | `v1.1.0` | `VERIFIED_CLOSED` | Customer-Zero DX (`PM-501`–`PM-504`, `18/20 pts`): `6/6` Chiefs, `67/67` tests, live (`7d51715`) |
| **Post-Release Gate 2 (`PRG-2`)** | `v1.2.0` | `VERIFIED_CLOSED` | Constitutional Cache & Verifier DX (`PM-601`–`PM-605`, `18/20 pts`): `6/6` Chiefs, `77/77` tests, live (`4aab244`) |
| **Post-Release Gate 3 (`PRG-3`)** | `v1.3.0` | `VERIFIED_CLOSED` | Local `$0` ROI Telemetry (`PM-701`, `3/20 pts`): `6/6` Chiefs, `83/83` tests, live (`6d8b90c`, npm `1.3.0`) |
| **Post-Release Gate 4 (`PRG-4`)** | `v1.4.0` | `VERIFIED_CLOSED` | `veribrain doctor` Guided Maturity (`PM-702`, `3/20 pts`): `6/6` Chiefs, `90/90` tests, live (`01c721b`, npm `1.4.0`) |
| **Post-Release Gate 5 (`PRG-5`)** | `v1.5.0` | `VERIFIED_CLOSED` | `veribrain prune` Expired Cleanup (`PM-704`, `2/20 pts`): `6/6` Chiefs, `97/97` tests, live (`0ee1f56`, npm `1.5.0`) |
| **Post-Release Gate 6 (`PRG-6`)** | `v1.6.0` | `VERIFIED_CLOSED` | Fleet `stats --repos` (`PM-703`, `3/20 pts`) + General Docs: `6/6` Chiefs, `103/103` tests, live (`5a68539`, tag `v1.6.0`, npm `1.6.0`, `main` synced) |
| **Post-Release Gate 7 (`PRG-7`)** | `v1.7.0` | `VERIFIED_CLOSED` | Offline `bundle` (`PM-705`) + `doctor` `package.tarball` (`PM-706`, `5/20 pts`): `6/6` Chiefs, `29/29` suites (`109/109` tests), `129/129` red-team, `0` open `P0`–`P2` |

---

## 2. `PRG-7` (`v1.7.0`, `5/20 pts`) & Backlog Queue ([PRG-1/2 Archives](./docs/archive/prg-1-backlog.md))

| ID | Capability (`PRG-7` · `v1.7.0` & Queue) | Pri | ICE | Pts | Status | Owner |
|---|---|---:|---:|---:|---|---|
| **PM-705** | `veribrain bundle` offline workstation exporter (`configs/`, prod deps, SHA-256 manifest) | `P1` | `0.64` | `3` | `VERIFIED_CLOSED` | Builder + Security/CIE/CUDE |
| **PM-706** | `doctor` Check #9 `package.tarball` guard (`.brain/` exposure vs `"files"`/`.npmignore`) | `P1` | `0.64` | `2` | `VERIFIED_CLOSED` | Builder + CQE/Security |
| **PM-505** | Calibrated tokenizer profiles (`--tokenizer gemini4 \| default`) | `P2` | `0.48` | `3` | `PARKED` | Bench + Builder |

*Closed `PRG-6` (`v1.6.0`, `3/20 pts` — LIVE `5a68539`):* `PM-703` (`veribrain stats --repos`) + General Docs. *Closed `PRG-5` (`v1.5.0`, `2/20 pts` — LIVE `0ee1f56`):* `PM-704` (`veribrain prune`).

---

## 3. Standing Cadence Rules
- **Register Cap:** Keep all 7 active Chief registers strictly `< 8,192 B`; archive closed stages under `docs/archive/`.
- **Weekend Isolation:** Zero weekday interrupts to external repositories (`VERIBRAIN_ISOLATION_SEGMENTS`); never write into external isolated directories.
- **Tier 1 Launch Assets:** Live Google Doc & 10-Slide Google Slides URLs tracked in [`docs/blog-outline-veribrain.md`](./docs/blog-outline-veribrain.md) and [`docs/progress-reports.md`](./docs/progress-reports.md).
