# VeriBrain Local `stdio` MCP Client Setup (`v1.7.0`)

VeriBrain connects to your AI coding tools through **MCP (Model Context Protocol)** over your local machine (`stdio`) — meaning your project rules never leave your computer, there is no hosted cloud server, and AI tools never receive direct write access to signed rules or test truth.

> **New to VeriBrain?** See the [**Plain-English User Guide**](./user-guide-plain-english.md) for the big picture, or the [**Technical User Guide**](./user-guide.md) for CLI, `.brain/` tier setup, and CI workflows.

---

## 1. 1-Minute Setup by Client

Generate copy-pasteable config directly from the VeriBrain CLI:

```bash
npx veribrain mcp --print-config antigravity --brain-dir .brain --repo-root .
npx veribrain mcp --print-config claude-code --brain-dir .brain --repo-root .
npx veribrain mcp --print-config cursor      --brain-dir .brain --repo-root .
npx veribrain mcp --print-config codex       --brain-dir .brain --repo-root .
```

### Antigravity / Claude Code / Cursor (JSON)

```json
{
  "mcpServers": {
    "veribrain": {
      "command": "npx",
      "args": ["-y", "veribrain", "mcp", "--brain-dir", ".brain", "--repo-root", "."]
    }
  }
}
```

### Codex CLI (TOML)

```toml
[mcp_servers.veribrain]
command = "npx"
args = ["-y", "veribrain", "mcp", "--brain-dir", ".brain", "--repo-root", "."]
```

### Multi-Project Isolation (Recommended for Antigravity Global Config)
Because Antigravity shares one global config across workspaces, add one named server per repository — each pinned to its own `--brain-dir` and `--repo-root` so project rules never cross-contaminate:

```json
{
  "mcpServers": {
    "veribrain-api": {
      "command": "npx",
      "args": ["-y", "veribrain", "mcp", "--brain-dir", "C:/Projects/api/.brain", "--repo-root", "C:/Projects/api"]
    },
    "veribrain-web": {
      "command": "npx",
      "args": ["-y", "veribrain", "mcp", "--brain-dir", "C:/Projects/web/.brain", "--repo-root", "C:/Projects/web"]
    }
  }
}
```

---

## 2. Config File Paths, Windows Fixes & Offline Workstations

| Client | Config File Path | Format |
| :--- | :--- | :--- |
| **Antigravity** | `~/.gemini/config/mcp_config.json` (create if absent; or plugin `mcp_config.json`) | JSON |
| **Claude Code** | `.mcp.json` (project) or `~/.claude.json` (user) | JSON |
| **Cursor** | `.cursor/mcp.json` | JSON |
| **Codex CLI** | `.codex/config.toml` (project) or `~/.codex/config.toml` (user) | TOML |

- **Windows Path Escaping:** Always use forward slashes (`C:/Projects/myrepo`) or doubled backslashes (`C:\\Projects\\myrepo`) in both JSON and TOML strings.
- **Windows `npx` `ENOENT` Fix:** Some Windows MCP hosts cannot launch `.cmd` shims directly. If your host returns `ENOENT` calling `npx`, wrap through `cmd`:

```json
{
  "mcpServers": {
    "veribrain": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "veribrain", "mcp", "--brain-dir", "C:/Projects/myrepo/.brain", "--repo-root", "C:/Projects/myrepo"]
    }
  }
}
```

### Offline / Restricted Workstation Setup
If a work machine blocks GitHub, blocks global `npm install`, or lacks system Node.js (`>= 24.0.0`):
1. Extract the official **Node.js 24 LTS Portable `.zip`** into a user-writable folder (e.g., `C:/tools/node-v24-win-x64/`) — zero admin rights required.
2. On a connected machine (or local clone), run **`veribrain bundle`** to export a self-contained offline folder with `dist/`, production `node_modules/`, ready-to-copy client configs under `configs/`, `OFFLINE-SETUP.txt`, and a deterministic `manifest.sha256.json`:

```bash
npx veribrain bundle \
  --out ../veribrain-offline \
  --client all \
  --node-path "C:/tools/node-v24-win-x64/node.exe" \
  --target-dir "C:/tools/veribrain" \
  --brain-dir "C:/Projects/myrepo/.brain" \
  --repo-root "C:/Projects/myrepo"
```

*(Pass `--no-deps` to export configs/manifest/`dist/` cleanly without `node_modules`, `--dry-run` to preview without writing, or `--force` to refresh an existing VeriBrain bundle.)*

3. Copy the exported folder to `C:/tools/veribrain` and paste the generated config for your tool (`configs/antigravity.mcp_config.json`, `configs/claude-code.mcp.json`, `configs/cursor.mcp.json`, or `configs/codex.config.toml`):

**JSON (Antigravity / Claude Code / Cursor):**
```json
{
  "mcpServers": {
    "veribrain": {
      "command": "C:/tools/node-v24-win-x64/node.exe",
      "args": ["C:/tools/veribrain/dist/cli.js", "mcp", "--brain-dir", "C:/Projects/myrepo/.brain", "--repo-root", "C:/Projects/myrepo"]
    }
  }
}
```

**TOML (Codex CLI):**
```toml
[mcp_servers.veribrain]
command = "C:/tools/node-v24-win-x64/node.exe"
args = ["C:/tools/veribrain/dist/cli.js", "mcp", "--brain-dir", "C:/Projects/myrepo/.brain", "--repo-root", "C:/Projects/myrepo"]
```

---

## 3. Exposed MCP Tools & Fail-Closed Write-Authority Matrix (`7` Tools)

| MCP Tool | Authority | Read/Write Surface | Fail-Closed Guardrails |
| :--- | :--- | :--- | :--- |
| `veribrain_compile_context` | **Read-Only** (`readOnlyHint: true`) | Reads `.brain/` (worktree fallback supported) | Byte-frozen Zone A (`zone_a_sha256`, `A0+A1` split), Zone B citations, included claim IDs, `<untrusted_hint>` sandboxing, exit-2 quarantine & exit-3 P0/P1 budget guards |
| `veribrain_get_claim` | **Read-Only** (`readOnlyHint: true`) | Reads `.brain/` (`DEC-*`, `OBS-*`, `SCAR-*`, `HYP-*`) | Quarantine-verified lookup; returns structured `isError: true` on missing/invalid ID without crashing server |
| `veribrain_list_claims` | **Read-Only** (`readOnlyHint: true`) | Reads `.brain/` | Filters by `tier` (`all\|decided\|observed\|hypothesis\|scar`), `prefix`, `role`, and `limit` (`<= 100`); returns quarantine-scrubbed snippets + counts |
| `veribrain_record_hypothesis` | **Tier 3 Write Only** | Atomic write to `.brain/hypotheses/HYP-*.json` | `^HYP-[A-Za-z0-9._-]{1,60}$` (`<= 64` chars, blocks `..`/`/`/`\`), hint `<= 4,096 B`, roles `<= 32`, TTL `1..7d`, full secret/PII quarantine before disk write; never touches `decided/`, `observed/`, or `scars.md` |
| `veribrain_propose_scar` | **Tier 3 Proposal Only** | Atomic write to `.brain/hypotheses/HYP-SCAR-*.json` | Validates repo-relative `regression_test` exists inside `repoRoot` (symlink-confined), checks `scars.md < 4,096 B` headroom, queues for human `veribrain promote` / `diff`; never mutates `scars.md` directly |
| `veribrain_status` | **Read-Only** (`readOnlyHint: true`) | Reads `.brain/` | Reports `.brain/` health, counts, `scars.md` byte budget, expired counts, pending scar proposals, and `veribrain eval` verdict |
| `veribrain_stats` | **Read-Only** (`readOnlyHint: true`) | Reads single-repo `.brain/` & `.metrics.jsonl` | Reports opt-in single-repo compile telemetry, Zone `A0` prefix reuse, baseline doc compression, and methodology notes (`since`, `format`); single-repo confined |

*(Multi-repo fleet rollup `veribrain stats --repos <csv>` and offline bundler `veribrain bundle` are intentionally human-only on the CLI and are NOT exposed via MCP.)*

---

## 4. Security & Transport Invariants

- **Strict `stdio` Purity:** `veribrain mcp` emits strictly JSON-RPC frames on `stdout`; operational errors go only to `stderr`.
- **Zero Secret Echo:** Any secret or unwhitelisted PII passed to MCP tools returns `{ isError: true }` with redacted identifiers and zero raw secret characters.
- **Human-in-the-Loop Governance (`v1.7.0`):** Agents can only read context, browse claims/stats, and propose Tier 3 hypotheses or scar candidates. Humans author/sign Tier 1 rules via `veribrain decide` / `veribrain sign`, promote via `veribrain promote <HYP-ID>`, sweep expired entries via `veribrain prune`, inspect maturity & tarball safety via `veribrain doctor`, run fleet rollups via `veribrain stats --repos <csv>`, export offline workstation bundles via `veribrain bundle --out <dir>`, dry-run prose via `veribrain lint-text <file>`, audit doc citations via `veribrain check-citations`, install Git hooks via `veribrain hooks install`, and verify mirrors via `veribrain eval --strict --check-mirror`.
