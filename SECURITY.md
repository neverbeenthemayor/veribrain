# VeriBrain — Active Security Scorecard & Risk Register

- **Owner:** Chief Security Agent · **Baseline Date:** `2026-12-06` (`v1.6.0` / `PRG-6`)
- **Scope:** Fail-closed provenance (`DECIDED` / `OBSERVED` / `HYPOTHESIS`), regex+entropy PII/secret quarantine scrubber, `<untrusted_hint>` indirect prompt-injection sandboxing, zero-custody Stage 2 API keys, local `stdio` MCP (`7` tools), `shell: false` test attestation, zero-PII `.brain/.metrics.jsonl`, `doctor`, `prune`, human-only fleet `stats --repos`, and public GitHub docs.

## 1. Active Security Gates

| Control | Target | Status | Verification Evidence |
|---|---|---|---|
| **Write-Authority Separation** | Agents emit `HYPOTHESIS` only; never self-attest, prune, toggle, or scan fleet repos | `PASS` | Gate 1–`PRG-5` + `PRG-6`: pre-flag & library `Exit 4` (`agent_fleet_stats_denied`) blocks `--repos`/`--repos=` in agent mode (`7`-tool MCP unchanged; single-repo `stats` allowed); `runFleetStats` performs `0` writes |
| **PII & Secret Quarantine Scrubber** | Fail-closed (`EXIT_QUARANTINE_VIOLATION = 2`), zero raw secret echo | `PASS` | `74/74` red-team + `PRG-1`–`PRG-5` + `PRG-6`: raw `--repos/--since/--format/--baseline-paths/--brain-dir/--repo-root` scanned before validation (`Exit 2` wins over `Exit 1`, zero echo); pre-truncation basename scan + all `text`/`md`/`json` fleet renders scrubbed (`lint-text` `0` hits across 5 docs) |
| **Indirect Prompt-Injection Containment** | Scars/hypotheses & `Zone B` untrusted content never enter `Zone A` / `A0` | `PASS` | `21/21` breakout suite (`0%` escape) + `renderZoneA0` invariant + `<untrusted_hint>` escaping + `prune` cross-boundary HTML comment guard (`scar_html_comment_boundary`) |
| **Safe Subprocess & FS Confinement** | Zero `shell: true`, bounded DoS, strict repo realpath confinement | `PASS` | `PRG-2`–`PRG-5` + `PRG-6` (`P2-PRG6-1..2`): pre-`lstat` UNC/control/system/isolation guards, `ENOENT` ancestor `realpathSync` check (closing symlink oracle while keeping OS mount aliases), segment-walked baseline paths, wrapped FS errors (zero raw path leaks), sanitized collision labels (`app`, `app#2`) |
| **Zero-Custody & Cloudless Surface** | `.gitignore` blocks keys/metrics; RAM-only Stage 2; local Git + `stdio` only | `PASS` | Zero Firestore/Vector DB/Cloud Run brain store; local `stdio` MCP (`@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`, `cross-spawn@7.1.2`, `0` audit vulns); Rulesets `28172892`/`28172893`, Secret Scanning, `CODEOWNERS` covers `/src/commands/stats.ts` |
| **Pre-Gate Red/Blue Exercise** | Safe RoE adversarial audit before closing every Gate | `PASS (PRG-6 / v1.6.0)` | `2026-12-06` PRG-6 Red/Blue audit & re-verify (`PM-703` + 5 docs): `4/4` Security findings `VERIFIED_CLOSED` (`P2-PRG6-1..2`, `P3-PRG6-1..2`); `129/129` red-team (`0%` escape); `0` open `P0`–`P3` |

## 2. Open Vulnerabilities (`P0-P3`)
- Zero open `P0`/`P1`/`P2`/`P3` vulnerabilities (`Gate 1`–`PRG-1` `15/15`, `PRG-2` `8/8`, `PRG-3` `5/5`, `PRG-4` `6/6`, `PRG-5` `3/3`, `PRG-6` `4/4` closed `2026-12-06`).
