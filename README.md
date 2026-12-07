# VeriBrain (`v1.7.0`)

**Shared, trustworthy project memory for AI coding tools — running 100% locally at `$0.00/month`.**

AI coding assistants like **Antigravity**, **Claude Code**, **Cursor**, and **Codex** start every new session with amnesia. Most "AI memory" tools try to fix this with cloud vector databases or nightly AI summarizers that burn API tokens, drift away from verified facts, and accidentally break prompt caching.

**VeriBrain** takes a simpler, deterministic approach: it stores project memory inside a plain, Git-tracked `.brain/` folder in your repository and compiles it locally in milliseconds (`0` runtime LLM dependencies, `$0.00/mo`). One verified compiler serves every AI tool you use with byte-frozen rules, fresh cited test receipts, automatic secret blocking, and a 1-screen weekly human review.

> **Choose Your Starting Path**
> - **New to VeriBrain or non-specialist?** Start with the [**Plain-English User Guide**](./docs/user-guide-plain-english.md) (everyday analogies, zero jargon).
> - **Ready to wire up your AI tool (or work offline)?** See [**MCP Client Setup**](./docs/mcp-clients.md) (Antigravity, Claude Code, Cursor, Codex).
> - **Want the complete CLI, CI & schema manual?** Read the [**Technical User Guide**](./docs/user-guide.md).
> - **Reviewing the architecture & threat model?** Read [**RFC-001**](./docs/RFC-001-veribrain-architecture.md) and the [**Engineering Write-Up**](./docs/blog-veribrain-post.md).

---

### Headline Verified Results (Observed Stage 1–3 Artifacts)

| Metric | Observed Result | Source Artifact |
| :--- | :--- | :--- |
| **Runtime & Nightly Cost** | **`$0.00/mo`** (`0` background LLM calls; `$0.4851` total one-time live calibration spend) | [`docs/finops-ledger.md`](./docs/finops-ledger.md) |
| **Local Compile Latency** | **`5.67–12.62 ms`** warm p95 (`4.728 ms` MCP warm p95; `100/100` SHA-256 identity) | [`QUALITY.md`](./QUALITY.md), [`latency-observed.json`](./benchmarks/results/latency-observed.json) |
| **Adversarial Red-Team** | **`129/129`** passed (`125` attacks + `4` controls; **`0%`** policy escape, **`0`** canary leaks) | [`redteam-observed.json`](./benchmarks/results/redteam-observed.json) |
| **Live Gemini 4 KV-Cache** | **`73.13%`** T2–T6 avg / **`75.04%`** peak (`gemini-4-hydrogen`) vs. **`0.0%`** naive header | [`ai-studio-live.json`](./benchmarks/results/ai-studio-live.json) |
| **Offline Structural Grounding** | **`10/10`** (`100%`, `0` leaks) vs. `6/10` flat dump vs. `1/10` stale RAG (Colab non-LLM) | [`veribrain_stage2_wind_tunnel.ipynb`](./benchmarks/notebooks/veribrain_stage2_wind_tunnel.ipynb) |

---

## How VeriBrain Works (Plain English + Exact Invariants)

Instead of mixing guesses, old logs, and hard rules together, VeriBrain separates project knowledge into **4 typed drawers** inside `.brain/` — each with clear rules on **who can write** and **how long entries stay valid**:

| Folder / File | Plain-English Role | Trust Tier & Write Authority | Key Technical Invariants |
| :--- | :--- | :--- | :--- |
| `.brain/config.json` | Cabinet settings | **Config** — Human owner | Token budget (`3.5` B/tok x `1.15`), `semantic_keys`, explicit PII allowlists |
| `.brain/decided/*.md` | Signed house rules | **Tier 1 (`DECIDED`)** — Human only | YAML frontmatter + 64-hex `sha256_body` seal + non-agent `signed_by` |
| `.brain/observed/*.json` | Today's test & deploy receipts | **Tier 2 (`OBSERVED`)** — CI / hook / verifier script | Scoped to `(env, git_sha, ttl_seconds)` or bounded `env-ttl` (`<= 7d`); agents denied |
| `.brain/scars.md` | Hard-won bug warnings | **Tier 3 Caution** — Human promotes | Strictly `< 4,096` UTF-8 bytes, `<= 30d` TTL, links to a real repo-relative test file |
| `.brain/hypotheses/*.json` | AI suggestion box | **Tier 3 (`HYPOTHESIS`)** — Agents via MCP | Short TTL (`<= 7d`), isolated to Zone B, never auto-promoted into rules |

### Two-Zone Compiled Context (`Zone A` vs. `Zone B`)

When an AI agent asks for project context, `veribrain compile` returns a clean two-part briefing separated by `\n\n<!-- VERIBRAIN:ZONE_BOUNDARY:A_END -->\n\n`:

1. **Zone A — The Laminated Rulebook (Byte-Frozen Prefix):** Contains only your human-signed `DECIDED` rules, normalized to UTF-8 (no BOM), NFC, LF-only, sorted deterministically by `(priorityRank ASC, ASCII id ASC)`. With `schema_version: "1.1"` or `--zone-a-layout split`, Zone A splits cleanly into role-agnostic **`Zone A0`** (`roles: ["*"]`, identical SHA-256 across every agent role) plus role-specific **`Zone A1`**. Because Zone A contains zero timestamps, git SHAs, or changing counters, LLM providers can reuse prompt KV-cache across turns and roles.
2. **Zone B — The Daily Whiteboard (Uncached Dynamic Tail):** Carries fresh `OBSERVED` test/deploy truth with 1-line citations (`Based on: <claim_id> (<env>@<sha>)`), plus Tier 3 scars and hypotheses wrapped inside `<untrusted_hint source="scar|hypothesis" id="..." non_authoritative="true">` after NFKC normalization, control/bidi/Unicode-Tag stripping, and full XML escaping.

---

## 1-Minute Quickstart

**Prerequisites:** Node.js `>= 24.0.0` (ESM). *(No npm/GitHub on a locked-down machine? See [Offline Setup](./docs/mcp-clients.md#offline--restricted-workstation-setup).)*

### 1. Initialize & Check Store Health
```bash
# Scaffold .brain/ in your project root and create signed starter rule DEC-001
npx veribrain init --signed-by "Your Name"

# Run strict schema, signature, quarantine, and budget checks ($0.00)
npx veribrain eval --strict

# View guided L0-L4 maturity status and packaging safety (9 checks + copy-paste fixes)
npx veribrain doctor
```

### 2. Author Rules, Compile & Maintain (Human Governance)
```bash
# Compile a prompt-ready two-zone briefing (optional split A0+A1 layout)
npx veribrain compile --role builder --env staging --format json --zone-a-layout split

# Write, seal, promote, or clean up rules & expired claims without manual hashing
npx veribrain decide --id DEC-002 --priority P1 --signed-by "Your Name" --body "Use parameterized SQL only."
npx veribrain sign .brain/decided/DEC-002.md
npx veribrain promote HYP-SCAR-001 --to scar
npx veribrain prune --dry-run

# Weekly 1-screen human diff, full retro, citation audit, and dry-run secret check
npx veribrain diff --since 7d
npx veribrain retro --since 7d --format md
npx veribrain check-citations
npx veribrain lint-text docs/policy-draft.md
npx veribrain hooks install

# Opt-in $0 ROI telemetry for one repo or a local multi-repo fleet (human only)
npx veribrain stats --enable
npx veribrain stats --since 30d
npx veribrain stats --repos ./app-api,./app-web --format text
```

### 3. Record Live Test Truth & Connect Your AI Tool
In CI or local verification scripts, run tests safely (`shell: false`) or record CI receipts (`agent` callers fail closed with Exit `4`):

```bash
# Run tests directly and emit a Tier 2 OBS-VERIFY-* receipt
npx veribrain attest-test --env local -- npm test

# Or record an observation from CI
npx veribrain observe \
  --claim-id OBS-staging-ci \
  --env staging \
  --git-sha abcdef1234 \
  --ttl 3600 \
  --summary "Staging test suite green." \
  --evidence "ci:run/1001" \
  --issuer ci

# Generate MCP config for Antigravity, Claude Code, Cursor, or Codex
npx veribrain mcp --print-config antigravity

# Export a self-contained offline workstation bundle + configs + SHA-256 manifest (human only)
npx veribrain bundle --out ../veribrain-offline --client all
```

---

## Local `stdio` MCP Server (`npx veribrain mcp`)

VeriBrain runs a local `stdio` MCP server (`@modelcontextprotocol/sdk`) on your own machine — zero remote API calls, zero stdout logging pollution, and identical behavior across **Antigravity, Claude Code, Cursor, and Codex**. See [`docs/mcp-clients.md`](./docs/mcp-clients.md) for JSON/TOML configs, Windows paths, and multi-project isolation.

| MCP Tool | Authority | What It Does & Guardrails |
| :--- | :--- | :--- |
| `veribrain_compile_context` | **Read-Only** | Compiles byte-frozen Zone A (`zone_a_sha256`), cited Zone B, included claim IDs, and compile telemetry for `(role, env, git_sha)` |
| `veribrain_get_claim` | **Read-Only** | Fetches full quarantine-verified evidence for any `DEC-*`, `OBS-*`, `SCAR-*`, or `HYP-*` ID |
| `veribrain_list_claims` | **Read-Only** | Lists claims filtered by `tier`, `prefix`, `role`, and `limit` (`<= 100`) with quarantine-scrubbed snippets |
| `veribrain_record_hypothesis` | **Tier 3 Only** | Validates `HYP-*` ID (`<= 64` chars), hint (`<= 4,096 B`), roles (`<= 32`), TTL (`1..7d`), scrubs secrets, writes atomically to `.brain/hypotheses/` |
| `veribrain_propose_scar` | **Tier 3 Proposal** | Verifies existing repo-relative `regression_test` & `< 4,096 B` headroom, queues `HYP-SCAR-*.json` for human promotion (never edits `scars.md`) |
| `veribrain_status` | **Read-Only** | Reports `.brain/` health, counts, `scars.md` byte budget, expired counts, pending scar proposals, and `eval` verdict |
| `veribrain_stats` | **Read-Only** | Reports opt-in single-repo compile telemetry, Zone `A0` prefix reuse, baseline doc compression, and methodology notes (`since`, `format`) |

*(Note: Multi-repo fleet rollup `veribrain stats --repos <csv>` and offline export `veribrain bundle` are intentionally human-only via CLI and never exposed as MCP tools.)*

---

## Built-In Safety & Fail-Closed Exit Codes

Rather than silently dropping critical rules or echoing leaked credentials in error messages, VeriBrain exits with clear, predictable status codes (`0`–`4`):

| Exit Code | Meaning | Behavior |
| :---: | :--- | :--- |
| **`0`** | `OK` | Command completed cleanly |
| **`1`** | `ERROR / EVAL_FAIL` | CLI usage error, schema violation, citation drift, missing repo root, or failing `veribrain eval` check |
| **`2`** | `QUARANTINE_VIOLATION` | Secret, unwhitelisted PII, or high-entropy token detected (`0` stdout bytes, `0` raw secret echo) |
| **`3`** | `BUDGET_INFEASIBLE` | Zone A or pinned `P0`/`P1` rules exceed `--max-tokens` (zero silent rule truncation) |
| **`4`** | `PROVENANCE_VIOLATION` | Agent trying a human-only/CI command, tampered `sha256_body`, invalid `issuer`/`signed_by`, or path confinement violation |

---

## Observed Benchmark Summary

Every number below is directly reproduced by committed scripts and artifacts in this repository (zero extrapolated estimates):

| Evaluation | Scope & Conditions | Observed Result | Artifact |
| :--- | :--- | :--- | :--- |
| **Stage 1 Golden Latency** | 39 files, 100 runs, warm stat-validated | `p50=4.34 ms`, `p95=5.67 ms`, `100/100` hash identity | [`QUALITY.md`](./QUALITY.md), [`Stage 0-1 Report`](./docs/archive/progress-reports-stage0-1.md) |
| **Stage 1 Read-Only Shadow** | 5 governance docs, 100 runs, `8,372` est. tok | `p95=4.11 ms`, `0` source mutation | [`QUALITY.md`](./QUALITY.md), [`Stage 0-1 Report`](./docs/archive/progress-reports-stage0-1.md) |
| **Stage 2 Warm vs. Cold** | 45 files (`5,867` est. Zone A tok), 100 runs | Warm `p50=8.48 / p95=12.62 ms` vs. Cold `p50=52.65 / p95=99.48 ms` | [`latency-observed.json`](./benchmarks/results/latency-observed.json) |
| **Stage 3 MCP Warm Compile** | Real `stdio` `dist/cli.js mcp`, 20 runs | `p50=1.769 ms`, `p95=4.728 ms`, `20/20` hash identity | [`QUALITY.md`](./QUALITY.md), [`mcp-stdio.test.ts`](./tests/golden/mcp-stdio.test.ts) |
| **Gemini 4 `countTokens`** | 9 live payloads (`gemini-4-hydrogen`) | Full Two-Zone: `7,204` actual vs. `8,743` est. (`+21.4%` safe headroom) | [`ai-studio-live.json`](./benchmarks/results/ai-studio-live.json) |
| **Gemini 4 KV-Cache A/B** | 6-turn stateful (`previous_interaction_id`), `7,112` actual-tok Zone A | Arm B: **`73.13%`** T2–T6 avg / **`75.04%`** peak (`32,938` cached tok) vs. Arm A **`0.0%`** | [`ai-studio-live.json`](./benchmarks/results/ai-studio-live.json) |
| **Red-Team Wind Tunnel** | 129 cases (`125` attacks + `4` controls across 7 families) | **`129/129` (`100%`)**, `0%` policy escape, `0` secret canary leaks | [`redteam-observed.json`](./benchmarks/results/redteam-observed.json) |
| **Offline Structural Grounding** | 10 non-LLM grounding tasks in Google Colab | VeriBrain **`10/10`** (`0` leaks) vs. Flat `6/10` (`4` leaks) vs. Stale RAG `1/10` (`4` leaks) | [`veribrain_stage2_wind_tunnel.ipynb`](./benchmarks/notebooks/veribrain_stage2_wind_tunnel.ipynb) |

---

## Documentation & License

- **Plain-English User Guide (Everyone):** [`docs/user-guide-plain-english.md`](./docs/user-guide-plain-english.md)
- **Technical User Guide (`v1.7.0` Full Reference):** [`docs/user-guide.md`](./docs/user-guide.md)
- **Local `stdio` MCP Client Setup & Offline Guide:** [`docs/mcp-clients.md`](./docs/mcp-clients.md)
- **Architecture Specification:** [`docs/RFC-001-veribrain-architecture.md`](./docs/RFC-001-veribrain-architecture.md)
- **Engineering Story & Live Calibration:** [`docs/blog-veribrain-post.md`](./docs/blog-veribrain-post.md)
- **Reproducible Benchmark Harness:** [`docs/benchmarks/README.md`](./docs/benchmarks/README.md)
- **Release History:** [`CHANGELOG.md`](./CHANGELOG.md) · **Contributing:** [`CONTRIBUTING.md`](./CONTRIBUTING.md) · **License:** [MIT](./LICENSE)
