# Contributing to VeriBrain

Thank you for contributing to **VeriBrain**. Every change must preserve VeriBrain's core promises: **`$0.00/mo` deterministic compilation**, **zero runtime LLM/cloud dependencies**, **fail-closed provenance**, and **zero raw secret echo**.

---

## Prerequisites

- **Node.js `>= 24.0.0`** (Node.js 24 LTS ESM)
- **Git** with LF (`\n`) line endings configured (enforced by `.gitattributes`)

## Local Development Setup

```bash
git clone https://github.com/neverbeenthemayor/veribrain.git
cd veribrain
npm ci
```

## Required Verification Gates

Run every check below before opening a pull request so code, types, formatting, security, and docs stay verified end-to-end:

```bash
# 1. Type-check against Node 24 LTS types
npm run typecheck

# 2. Lint and format check (Biome — 0 errors, 0 warnings)
npm run lint

# 3. Build TypeScript ESM output + declarations into dist/
npm run build

# 4. Run full Unit + Golden Context Eval + Stdio MCP test suites
npm test

# 5. Verify .brain/ store provenance and documentation citations
node dist/cli.js eval --strict
node dist/cli.js check-citations

# 6. Run the $0 129-case Red-Team Wind Tunnel
node benchmarks/run_redteam.mjs

# 7. Verify dependency security and package tarball contents
npm audit --omit=dev
npm audit --audit-level=high
npm pack --dry-run
```

## Engineering & Review Standards

- **Zero Self-Verification:** Architectural, compiler, and security changes require independent review rather than self-approval. Code changes in `src/**` should include targeted unit tests under `tests/unit/**` and end-to-end CLI/golden tests under `tests/golden/**` where applicable.
- **Zero Runtime LLM or Cloud Dependencies:** Core `package.json` `dependencies` stay strictly limited to the local `stdio` MCP bridge (`@modelcontextprotocol/sdk` and `zod`). Never add LLM SDKs, vector databases, or telemetry calls to runtime code.
- **Byte-Frozen Zone A Discipline:** Never place timestamps, git SHAs, environment names, host paths, or volatile counters inside Zone A static prefix text.
- **Pure LF & Strict ESM:** Use explicit `.js` extensions on relative TypeScript ESM imports and pure LF (`\n`) line endings across all source, test, config, and Markdown files.
- **Empirical & Citation Honesty:** Benchmark numbers in docs must come strictly from committed, reproducible scripts under `benchmarks/` or `tests/`. Keep concrete uncreated example claim IDs inside fenced code blocks so `check-citations` stays clean.

## Security & Responsible Disclosure

- **Never commit real secrets, API keys, or personal PII** — even inside test fixtures (build synthetic secret strings cleanly in tests).
- If you discover a quarantine bypass, prompt-injection escape, path-traversal flaw, or provenance gap, open a private security advisory or contact the repository maintainer via GitHub before sharing exploitable details publicly.
