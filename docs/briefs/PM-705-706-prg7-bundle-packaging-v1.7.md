# Brief: `PM-705` & `PM-706` (`PRG-7` · `v1.7.0` — Offline Workstation Bundle + Package Tarball Guard)

- **Gate:** Post-Release Gate 7 (`PRG-7`, `v1.7.0`, release train `pre-staging` -> `staging` -> `main`)
- **Features:**
  - `PM-705` (`veribrain bundle`, `3 pts`, `P1`, ICE `0.64`) — Human-only air-gapped / offline workstation bundle exporter
  - `PM-706` (`doctor` Check #9: `package.tarball`, `2 pts`, `P1`, ICE `0.64`) — Read-only npm tarball `.brain/` exposure guard inside `veribrain doctor`
- **Total Wave Size:** `5/20 pts` (`<= 20 pts` cap); `PM-505` (`3 pts`) remains `PARKED`.
- **Owners:** Author: `Builder` · Verifiers: `Security`, `CQE`, `CIE`, `CUDE`, `Bench`, `CFOE` (zero self-verification)

---

## 1. Customer Problem

1. **Offline / Locked-Down Corporate Workstations (`PM-705`):** Engineers on corporate Windows laptops where GitHub, `npm`, or global Node.js installers are blocked currently have to manually assemble `dist/`, transitive production `node_modules` (`@modelcontextprotocol/sdk`, `zod`, etc.), SHA-256 checksums, and per-client JSON/TOML MCP configurations for Antigravity, Claude Code, Cursor, and Codex.
2. **Accidental `.brain/` Publishing in Adopter npm Repos (`PM-706`):** Downstream repositories adopting `.brain/` alongside a `package.json` without a `"files"` allowlist or `.npmignore` exclusion accidentally bundle `.brain/`, governance docs, and briefs into `npm pack` / `npm publish` tarballs.

---

## 2. Requirements & Binding Design Decisions

### A. `PM-705` — `veribrain bundle` (Offline Workstation Exporter)
- **Syntax:** `veribrain bundle --out <dir> [--client antigravity|claude-code|cursor|codex|all] [--node-path <path>] [--target-dir <path>] [--brain-dir <path>] [--repo-root <path>] [--no-deps] [--dry-run] [--force] [--format text|json]`
- **Library Surface (`src/commands/bundle.ts`, `src/types.ts`, `src/index.ts`):** Export `BundleClientTarget`, `BundleFormat`, `BundleOptions`, `BundleManifestEntry`, `BundleManifest`, `BundleResult`, `VALID_BUNDLE_CLIENTS`, `bundleVeriBrain`, and `formatBundleText`.
- **No New MCP Tool & Zero New Runtime Dependencies:** Keep strictly `7` MCP tools and runtime `dependencies` (`@modelcontextprotocol/sdk`, `zod`) unchanged (`$0.00/mo`). Pure-FS Node copy only (no `npm` subprocess).
- **Human-Only Enforcement (`Exit 4`):** Pre-flag guard in `src/cli.ts` (`!hasHelpOrVersion && isAgentEnvironment(envVars) && peekCliCommand(argv) === "bundle"`) AND inside `bundleVeriBrain()` deny agents fail-closed (`agent_bundle_denied`), even with `--dry-run` or unknown flags.
- **Quarantine-First Flag Validation (`Exit 2` wins over `Exit 1`):** Scan raw `--out`, `--client`, `--node-path`, `--target-dir`, `--brain-dir`, `--repo-root`, and `--format` BEFORE enum/missing validation (zero raw/truncated reflection). Add `|bundle` to `SAFE_CLAIM_ID_RE` in `src/quarantine.ts` and `/src/commands/bundle.ts @neverbeenthemayor` to `.github/CODEOWNERS`.
- **Output Path Confinement & Safe `--force` (`Exit 4` / `Exit 1`):**
  - Missing/empty `--out` -> `Exit 1`.
  - Reject NUL/control/bidi chars, `isUncOrDevicePath`, or `isBlockedSystemOrIsolationPath` (honoring `VERIBRAIN_ISOLATION_SEGMENTS`) before filesystem probing -> `Exit 4` (zero raw path echo).
  - Walk existing ancestors of resolved `--out` via `lstatSync` + `realpathSync`: reject symlink leaf or symlink/non-dir intermediate or resolved blocked/isolated path -> `Exit 4` (preserving OS mount aliases like macOS `/var -> /private/var` & Windows 8.3 short paths).
  - Deny `--out` inside VeriBrain's own package root, inside any `.git/`, or inside any `.brain/` (`Exit 4`).
  - Non-empty existing `--out`: without `--force` -> `Exit 1` (`bundle_out_not_empty`); WITH `--force`, ONLY overwrite if `--out` already contains a regular non-symlink `manifest.sha256.json` (`veribrain_version` present) — never wipe non-VeriBrain directories.
- **Included Files, Pure-FS Prod Closure, Configs & Deterministic Manifest:**
  - Copy strictly regular non-symlink files: `package.json`, `LICENSE`, `README.md`, optional `CHANGELOG.md`, and `dist/**`. Never copy `.brain/`, `.git/`, `src/`, `tests/`, `benchmarks/`, or `.env`.
  - Unless `--no-deps`, recursively walk `dependencies` & `optionalDependencies` from `pkgRoot/package.json` across `node_modules` resolution paths and copy regular non-symlink files cleanly (skipping `.bin/` & escaping symlinks) so `<out>/dist/cli.js` and `mcp` run standalone with zero network.
  - Generate `configs/` (`antigravity.mcp_config.json`, `claude-code.mcp.json`, `cursor.mcp.json`, `codex.config.toml` per `--client`, default `all`) with proper JSON/TOML escaping, defaulting `targetDir` to `"<BUNDLE_DIR>"` and `nodePath` to `"node"` (zero raw host path leaks).
  - Generate plain-ASCII `<= 80`-col `OFFLINE-SETUP.txt` and deterministic canonical `manifest.sha256.json` (`schema_version: "1.0"`, `veribrain_version: "1.7.0"`, `includes_deps`, `file_count`, `total_bytes`, ASCII-sorted `files: [{ path, bytes, sha256 }]`, zero timestamps or host paths).
  - `--dry-run` performs zero disk writes; quarantine-scrub all generated files, `formatBundleText` (`<= 80` cols plain ASCII), JSON output, and errors (sanitized `out_label` basename only, zero raw host paths).
  - Help budgets: update `mcp` line in global `--help` to `mcp / bundle` (keeps `20` lines `<= 20`); add `<= 12`-line `<= 80`-col plain-ASCII `bundle --help`.

### B. `PM-706` — `veribrain doctor` Check #9 (`package.tarball`)
- **Types (`src/types.ts`, `src/commands/doctor.ts`):** Add `"packaging"` to `DoctorCheckTier` and `"package.tarball"` to `DoctorCheckId` (`15` chars, preserves `padEnd(16)` CLI column alignment).
- **Deterministic Read-Only Check (Zero Writes, Symlink Confinement `Exit 4`):**
  - L0 (`brain.present === FAIL`): `{ id: "package.tarball", tier: "packaging", status: "INFO", summary: "Packaging check skipped until .brain/ is initialized.", fix: [] }`.
  - Reject symlinked `package.json` (`> 256 KiB` capped) or `.npmignore` (`> 64 KiB` capped) -> `Exit 4` (`path_confinement_violation`).
  - Absent `package.json` -> `INFO` (`"No package.json (not an npm package)."`, preserves `counts.pass === 8, warn === 0, fail === 0` in non-npm repos).
  - Invalid/oversized `package.json` -> `WARN` with JSON fix hint.
  - Non-empty string array `"files"`: warn (`WARN`) if allowlist matches `.brain` without overriding negation; otherwise `PASS`.
  - Without `"files"`: parse `.npmignore` (ignore `#` comments/blanks; last match wins for `.brain` exclusion vs `!` negation): excluded -> `PASS`; missing exclusion & `private: true` -> `INFO`; missing exclusion & publishable (`private !== true`) -> `WARN` (triggers `Exit 1` under `--strict`) with actionable `"files"` / `.npmignore` fix hints.

---

## 3. Acceptance Bar

1. `npm run build && npm run typecheck && npm run lint && npm test` green; `129/129` red-team; `eval --strict`, `check-citations`, `doctor`, and `bundle --out <tmp> --dry-run` exit `0`.
2. Standalone exported bundle runs `node <bundle>/dist/cli.js --version` (`veribrain 1.7.0`) and `stdio` MCP (`7` tools) from an isolated cwd with identical SHA-256 manifest on repeated runs; `doctor` passes `package.tarball` on VeriBrain and warns (`--strict` `Exit 1`) on an unprotected publishable npm+`.brain/` repo.
3. All `6/6` independent Chiefs sign off (`0` open `P0`–`P2`), `npm publish --dry-run` exits `0` with `0` warnings, `7/7` active registers `< 8,192 B` LF, and general-audience GitHub docs reflect `v1.7.0`.
