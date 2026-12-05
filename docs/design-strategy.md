# VeriBrain — Design, CLI DX & Build-in-Public Strategy (CUDE)

- **Owner:** Chief User Design Engineer (CUDE) · **Baseline Date:** `2026-12-06` (`v1.6.0` / `PRG-6`)
- **Primary Surfaces:** Terminal CLI UX (`veribrain init / compile / eval / doctor / decide / sign / promote / prune / diff / retro / stats / observe / attest-test / check-citations`), Machine-Readable Context Output (`Zone A0`+`A1` & `Zone B`), Local `stdio` MCP (`7` tools), General-Audience GitHub Docs (`README.md`, `user-guide.md`, `user-guide-plain-english.md`, `mcp-clients.md`, `CONTRIBUTING.md`), and Tier 1 Build-in-Public Assets (`gdocs`/`gslides`).

## 1. CLI, Diff, Maturity, Hygiene & Multi-Repo Ergonomics
- **General-Audience GitHub Docs (`v1.6.0`):** Balanced plain-English mental models (4-Drawer Cabinet, Laminated Rulebook + Whiteboard, Metal Detector, 5 Stop Lights) with exact `v1.6.0` flags, copy-paste `decide` -> `sign` (`DEC-002.md`) flows, `7`-tool MCP matrix, offline/restricted workstation setup (`#offline--restricted-workstation-setup`), and empirically qualified benchmarks (`125` attacks + `4` controls, `T2–T6` vs all-6-turns cache, `non-LLM` Colab checks).
- **Fleet ROI & Single-Repo Telemetry (`veribrain stats` / `--repos` / `veribrain_stats`):** `--format text` stays `<= 80` cols plain ASCII (`20`-line global `--help`, `12`-line `stats --help` w/ `<= 74` cols); fleet rollup prints sanitized collision labels (`app`, `app#2`), `cmp=n/a` when inactive, and explicit `FLEET_METHODOLOGY_NOTE` (per-repo scoped, no cross-repo cache pooling, exact weighted rollup).
- **Human-Only Cleanup & Maturity (`veribrain prune` / `veribrain doctor`):** `prune` (`11`-line help, `mode=dry-run` vs `apply`) and read-only `doctor` (`L0`–`L4` across `8` checks, `<= 30` lines / `<= 80` cols) give actionable placeholder-safe human/CI fixes.
- **Weekly Review (`veribrain diff` / `retro` / `check-citations`):** `diff` stays `<= 5` plain-English bullets & `<= 25` lines (`<= 80` cols) with tier-aware actions (`[DEC]`/`[HYP]`/`[OBS]`/`[SCAR]`); `retro` audits `1,024`-tok floors & scars; `check-citations` verifies doc IDs deterministically; Zone B emits `Based on: <claim_id> (<env>@<sha>)`.
- **Fail-Closed Errors:** Quarantine (`exit 2`), budget (`exit 3`), and provenance (`exit 4`) failures state rule + 1-command fix with zero raw secrets or raw external OS paths.

## 2. Tier 1 Build-in-Public Visual Standards (`gdocs` / `gslides`)
- **Voice Standard:** Direct, verified prose — zero AI-hype buzzwords, all quickstart snippets & metrics backed by committed artifacts (`v1.1.0` public Blog Doc, 10-Slide Deck, and Announcement Kit).
- **Deck Clarity (`docs/blog-outline-veribrain.md`):** 10-slide ceiling, max 1 chart/diagram per slide, high-contrast WCAG typography, exact test conditions on every metric.
