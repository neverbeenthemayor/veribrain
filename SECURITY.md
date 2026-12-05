# VeriBrain — Active Security Scorecard & Risk Register

- **Owner:** Chief Security Agent · **Baseline Date:** `2026-12-06` (`v1.5.0` / `PRG-5`)
- **Scope:** Fail-closed provenance (`DECIDED` / `OBSERVED` / `HYPOTHESIS`), regex+entropy PII/secret quarantine scrubber, `<untrusted_hint>` indirect prompt-injection sandboxing, zero-custody Stage 2 API keys, local `stdio` MCP (`7` tools), `shell: false` local test attestation, zero-PII `.brain/.metrics.jsonl`, read-only `doctor`, and human-only `prune`.

## 1. Active Security Gates

| Control | Target | Status | Verification Evidence |
|---|---|---|---|
| **Write-Authority Separation** | Agents emit `HYPOTHESIS` only; never self-attest `OBSERVED`/`DECIDED` or prune/toggle | `PASS` | Gate 1–`PRG-4` CLI/schema/MCP/doctor guards + `PRG-5` human-only `veribrain prune` (`Exit 4` pre-flag denial even w/ `--dry-run`/unknown flags + `assertHumanProvenance`, never touches `DECIDED`/`config.json`/`.metrics*`/dotfiles) |
| **PII & Secret Quarantine Scrubber** | Fail-closed (`EXIT_QUARANTINE_VIOLATION = 2`), zero raw secret echo | `PASS` | `74/74` red-team + `PRG-1`–`PRG-4` + `PRG-5`: raw `prune --tier/--env/--format/--mirror-dir` pre-quarantined (`Exit 2` wins over `Exit 1`, zero echo); raw, comment-stripped, and rewritten `scars.md` + text/JSON outputs scrubbed (`allowHashRefExemption: false`) |
| **Indirect Prompt-Injection Containment** | Scars/hypotheses & `Zone B` untrusted content never enter `Zone A` / `A0` | `PASS` | `21/21` breakout suite (`0%` escape) + `renderZoneA0` invariant + `<untrusted_hint>` escaping + `prune` cross-boundary HTML comment rejection (`scar_html_comment_boundary`) & in-memory scar-ID round-trip guard |
| **Safe Subprocess & FS Confinement** | Zero `shell: true`, bounded DoS, strict repo realpath confinement | `PASS` | `PRG-2`–`PRG-4` + `PRG-5` (`P2-PRG5-1..2`, `CQE P2-PRG5-1`): `lstatSync(repoRoot)` + post-`resolveBrainPaths` UNC/blocked checks before `lstat`, pre-read/pre-unlink `.brain/` confinement (`Exit 4`), mirror dry-run pre-flight + rollback on failure |
| **Zero-Custody & Cloudless Surface** | `.gitignore` blocks keys/metrics; RAM-only Stage 2; local Git + `stdio` only | `PASS` | Zero Firestore/Vector DB/Cloud Run brain store; local `stdio` MCP (`@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`, `cross-spawn@7.1.2` `0` audit vulns); Rulesets `28172892`/`28172893`, Secret Scanning, `CODEOWNERS` covers `/src/commands/prune.ts` |
| **Pre-Gate Red/Blue Exercise** | Safe RoE adversarial audit before closing every Gate | `PASS (PRG-5 / v1.5.0)` | `2026-12-06` PRG-5 Red/Blue audit & re-verify (`PM-704`): `3/3` Security findings + `CIE P0-1` `VERIFIED_CLOSED` (`P2-PRG5-1..2`, `P3-PRG5-1`); `129/129` red-team (`0%` escape); `0` open `P0`–`P3` |

## 2. Open Vulnerabilities (`P0-P3`)
- Zero open `P0`/`P1`/`P2`/`P3` vulnerabilities (`Gate 1`–`PRG-1` `15/15`, `PRG-2` `8/8`, `PRG-3` `5/5`, `PRG-4` `6/6`, `PRG-5` `3/3` closed `2026-12-06`).
