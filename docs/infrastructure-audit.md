# VeriBrain — Active Infrastructure & Post-Deploy Audit Log

- **Owner:** Chief Infrastructure Engineer (CIE) · **Release Target:** `v1.7.0` (`PRG-7` · `2026-12-07`)
- **Repository:** `https://github.com/neverbeenthemayor/veribrain` (`PUBLIC` · `main`, `staging`, `pre-staging`)
- **Architecture Mode:** Local-First Node.js 24 LTS CLI + Local `stdio` MCP (`7` tools; NO Firebase Hosting / Cloud Run / Vector DB deploys)

| Check / Target | Status | Date / Gate | Evidence / Notes |
|---|---|---|---|
| **Public GitHub Repo & Branch/Tag Protection** | `PASS` | `2026-11-26` | `neverbeenthemayor/veribrain` (`PUBLIC`); Rulesets `28172892` (branch) & `28172893` (tags `v*`), Secret Scanning + Push Protection, Private Vulnerability Reporting, Fork PR approval, SHA-pinned GitHub-owned Actions active |
| **Live Public Releases (`v1.1.0`–`v1.6.0`)** | `PASS` | `2026-12-06` | Signed `7d51715` (`v1.1.0`), `4aab244` (`v1.2.0`), `6d8b90c` (`v1.3.0`), `01c721b` (`v1.4.0`), `0ee1f56` (`v1.5.0`), & `5a68539` (`v1.6.0` synced across `pre-staging`/`staging`/`main`, signed tag `v1.6.0`, live `npm view veribrain version` = `1.6.0`) |
| **3-Job SHA-Pinned CI & Governance (`.github/workflows/ci.yml`)** | `PASS` | `PRG-7` (`v1.7.0`) | `NODE_VERSION: '24'`, `Contributor Policy Guardrail` (`deps=@modelcontextprotocol/sdk,zod`, `LF=clean`), `timeout-minutes: 5`, `.gitignore` excludes `.brain/.metrics.jsonl`/`.json`, `CODEOWNERS` covers `/src/commands/bundle.ts` + `* @neverbeenthemayor` |
| **PRG-7 `v1.7.0` Packaging & Zero-Warn Tarball (`PM-705`+`706`)** | `PASS` | `PRG-7` (`v1.7.0`) | `package.json` & `package-lock.json` (`v3`) synced at `veribrain@1.7.0` (`"bin": { "veribrain": "dist/cli.js" }`, `"repository.url": "git+https://github.com/neverbeenthemayor/veribrain.git"`); `npm publish --dry-run` -> `veribrain-1.7.0.tgz` (`58` files: `54` `dist/**` incl. `dist/commands/bundle.{js,d.ts}` + `README`/`CHANGELOG`/`LICENSE`/`package.json`, `156.9 kB` packed / `815.9 kB` unpacked, **0 `npm warn publish` lines**, excludes `.brain/`) |
| **PRG-7 `v1.7.0` Supply Chain, Cross-OS & Hoisted Closure** | `PASS` | `PRG-7` (`v1.7.0`) | Runtime `dependencies` strictly `2` (`@modelcontextprotocol/sdk@1.32.2`, `zod@4.6.7`, `cross-spawn@7.1.2`); `npm audit --omit=dev` & `--audit-level=high` -> `found 0 vulnerabilities`; `0` LLM/cloud deps; `bundle.ts` preserves hoisted + nested `node_modules` cleanly w/ verified `darwin` root aliases & Windows 8.3 parity |
| **CLI Shebang & Pure LF Parity (`dist/cli.js`)** | `PASS` | `PRG-7` (`v1.7.0`) | Exact pure LF shebang `#!/usr/bin/env node\n` (`0` CR bytes), `node ./dist/cli.js --version` -> `veribrain 1.7.0`, `CR_VIOLATIONS=0` across all modified/added repo & `dist/` files |
| **Zero Cloud Infra & Scale-to-Zero Guardrail** | `PASS` | `2026-12-07` | Zero Firebase/Cloud Run/Vector DB deployments; `apphosting*.yaml` (`minInstances: 0`) intact for Playbook `v2.0` `--verify`; external workspace isolation enforced via `VERIBRAIN_ISOLATION_SEGMENTS` |
| **Active Register Token-Diet (`< 8,192 B`)** | `PASS` | `2026-12-07` | All 7 active registers verified `< 8,192 B` & pure LF (`0` CRLF) |
