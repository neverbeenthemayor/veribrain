# Brief: PM-704 (`PRG-5` · `v1.5.0` — `veribrain prune` Expired Claim & Scar Cleanup)

- **Gate:** Post-Release Gate 5 (`PRG-5`, `v1.5.0`, release train `pre-staging` -> `staging` -> `main`)
- **Feature:** `PM-704` (`veribrain prune`, human-only CLI + library export)
- **Story Points & Priority:** `2 pts` · `P1` · **ICE:** `0.80` (`4 x 5 x 5 / 125`)
- **Deferred:** `PM-703` (`stats --repos`, `3 pts`, `PROPOSED`) and `PM-505` (calibrated tokenizer profiles, `3 pts`, `PARKED`) are NOT built in this wave.
- **Owners:** Author: `Builder` · Verifiers: `Security`, `CQE`, `CIE`, `CUDE`, `Bench`, `CFOE` (zero self-verification)

---

## 1. Customer Problem

Live Customer-Zero telemetry (`v1.4.0`) showed Tier 2 (`OBSERVED`) adoption lighting up via `veribrain attest-test`, followed by expired `OBS-*` receipts lingering in `.brain/observed/` (`expired_counts.observed = 1`, excluded at compile time). Similarly, expired `HYP-*` drafts and expired `scars.md` entries currently require humans to manually locate JSON/Markdown blocks, edit/delete files, and resync mirrors.

## 2. Requirements & Design Decisions

### A. Command & Authority (`Exit 4` Human-Only)
- **Syntax:** `veribrain prune [--tier observed|hypothesis|scar|all] [--env <env>] [--dry-run] [--format text|json] [--mirror-dir <dir>]... [--brain-dir <dir>] [--repo-root <dir>]` (defaults: `--tier all`, `--format text`, `--dry-run false`).
- **Scope:** CLI + library export (`pruneBrain`, `formatPruneText`, `PruneOptions`, `PruneResult`, `PruneItem`, `PruneTier`, `PruneFormat`). NO new MCP tool (`7` tools unchanged); zero new runtime dependencies.
- **Human-Only Enforcement (`Exit 4`):** Both pre-flag guard in `src/cli.ts` (`peekCliCommand(argv) === "prune"` under `isAgentEnvironment(envVars)`) AND `assertHumanProvenance` inside `pruneBrain()` refuse agents with `Exit 4`, including `--dry-run` and unknown flags.
- **Never Touches Tier 1 / Config / Metrics / Dotfiles:** `.brain/decided/*.md`, `.brain/config.json`, `.brain/.metrics.jsonl`/`.json`, and dotfiles (`.gitkeep`) are NEVER deleted or rewritten.

### B. Confinement, Quarantine & Expiry Parity
- **Raw Flag Quarantine (`Exit 2`):** Quarantine-scan raw `--tier`, `--env`, `--format`, and every `--mirror-dir` BEFORE validating enums (`Exit 2` wins over `Exit 1`, zero raw/truncated reflection).
- **Pre-Read / Pre-Unlink Confinement (`Exit 4`):** Validate `repoRoot` BEFORE `resolveBrainPaths` (`allowWorktreeFallback: false`): UNC/blocked/isolation checks -> `lstatSync(repoRoot)` (`ENOENT` -> `Exit 1`, `ENOTDIR` or symlink/non-dir -> `Exit 4`, zero raw out-of-repo path echo) -> `realpathSync(repoRoot)`. Validate `.brain/` ancestors, `config.json`, `scars.md` (if present), and targeted tier dirs + `.json` entries BEFORE reading or unlinking (`Exit 4`); re-check regular non-symlink confinement before `unlinkSync` and call `invalidateFileReadCache`.
- **Exact Expiry Parity (`eval.ts` & `compiler.ts`):**
  - `observed/*.json`: expired iff `nowMs > (parseIsoTimestampMs(obs.observed_at_utc) ?? 0) + obs.ttl_seconds * 1000` (when `--env <env>` is set, prune expired claims matching `obs.env === env` only).
  - `hypotheses/*.json`: expired iff `nowMs > (parseIsoTimestampMs(hyp.expires_at_utc) ?? 0)`.
  - `scars.md`: quarantine-check raw file first (`Exit 2`); parse scar sections (`## SCAR-...` / `### SCAR-...` / `scar_id:`), preserving preamble + active blocks verbatim in LF while pruning blocks with `nowMs > expiresMs`. Must succeed even when expired scars pushed `scars.md >= 4,096 B` so humans can recover from budget overrun; quarantine-check (`allowHashRefExemption: false`) and enforce `< 4,096 B` before `atomicWriteUtf8`. Skip rewriting/mirroring `scars.md` if `0` scars expired.

### C. Rollback, Mirror Sync & Release Parity (`v1.5.0`)
- **`--dry-run`:** Zero writes/unlinks; computes exact `items`, `bytes_freed`, and dry-run `mirrored_to`.
- **Apply & Rollback:** Snapshot deleted/modified `.brain/` files before mutating; if post-prune `evaluateBrain({ strict: false, checkMirror: false })` fails, roll back all deleted/modified files and rethrow; sync `scars.md` across `resolveEffectiveMirrorDirs` via `syncMirrorFiles` when `scars.md` changed.
- **UX & Versioning:** `--format text` `<= 80` cols plain ASCII (`AssertQuarantineClean` on text & JSON); `prune --help` `<= 12` lines / `<= 80` cols (`(human only)` + `Exits:`); global `--help` stays `<= 20` lines via `  promote / prune  Promote HYP-* or prune expired OBS/HYP/scars (human)`; bump to `1.5.0`, add `|prune` to `SAFE_CLAIM_ID_RE`, add `/src/commands/prune.ts` to `.github/CODEOWNERS`.

---

## 3. Acceptance Bar

1. `npm run build && npm run typecheck && npm run lint && npm test` green; `129/129` red-team; `eval --strict`, `check-citations`, `doctor`, and `prune --dry-run` exit `0`.
2. `--dry-run` proves full-tree SHA-256 invariance; expired boundary (`nowMs === expiresMs` kept, `+1 ms` pruned), `>= 4,096 B` scar recovery, rollback, mirror sync, agent `Exit 4`, confinement `Exit 4`, and flag quarantine `Exit 2` all verified.
3. `6/6` Chief sign-off (`0` open `P0`–`P2`) and `npm publish --dry-run` with `0` warnings.
