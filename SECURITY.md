# VeriBrain — Active Security Scorecard & Risk Register

- **Owner:** Chief Security Agent · **Baseline Date:** `2026-12-08` (`v1.7.2` / `PRG-7`)
- **Scope:** Fail-closed provenance (`DECIDED` / `OBSERVED` / `HYPOTHESIS`), regex+entropy PII/secret quarantine scrubber, `<untrusted_hint>` indirect prompt-injection sandboxing, zero-custody Stage 2 API keys, local `stdio` MCP (`7` tools), `shell: false` attestation, `.brain/.metrics.jsonl`, `doctor` (`9` checks), `prune`, `stats --repos`, and `veribrain bundle`.

## 1. Active Security Gates

| Control | Target | Status | Verification Evidence |
|---|---|---|---|
| **Write-Authority Separation** | Agents emit `HYPOTHESIS` only; never self-attest, prune, toggle, scan fleet, or export bundles | `PASS` | Gate 1–`PRG-6` + `PRG-7`: pre-flag & library `Exit 4` (`agent_bundle_denied`) blocks `bundle` in agent mode even w/ `--dry-run`/unknown flags (`7`-tool MCP unchanged) |
| **PII & Secret Quarantine Scrubber** | Fail-closed (`EXIT_QUARANTINE_VIOLATION = 2`), zero raw secret echo | `PASS` | `74/74` red-team + `PRG-1`–`PRG-6` + `PRG-7`: all 7 raw `bundle` flags quarantined before validation (`Exit 2` wins over `Exit 1`); `configs/*`, `OFFLINE-SETUP.txt`, `out_label`, text/JSON & 4 updated docs scrubbed (`lint-text` `0` hits) |
| **Indirect Prompt-Injection Containment** | Scars/hypotheses & `Zone B` untrusted content never enter `Zone A` / `A0` | `PASS` | `21/21` breakout suite (`0%` escape) + `renderZoneA0` invariant + `<untrusted_hint>` escaping + TOML/JSON config control/bidi rejection (`Exit 4`) & escaping |
| **Safe Subprocess & FS Confinement** | Zero `shell: true`, bounded DoS, strict realpath confinement | `PASS` | `PRG-2`–`PRG-6` + `PRG-7` (`P1-PRG7-1`, `P2-PRG7-1..2`, `P3-PRG7-1`): bounded `node_modules` climb + dep symlink confinement (`Exit 4`), full `--out` ancestor walk (`Exit 4`), `packageRoot`/`.git`/`.brain` exclusion, safe `--force`, wrapped OS FS errors (zero raw paths), `package.tarball` symlink `Exit 4` & `.npmignore` subpath negation guard |
| **Zero-Custody & Cloudless Surface** | `.gitignore` blocks keys/metrics; local Git + `stdio` only | `PASS` | Zero Firestore/Vector DB/Cloud Run brain store; local `stdio` MCP (`@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`, `cross-spawn@7.1.2`, `0` audit vulns); Rulesets `28172892`/`28172893`, Secret Scanning, `CODEOWNERS` covers `/src/commands/bundle.ts` |
| **Pre-Gate Red/Blue Exercise** | Safe RoE adversarial audit before closing every Gate | `PASS (PRG-7 / v1.7.2)` | `2026-12-08` `v1.7.2` Round 2 audit + `PRG-7` Red/Blue: `DEF-PRG7-2` & `4/4` Security findings `VERIFIED_CLOSED` (`P1-172-1`, `P2-172-1..2`, `P3-172-1`, `P1-PRG7-1`, `P2-PRG7-1..2`, `P3-PRG7-1`); `129/129` red-team (`0%` escape); `0` open `P0`–`P3` |

## 2. Open Vulnerabilities (`P0-P3`)
- Zero open `P0`/`P1`/`P2`/`P3` vulnerabilities (`Gate 1`–`PRG-1` `15/15`, `PRG-2` `8/8`, `PRG-3` `5/5`, `PRG-4` `6/6`, `PRG-5` `3/3`, `PRG-6` `4/4`, `PRG-7` `4/4` closed `2026-12-07`).
