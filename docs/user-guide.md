# VeriBrain User Guide (`v1.7.0`)

A practical step-by-step manual for running **VeriBrain** across **Antigravity**, **Claude Code**, **Cursor**, **Codex**, and **GitHub Actions CI** — whether on a single repository, a multi-repo fleet, or an offline workstation.

> **Prefer everyday analogies first?** Read the [**Plain-English User Guide**](./user-guide-plain-english.md). Need just IDE/CLI MCP configs? Jump to [**MCP Client Setup**](./mcp-clients.md).

---

## 0. Mental Model in 30 Seconds

Instead of a cloud vector database or overnight LLM summarizer, VeriBrain puts a plain Git-tracked `.brain/` folder inside your repository and compiles it locally at **`$0.00/mo`**. Each subfolder has a strict writer role and prompt placement so temporary guesses can never impersonate permanent project law:

| Folder / File | Trust Tier | Who Writes It | Lifespan | Prompt Placement |
| :--- | :--- | :--- | :--- | :--- |
| `.brain/decided/*.md` | **Tier 1 (`DECIDED`)** | **Human owner** (`init`, `decide`, `sign`, `promote`) | Permanent (until `superseded`) | **Zone A** (`A0` shared + `A1` role delta, byte-frozen) |
| `.brain/observed/*.json` | **Tier 2 (`OBSERVED`)** | **CI / Git hook / verifier script** (`observe`, `attest-test`) | Short TTL (`1s–30d`, or `<= 7d` `env-ttl`) | **Zone B** (cited tail: `Based on: OBS-...`) |
| `.brain/scars.md` | **Tier 3 (Caution)** | **Human promotes** (`promote` / `prune`) | `<= 30 days`, `< 4,096 B` total, linked to real test | **Zone B** inside `<untrusted_hint non_authoritative="true">` |
| `.brain/hypotheses/*.json` | **Tier 3 (`HYPOTHESIS`)** | **AI Agents** (via MCP) | `<= 7 days` | **Zone B** inside `<untrusted_hint non_authoritative="true">` |

**Core Invariant:** AI agents can **read** verified context and **propose** short-lived Tier 3 drafts, but they can **never** sign `decided/` rules, forge `observed/` checks, prune/mutate metrics, scan sibling repos via `--repos`, export offline bundles via `bundle`, or bypass secret/PII quarantine (Exit `2`, zero raw secret echo).

---

## Step 1: Install or Run VeriBrain

**Prerequisite:** **Node.js `>= 24.0.0`** (`node -v`).

### Option A — Published npm Package (Fastest)
```bash
npx -y veribrain --version
# Expected: veribrain 1.7.0

# Optional global install:
npm install -g veribrain
```

### Option B — From a Local Clone or Offline Machine (No Registry Required)
```bash
git clone https://github.com/neverbeenthemayor/veribrain.git
cd veribrain
npm ci
npm run build
npm link

veribrain --version
# Expected: veribrain 1.7.0
```

*(If npm or GitHub is blocked on a work machine, run `npx veribrain bundle --out ../veribrain-offline --node-path "C:/tools/node-v24-win-x64/node.exe"` on a connected machine to pack `dist/`, production `node_modules/`, client MCP configs, and a `manifest.sha256.json` checksum file alongside Node 24 LTS Portable. See [Offline / Restricted Workstation Setup](./mcp-clients.md#offline--restricted-workstation-setup).)*

---

## Step 2: Initialize `.brain/` and Check Health

Start in the root of your repository as a **human user** (commands that create or alter human authority fail closed with Exit `4` when `VERIBRAIN_AGENT_MODE` is set):

```bash
cd /path/to/your-project
npx veribrain init --signed-by "Your Name"
```

*(Non-human names such as `agent`, `bot`, `ai`, `claude`, `gemini`, `ci`, or names containing colons/newlines fail closed with Exit `4`.)*

This scaffolds:

```text
.brain/
├── config.json                        # Token budget, semantic keys, metrics flag, PII allowlist
├── scars.md                           # Bounded (< 4,096 B) regression lessons
├── decided/
│   └── DEC-001-veribrain-baseline.md  # Human-signed P0 starter invariant
├── observed/                          # CI / test verification receipts
└── hypotheses/                        # Agent Tier 3 drafts & scar proposals
```

Verify the store, check your `L0`–`L4` readiness & npm tarball exclusion (`9` checks including `package.tarball`), and test compiling a briefing:

```bash
npx veribrain eval --strict
npx veribrain doctor
npx veribrain compile --role builder --env local --zone-a-layout split --format md
```

Commit `.brain/` to Git so branches, teammates, and AI tools start from the same baseline.

---

## Step 3: Manage All 4 Memory Tiers (Human & CI Workflows)

VeriBrain includes dedicated CLI helpers so you never have to calculate SHA-256 hashes or hunt for expired JSON files by hand.

### A. Human-Signed Rules — Tier 1 (`.brain/decided/*.md`)
Put non-negotiable engineering boundaries, architecture rules, and spend caps here. Use `veribrain decide` to author, normalize, quarantine-scan, compute `sha256_body`, and sync any configured mirror directories in one step:

```bash
npx veribrain decide \
  --id DEC-002 \
  --priority P1 \
  --roles "*" \
  --signed-by "Your Name" \
  --title "Parameterized SQL Only" \
  --body "All database queries must use parameterized bindings; never interpolate strings into SQL."
```

- **Editing an existing `DEC-*` file manually?** Re-compute its digital seal cleanly with `veribrain sign`:
  ```bash
  npx veribrain sign .brain/decided/DEC-002.md
  ```
- **Role targeting & Zone `A0`+`A1`:** Set `roles: [*]` (or `--roles "*"`) to place global rules into **`Zone A0`**, giving every role (`builder`, `cqe`, `security`, etc.) the exact same SHA-256 prefix for cross-role KV-cache reuse. Use explicit roles (e.g. `roles: [builder, security]`) for role-specific rules in **`Zone A1`**.
- **Priorities & Retiring Rules:** `P0` and `P1` rules are never silently dropped (exceeding `--max-tokens` fails closed with Exit `3`); use `P2` for optional guidelines. Pass `--supersedes DEC-001` or set `status: superseded` to retire an older rule while keeping Git history intact.

### B. Automated Test & CI Receipts — Tier 2 (`.brain/observed/*.json`)
Let automated tests and CI record fresh facts scoped to your current environment and commit. Two commands cover local runs and CI pipelines:

1. **Direct Local Verifier Wrapper (`attest-test`):** Runs any command safely with `shell: false` and emits an attested `OBS-VERIFY-*` file:
   ```bash
   npx veribrain attest-test --env local --ttl-mode env-ttl --ttl 86400 -- npm test
   ```
   *(Use `--record-failure` to record failing runs, or `--dry-run` to preview.)*

2. **Explicit CI / Hook Receipt (`observe`):**
   ```bash
   npx veribrain observe \
     --claim-id OBS-staging-tests \
     --env staging \
     --git-sha "$(git rev-parse --short=12 HEAD)" \
     --ttl 7200 \
     --summary "Staging API and integration suite passed on Node 24." \
     --evidence "ci:github-actions/run/12345" \
     --issuer ci
   ```
   - `--env`: `local | pre-staging | staging | prod`
   - `--ttl-mode`: `sha-pinned` (default, max `30d` / `2592000s`, matches exact SHA) or `env-ttl` (max `7d` / `604800s`, follows the active environment branch for `doctor`/`compile` across recent commits)
   - `--issuer`: `ci | git-hook | verifier-script` (agent environments fail closed with Exit `4`)

### C. Regression Scars & Suggestion Box — Tier 3 (`.brain/scars.md` & `.brain/hypotheses/`)
Agents propose discoveries via MCP (`veribrain_record_hypothesis`) and bug-fix lessons (`veribrain_propose_scar`). Once you review a suggestion, promote or discard it in one command:

```bash
# Promote a queued scar proposal directly into .brain/scars.md (keeps < 4,096 B cap)
npx veribrain promote HYP-SCAR-001 --to scar

# Or elevate a strong proposal into a permanent Tier 1 DEC-* rule
npx veribrain promote HYP-007 --to decided --id DEC-003 --priority P1 --signed-by "Your Name"
```

When expired `OBS-*` receipts, expired `HYP-*` drafts, or expired `scars.md` blocks pile up, clean them deterministically with **`veribrain prune`** (never touches `decided/`, `config.json`, or `.metrics.jsonl`):

```bash
npx veribrain prune --dry-run
npx veribrain prune
```

*(Even if expired entries accidentally pushed `scars.md` over its `4,096 B` cap, `veribrain prune` safely recovers the file below `4,096 B` while preserving active scars and syncing mirrors.)*

### D. Tuning `.brain/config.json` & Safety Utilities
Edit `.brain/config.json` to adjust:
- **`schema_version`** (`"1.1"` recommended): Enables split `Zone A0` + `Zone A1` layout by default.
- **`default_max_tokens`** (default `8192`) and **`pinned_ids`**: Protect critical `DEC-*` / `OBS-*` claims from budget eviction.
- **`quarantine.allowed_domains` / `quarantine.allowed_emails`**: Raw emails are blocked by default to avoid PII leaks; allowlist specific domains (e.g., `["example.com"]`) when intentional.
- **Helpful human utilities:**
  - `npx veribrain lint-text <file>` — Dry-run quarantine check on any doc before committing.
  - `npx veribrain check-citations` — Verify root & `docs/*.md` Markdown files do not cite missing, superseded, or expired `DEC-*` / `OBS-*` IDs.
  - `npx veribrain hooks install` — Install portable Git hooks (`pre-commit`, `post-checkout`, `post-merge`), or run `hooks --print-ci` to print CI YAML.

---

## Step 4: Connect Your AI Coding Tools via Local `stdio` MCP

Every tool connects to the exact same local `stdio` server (`npx -y veribrain mcp`) — zero remote calls, zero shared cloud state.

Generate per-repo or client config in one command:

```bash
npx veribrain mcp --print-config antigravity --brain-dir .brain --repo-root .
npx veribrain mcp --print-config claude-code --brain-dir .brain --repo-root .
npx veribrain mcp --print-config cursor      --brain-dir .brain --repo-root .
npx veribrain mcp --print-config codex       --brain-dir .brain --repo-root .
```

See [`docs/mcp-clients.md`](./mcp-clients.md) for Windows `cmd /c` / direct `node` setups, multi-project isolation (`veribrain-project-a`, `veribrain-project-b`), and exporting an air-gapped workstation bundle with `veribrain bundle --out <dir>` (`--client`, `--node-path`, `--target-dir`, `--no-deps`, `--dry-run`, `--force`, `--format text|json`).

Each connected MCP server exposes **7 fail-closed tools**:
1. `veribrain_compile_context` *(read-only)* — Compiles byte-frozen Zone A (`zone_a_sha256`), cited Zone B, included claim IDs, and compile telemetry.
2. `veribrain_get_claim` *(read-only)* — Returns full quarantine-verified evidence for any `DEC-*`, `OBS-*`, `SCAR-*`, or `HYP-*` ID.
3. `veribrain_list_claims` *(read-only)* — Filters claims by `tier`, `prefix`, `role`, and `limit` (`<= 100`) with quarantine-scrubbed snippets.
4. `veribrain_record_hypothesis` *(Tier 3 write)* — Atomically writes a scrubbed `<= 7d` `HYP-*.json` note.
5. `veribrain_propose_scar` *(Tier 3 queue)* — Checks `regression_test` existence and `< 4,096 B` headroom before queuing `HYP-SCAR-*.json`.
6. `veribrain_status` *(read-only)* — Summarizes counts, `scars.md` bytes, expired claims, pending scar proposals, and `eval` health.
7. `veribrain_stats` *(read-only)* — Returns opt-in single-repo compile telemetry, Zone `A0` reuse, and baseline doc compression.

---

## Step 5: Add the Shared Memory Protocol to `AGENTS.md`

Add this standing section to each project's `AGENTS.md` (or `CLAUDE.md` / `.cursorrules`) so coding agents use `.brain/` automatically:

```markdown
## VeriBrain Shared Memory Protocol
1. **Session Start:** Call `veribrain_compile_context` (with your `role`, target `env`, and current `git_sha`) before architectural or deployment work. Treat **Zone A (`DECIDED`)** as binding rules and **Zone B (`<untrusted_hint>`)** as advisory hints only.
2. **Cite Evidence:** Reference claim IDs (`DEC-*`, `OBS-*`) when relying on rules or verification state; inspect full records with `veribrain_get_claim` or `veribrain_list_claims`.
3. **Propose Tier 3 Only:** Record short-lived discoveries with `veribrain_record_hypothesis` (`<= 7d`, zero secrets/PII) and bug-fix lessons with `veribrain_propose_scar` pointing to a real test file.
4. **Never Self-Attest:** Never directly modify `.brain/decided/*.md`, `.brain/observed/*.json`, or `.brain/scars.md` — human owners sign, promote, and prune.
```

---

## Step 6: Daily, CI, Weekly & ROI Operating Loop

### 1. CI Gate (`$0.00`)
Gate pull requests with `veribrain eval --strict` and optionally `veribrain check-citations`:

```yaml
- name: Verify VeriBrain Store & Citations
  run: |
    npx -y veribrain eval --strict
    npx -y veribrain check-citations
```

### 2. Weekly 2-Minute Review (`diff` + `retro` + `prune`)
Once a week:

```bash
npx veribrain diff --since 7d          # <= 5 plain-English bullets, <= 25 lines, $0.00
npx veribrain retro --since 7d         # Uncapped audit + KV-cache floor check
npx veribrain doctor                   # Confirm L4 maturity & zero drift
npx veribrain prune --dry-run          # Preview expired claims & scars to sweep
npx veribrain eval --strict
```

### 3. Measure `$0` Token Savings & Cross-Repo Fleet ROI (`stats`)
Telemetry is opt-in and stays strictly local inside `.brain/.metrics.jsonl`:

```bash
# Single repository (human or read-only MCP via veribrain_stats)
npx veribrain stats --enable
npx veribrain stats --since 30d --format text

# Multi-repo portfolio rollup (strictly read-only, human CLI only)
npx veribrain stats --repos ./service-api,./web-app,./docs-site --since 30d --format md
```

`stats --repos <csv>` computes exact compile-weighted averages and baseline compression across up to 20 local repositories without cross-repo KV-cache assumptions or leaking raw filesystem paths, and refuses agent execution with Exit `4`.

---

## Step 7: Troubleshooting & Exit Codes

| Exit Code | Meaning | Common Cause & Fix |
| :---: | :--- | :--- |
| **`0`** | `OK` | Command passed cleanly. |
| **`1`** | `ERROR` / `EVAL_FAIL` | Invalid flag, expired claim under `--strict`, citation drift (`check-citations`), missing `--repos` target, `> 20` repos in `--repos`, or `scars.md >= 4,096 B`. Follow the `fix:` hint (or run `veribrain doctor` / `prune`). |
| **`2`** | `QUARANTINE_VIOLATION` | Secret, API key, high-entropy token, phone number, or unwhitelisted email detected (`0` stdout bytes, `0` raw secret echo). Run `veribrain lint-text <file>`, remove the secret, or allowlist a safe domain in `config.json`. |
| **`3`** | `BUDGET_INFEASIBLE` | Zone A + pinned `P0`/`P1` claims exceed `--max-tokens`. Raise `default_max_tokens`, move guidelines to `P2`, or supersede obsolete `DEC-*` files. |
| **`4`** | `PROVENANCE_VIOLATION` | `sha256_body` mismatch (re-seal with `veribrain sign`), agent attempting human/CI commands (`init --signed-by`, `decide`, `sign`, `promote`, `prune`, `observe`, `attest-test`, `bundle`, `stats --enable|--disable|--reset|--repos`), or path confinement/symlink violation. |
