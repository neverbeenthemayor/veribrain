# VeriBrain — Design, CLI DX & Build-in-Public Strategy (CUDE)

- **Owner:** Chief User Design Engineer (CUDE) · **Baseline Date:** `2026-12-07` (`v1.7.0` / `PRG-7`)
- **Primary Surfaces:** Terminal CLI UX (`veribrain init / compile / eval / doctor / decide / sign / promote / prune / diff / retro / stats / observe / attest-test / check-citations / bundle`), Machine-Readable Context Output (`Zone A0`+`A1` & `Zone B`), Local `stdio` MCP (`7` tools), General-Audience GitHub Docs (`README.md`, `user-guide.md`, `user-guide-plain-english.md`, `mcp-clients.md`, `CONTRIBUTING.md`), and Tier 1 Build-in-Public Assets (`gdocs`/`gslides`).

## 1. CLI, Bundle, Maturity, Hygiene & Multi-Repo Ergonomics
- **Offline Workstation Bundle UX (`veribrain bundle`, `v1.7.0`):** `20`-line global `--help` (`mcp / bundle`, `75` cols), `12`-line `bundle --help` (`<= 79` cols plain ASCII, `(human only)`, `--format text|json`, `Exits:`), `5`-line `<= 80`-col `formatBundleText` using sanitized `out_label`, clean indented `OFFLINE-SETUP.txt` (`<= 75` cols, single LF), escaped client `configs/*` (`<BUNDLE_DIR>` default), and `v1.7.0` docs guiding `--out ../veribrain-offline` outside local clones.
- **Guided `.brain/` & Tarball Safety (`veribrain doctor`, `9` checks):** `[PASS] package.tarball` aligns cleanly in `16`-char ID column (`72` cols on repo), stays within `30`-line / `80`-col text caps, warns when `.brain/` lacks `"files"` or `.npmignore`, and stays read-only/agent-safe.
- **Fleet ROI & Telemetry (`veribrain stats` / `--repos` / `veribrain_stats`):** `--format text` stays `<= 80` cols plain ASCII (`12`-line `stats --help`), prints sanitized collision labels (`app`, `app#2`), `cmp=n/a` when inactive, and explicit `FLEET_METHODOLOGY_NOTE` (per-repo scoped, no cross-repo cache pooling).
- **Cleanup & Weekly Review (`prune` / `diff` / `retro` / `check-citations`):** `prune` (`11`-line help), `diff` (`<= 5` bullets / `<= 25` lines / `<= 80` cols w/ tier-aware `[DEC]`/`[HYP]`/`[OBS]`/`[SCAR]`), `retro`, and `check-citations` preserve scannable zero-drift UX.
- **Fail-Closed Errors:** Quarantine (`exit 2`), budget (`exit 3`), and provenance (`exit 4`) failures state rule + 1-command fix with zero raw secrets or raw host paths.

## 2. Tier 1 Build-in-Public Visual Standards (`gdocs` / `gslides`)
- **Voice Standard:** Direct, verified prose — zero AI-hype buzzwords, all quickstart snippets & metrics backed by committed artifacts (`v1.1.0` public Blog Doc, 10-Slide Deck, and Announcement Kit).
- **Deck Clarity (`docs/blog-outline-veribrain.md`):** 10-slide ceiling, max 1 chart/diagram per slide, high-contrast WCAG typography, exact test conditions on every metric.
