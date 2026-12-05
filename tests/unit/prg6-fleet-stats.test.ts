import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import {
  appendMetricEvent,
  compareAscii,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PROVENANCE_VIOLATION,
  EXIT_QUARANTINE_VIOLATION,
  type FleetStatsResult,
  formatFleetStatsMarkdown,
  formatFleetStatsText,
  initBrain,
  MAX_FLEET_REPOS,
  METRICS_FILENAME,
  runFleetStats,
  runStats,
  sha256Hex,
  VeriBrainError,
} from "../../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "vb-prg6-unit-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function cleanEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VERIBRAIN_AGENT;
  delete env.VERIBRAIN_AGENT_MODE;
  delete env.VERIBRAIN_CALLER_ROLE;
  delete env.VERIBRAIN_METRICS;
  if (extra) {
    Object.assign(env, extra);
  }
  return env;
}

function captureCli(
  args: readonly string[],
  extraEnv?: NodeJS.ProcessEnv,
): { code: number; stdout: string; stderr: string } {
  let stdout = "";
  let stderr = "";
  const code = runCli(args, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    env: cleanEnv(extraEnv),
  });
  return { code, stdout, stderr };
}

function hashDirectoryTree(rootDir: string): string {
  const entries: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort(compareAscii)) {
      const full = path.join(dir, name);
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        entries.push(`L:${rel}`);
      } else if (st.isDirectory()) {
        entries.push(`D:${rel}`);
        walk(full);
      } else if (st.isFile()) {
        entries.push(`F:${rel}:${sha256Hex(readFileSync(full))}`);
      }
    }
  };
  walk(rootDir);
  return sha256Hex(entries.join("\n"));
}

function trySymlinkFileOrDir(targetFile: string, linkPath: string, fallbackDir: string): boolean {
  try {
    symlinkSync(targetFile, linkPath, "file");
    return true;
  } catch {
    if (process.platform === "win32") {
      try {
        symlinkSync(fallbackDir, linkPath, "junction");
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

function setMetricsEnabled(repoRoot: string, enabled: boolean): void {
  const cfgPath = path.join(repoRoot, ".brain", "config.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as Record<string, unknown>;
  cfg.metrics = { enabled };
  writeFileSync(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("PRG-6 (v1.6.0) PM-703 Unit Suite: Fleet Stats (veribrain stats --repos)", () => {
  it("computes exact weighted fleet averages/compression without avg-of-avgs drift, scopes Zone A0 per repo (no cross-repo pooling), stays read-only, and hides raw paths", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const rootHolder = makeTempDir();
    const repoA = path.join(rootHolder, "alpha");
    const repoB = path.join(rootHolder, "beta");
    const repoC = path.join(rootHolder, "gamma");
    const repoD = path.join(rootHolder, "delta");
    for (const r of [repoA, repoB, repoC, repoD]) {
      mkdirSync(r, { recursive: true });
      initBrain({ repoRoot: r, signedBy: "Ian Mayor", now });
    }

    // Repo A: 10 compiles, 40,000 B baseline (10,000 est tok), 1,500 total tok each -> 85.0% compression
    setMetricsEnabled(repoA, true);
    writeFileSync(path.join(repoA, "README.md"), "a".repeat(40_000), "utf8");
    for (let i = 0; i < 10; i += 1) {
      appendMetricEvent(
        path.join(repoA, ".brain"),
        {
          ts: new Date(now.getTime() - (10 - i) * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
          source: i % 2 === 0 ? "cli" : "mcp",
          role: i % 2 === 0 ? "builder" : "cqe",
          env: "local",
          layout: "split",
          zone_a0_sha256: "aaaa11112222",
          zone_a_sha256: "bbbb33334444",
          zone_a0_tokens: 1200,
          zone_a_tokens: 1400,
          zone_b_tokens: 100,
          total_tokens: 1500,
          compile_ms: 4.0,
        },
        { repoRoot: repoA },
      );
    }

    // Repo B: 2 compiles with IDENTICAL zone_a0_sha256 as Repo A (must NOT pool cross-repo!)
    // 16,000 B baseline (4,000 est tok), 3,000 total tok each -> 25.0% compression
    setMetricsEnabled(repoB, true);
    writeFileSync(path.join(repoB, "README.md"), "b".repeat(16_000), "utf8");
    for (let i = 0; i < 2; i += 1) {
      appendMetricEvent(
        path.join(repoB, ".brain"),
        {
          ts: new Date(now.getTime() - (2 - i) * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
          source: "cli",
          role: "builder",
          env: "local",
          layout: "split",
          zone_a0_sha256: "aaaa11112222",
          zone_a_sha256: "cccc55556666",
          zone_a0_tokens: 1500,
          zone_a_tokens: 2000,
          zone_b_tokens: 1000,
          total_tokens: 3000,
          compile_ms: 10.0,
        },
        { repoRoot: repoB },
      );
    }

    // Repo C: disabled metrics, 0 compiles, 20,000 B baseline (5,000 est tok; excluded from weighted compression!)
    writeFileSync(path.join(repoC, "README.md"), "c".repeat(20_000), "utf8");

    // Repo D: enabled metrics, 0 compiles, 0 baseline docs (counts in repos_with_metrics, not repos_with_compiles)
    setMetricsEnabled(repoD, true);

    const hashBefore = hashDirectoryTree(rootHolder);
    const fleet = runFleetStats({
      repos: [repoA, repoB, repoC, repoD],
      since: "30d",
      now,
      envVars: cleanEnv(),
    });
    expect(hashDirectoryTree(rootHolder)).toBe(hashBefore);

    expect(fleet.since).toBe("30d");
    expect(fleet.repos_evaluated).toBe(4);
    expect(fleet.repos_with_metrics).toBe(3);
    expect(fleet.repos_with_compiles).toBe(2);
    expect(fleet.compiles_total).toBe(12);

    // Per-repo scoped (repo, zone_a0_sha256): identical hash in A & B counts as 2 unique prefixes,
    // and only 9 + 1 = 10 reuse hits (NOT 11!)
    expect(fleet.unique_zone_a0_prefixes).toBe(2);
    expect(fleet.zone_a0_eligible_compiles).toBe(12);
    expect(fleet.zone_a0_reuse_hits).toBe(10);
    expect(fleet.zone_a0_reuse_rate_pct).toBe(83.3);
    expect(fleet.cross_role_reuse_hits).toBe(9);

    // Exact weighted averages from raw unrounded sums (zero avg-of-avgs drift!)
    expect(fleet.avg_zone_a0_tokens).toBe(1250);
    expect(fleet.avg_zone_a_tokens).toBe(1500);
    expect(fleet.avg_zone_b_tokens).toBe(250);
    expect(fleet.avg_total_tokens).toBe(1750);
    expect(fleet.avg_compile_ms).toBe(5);

    // Weighted compression across active repos with baseline docs only:
    // Opportunity = 10*10000 + 2*4000 = 108000; Active compiled = 10*1500 + 2*3000 = 21000 -> 80.6%
    expect(fleet.baseline_docs_tokens_est_total).toBe(19000);
    expect(fleet.weighted_compression_ratio_pct).toBe(80.6);

    // Per-repo 90% discount sum: round(9*1200*0.9)=9720 + round(1*1500*0.9)=1350 -> 11070
    expect(fleet.estimated_cached_tokens_saved).toBe(11070);
    expect(fleet.methodology_note).toContain("no cross-repo KV-cache pooling assumed");

    expect(fleet.repos.map((r) => r.label)).toEqual(["alpha", "beta", "gamma", "delta"]);
    expect(fleet.repos[0]?.compression_ratio_pct).toBe(85);
    expect(fleet.repos[1]?.compression_ratio_pct).toBe(25);
    expect(fleet.repos[2]?.enabled).toBe(false);
    expect(fleet.repos[3]?.enabled).toBe(true);

    // Verify all 3 rendered formats contain zero raw filesystem paths & text fits <= 80 cols plain ASCII
    const textOut = formatFleetStatsText(fleet);
    const mdOut = formatFleetStatsMarkdown(fleet);
    const jsonOut = JSON.stringify(fleet, null, 2);
    for (const rendered of [textOut, mdOut, jsonOut]) {
      expect(rendered).not.toContain(rootHolder);
      expect(rendered).not.toContain(repoA);
      expect(rendered).not.toContain(repoB);
    }
    for (const line of textOut.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
    expect(mdOut).toContain("# VeriBrain Fleet ROI & Telemetry Stats (30d)");
    expect(mdOut).toContain("## Per-Repository Breakdown");
    expect(mdOut).toContain("| alpha |");
    expect(mdOut).toContain("## Methodology");

    // Verify single-repo runStats() remains 100% consistent with Repo A
    const singleA = runStats({ repoRoot: repoA, since: "30d", now, envVars: cleanEnv() });
    expect(singleA.compiles_total).toBe(10);
    expect(singleA.compression_ratio_pct).toBe(85);
    expect(singleA.estimated_cache_discount_tokens_at_90pct).toBe(9720);
  });

  it("deduplicates canonical repos in first-seen order, disambiguates colliding basenames (app, app#2, app#3), handles uninitialized repos, and returns null weighted compression when no active baseline exists", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const p1 = makeTempDir("vb-prg6-p1-");
    const p2 = makeTempDir("vb-prg6-p2-");
    const p3 = makeTempDir("vb-prg6-p3-");
    const app1 = path.join(p1, "app");
    const app2 = path.join(p2, "app");
    const app3 = path.join(p3, "app");
    for (const d of [app1, app2, app3]) {
      mkdirSync(d, { recursive: true });
    }
    initBrain({ repoRoot: app1, signedBy: "Ian Mayor", now });
    initBrain({ repoRoot: app2, signedBy: "Ian Mayor", now });
    // app3 intentionally has NO .brain/ directory yet!

    setMetricsEnabled(app1, true);
    appendMetricEvent(
      path.join(app1, ".brain"),
      {
        ts: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
        source: "cli",
        role: "builder",
        env: "local",
        layout: "legacy",
        zone_a0_sha256: "111122223333",
        zone_a_sha256: "111122223333",
        zone_a0_tokens: 500,
        zone_a_tokens: 500,
        zone_b_tokens: 50,
        total_tokens: 550,
        compile_ms: 2.5,
      },
      { repoRoot: app1 },
    );

    const h1 = hashDirectoryTree(app1);
    const h2 = hashDirectoryTree(app2);
    const h3 = hashDirectoryTree(app3);

    const fleet = runFleetStats({
      repos: [app1, app2, app1, app3, app2],
      now,
      envVars: cleanEnv(),
    });

    // Zero writes in any repo (including uninitialized app3)
    expect(hashDirectoryTree(app1)).toBe(h1);
    expect(hashDirectoryTree(app2)).toBe(h2);
    expect(hashDirectoryTree(app3)).toBe(h3);

    expect(fleet.repos_evaluated).toBe(3);
    expect(fleet.repos_with_metrics).toBe(1);
    expect(fleet.repos_with_compiles).toBe(1);
    expect(fleet.repos.map((r) => r.label)).toEqual(["app", "app#2", "app#3"]);
    expect(fleet.weighted_compression_ratio_pct).toBeNull();

    const textOut = formatFleetStatsText(fleet);
    expect(textOut).toContain("Compression (est): n/a");
    expect(textOut).toContain("- app [ON]");
    expect(textOut).toContain("- app#2 [OFF]");
    expect(textOut).toContain("- app#3 [OFF]");
  });

  it("enforces agent Exit 4 refusal (CLI --repos, --repos=, pre-flag, and library), keeps single-repo stats allowed in agent mode, and enforces incompatible flags, empty CSV, and >20 cap", () => {
    const repo = makeTempDir();
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor" });

    // 1. Agent mode refuses --repos and --repos= with Exit 4 (even with bad flags), while --help & single-repo stats stay Exit 0
    for (const argv of [
      ["stats", "--repos", repo],
      ["stats", `--repos=${repo}`],
      ["stats", "--repos", repo, "--unknown-flag"],
      ["stats", "--repos", repo, "--enable"],
    ]) {
      const res = captureCli(argv, { VERIBRAIN_AGENT: "1" });
      expect(res.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(res.stdout).toBe("");
      expect(res.stderr).toContain("agent_fleet_stats_denied");
    }
    expect(captureCli(["stats", "--repos", repo, "--help"], { VERIBRAIN_AGENT: "1" }).code).toBe(
      EXIT_OK,
    );
    expect(captureCli(["stats", "--repo-root", repo], { VERIBRAIN_AGENT: "1" }).code).toBe(EXIT_OK);

    // Direct library call in agent mode -> Exit 4
    let libAgentErr: unknown;
    try {
      runFleetStats({ repos: [repo], envVars: { VERIBRAIN_AGENT: "1" } });
    } catch (err) {
      libAgentErr = err;
    }
    expect(libAgentErr).toBeInstanceOf(VeriBrainError);
    expect((libAgentErr as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
    expect((libAgentErr as VeriBrainError).rule).toBe("agent_fleet_stats_denied");

    // 2. Incompatible flag combinations -> Exit 1
    for (const extraFlag of [
      ["--enable"],
      ["--disable"],
      ["--reset"],
      ["--brain-dir", path.join(repo, ".brain")],
      ["--brain", path.join(repo, ".brain")],
      ["--repo-root", repo],
    ]) {
      const res = captureCli(["stats", "--repos", repo, ...extraFlag]);
      expect(res.code).toBe(EXIT_ERROR);
      expect(res.stderr).toContain("incompatible_fleet_flags");
    }

    // 3. Empty CSV -> Exit 1
    for (const emptyCsv of ["", " , , "]) {
      const res = captureCli(["stats", "--repos", emptyCsv]);
      expect(res.code).toBe(EXIT_ERROR);
      expect(res.stderr).toContain("empty_fleet_repos");
    }

    // 4. > MAX_FLEET_REPOS (21 entries, even unstat'd / duplicate paths) -> Exit 1 BEFORE lstatSync
    const over20 = Array.from({ length: MAX_FLEET_REPOS + 1 }, (_, idx) =>
      path.join(repo, `nonexistent-repo-${idx}`),
    ).join(",");
    const capRes = captureCli(["stats", "--repos", over20]);
    expect(capRes.code).toBe(EXIT_ERROR);
    expect(capRes.stderr).toContain("fleet_repo_limit_exceeded");
    expect(capRes.stderr).not.toContain("nonexistent-repo-0");
  });

  it("enforces raw flag quarantine Exit 2 precedence over Exit 1, path confinement Exit 4/1 with zero raw path echo, OS symlinked parent alias support, and help UX budgets", () => {
    const repo = makeTempDir();
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor" });
    const splitSecret = ["AIza", "SyFleetStatsUnitSecretNeverEcho12"].join("");

    // 1. Flag quarantine Exit 2 wins over Exit 1 (incompatible flags / empty CSV / invalid format) with zero secret echo
    for (const argv of [
      ["stats", "--repos", splitSecret, "--enable"],
      ["stats", "--repos", "", "--format", splitSecret],
      ["stats", "--repos", repo, "--since", splitSecret, "--format", "yaml"],
      ["stats", "--repos", repo, "--baseline-paths", splitSecret],
    ]) {
      const qRes = captureCli(argv);
      expect(qRes.code).toBe(EXIT_QUARANTINE_VIOLATION);
      expect(qRes.stdout).toBe("");
      expect(qRes.stderr).not.toContain("AIza");
      expect(qRes.stderr).not.toContain("FleetStatsUnitSecret");
    }

    // 2. Pre-stat path confinement: UNC, control chars, blocked system path, isolation env -> Exit 4, zero raw path echo
    const uncRes = captureCli(["stats", "--repos", "\\\\hidden-server\\secret-share\\repo"]);
    expect(uncRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(uncRes.stderr).not.toContain("hidden-server");

    const ctrlRes = captureCli(["stats", "--repos", `${repo}\u202Ebad`]);
    expect(ctrlRes.code).toBe(EXIT_PROVENANCE_VIOLATION);

    const sysPath = process.platform === "win32" ? "C:\\Windows" : "/etc";
    const sysRes = captureCli(["stats", "--repos", sysPath]);
    expect(sysRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(sysRes.stderr).not.toContain(sysPath);

    const isoHolder = makeTempDir("vb-prg6-iso-");
    const isoRepo = path.join(isoHolder, "vb-private-isolated-repo");
    mkdirSync(isoRepo, { recursive: true });
    const prevIso = process.env.VERIBRAIN_ISOLATION_SEGMENTS;
    try {
      process.env.VERIBRAIN_ISOLATION_SEGMENTS = "vb-private-isolated";
      const isoRes = captureCli(["stats", "--repos", isoRepo]);
      expect(isoRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(isoRes.stderr).not.toContain("vb-private-isolated");
    } finally {
      if (prevIso === undefined) {
        delete process.env.VERIBRAIN_ISOLATION_SEGMENTS;
      } else {
        process.env.VERIBRAIN_ISOLATION_SEGMENTS = prevIso;
      }
    }

    // 3. Symlinked repo root, regular file, <file>/sub (ENOTDIR) -> Exit 4 with zero raw path echo; ENOENT -> Exit 1 with zero raw path echo
    const symTarget = makeTempDir("vb-prg6-symtarget-");
    const symLink = path.join(repo, "symlinked-repo-secretname");
    symlinkSync(symTarget, symLink, process.platform === "win32" ? "junction" : "dir");
    const symRes = captureCli(["stats", "--repos", symLink]);
    expect(symRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(symRes.stderr).not.toContain("symlinked-repo-secretname");

    const plainFile = path.join(repo, "not-a-repo-dir.txt");
    writeFileSync(plainFile, "hello\n", "utf8");
    const fileRes = captureCli(["stats", "--repos", plainFile]);
    expect(fileRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(fileRes.stderr).not.toContain("not-a-repo-dir.txt");

    const enotdirRes = captureCli(["stats", "--repos", path.join(plainFile, "child")]);
    expect(enotdirRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(enotdirRes.stderr).not.toContain("not-a-repo-dir.txt");

    const missingRes = captureCli(["stats", "--repos", path.join(repo, "missing-secret-folder")]);
    expect(missingRes.code).toBe(EXIT_ERROR);
    expect(missingRes.stderr).toContain("REPO_ROOT_NOT_FOUND");
    expect(missingRes.stderr).not.toContain("missing-secret-folder");

    // 4. Symlinked .brain & symlinked .metrics.jsonl inside target repo -> Exit 4
    const extDir = makeTempDir("vb-prg6-ext-");
    const extMetrics = path.join(extDir, "secret.jsonl");
    writeFileSync(extMetrics, `Secret ${splitSecret}\n`, "utf8");

    const symBrainRepo = makeTempDir();
    initBrain({ repoRoot: symBrainRepo, signedBy: "Ian Mayor" });
    rmSync(path.join(symBrainRepo, ".brain"), { recursive: true, force: true });
    symlinkSync(
      extDir,
      path.join(symBrainRepo, ".brain"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(captureCli(["stats", "--repos", symBrainRepo]).code).toBe(EXIT_PROVENANCE_VIOLATION);

    const symMetricsRepo = makeTempDir();
    initBrain({ repoRoot: symMetricsRepo, signedBy: "Ian Mayor" });
    if (
      trySymlinkFileOrDir(extMetrics, path.join(symMetricsRepo, ".brain", METRICS_FILENAME), extDir)
    ) {
      const mRes = captureCli(["stats", "--repos", symMetricsRepo]);
      expect(mRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(mRes.stderr).not.toContain("AIza");
    }

    // 5. Real non-symlink repo under symlinked parent alias (macOS /var -> /private/var parity) succeeds Exit 0
    const realParent = makeTempDir("vb-prg6-realparent-");
    const childRepo = path.join(realParent, "service-a");
    mkdirSync(childRepo, { recursive: true });
    initBrain({ repoRoot: childRepo, signedBy: "Ian Mayor" });
    const aliasHolder = makeTempDir("vb-prg6-alias-");
    const parentAlias = path.join(aliasHolder, "os-mount-alias");
    symlinkSync(realParent, parentAlias, process.platform === "win32" ? "junction" : "dir");
    const aliasRes = captureCli([
      "stats",
      "--repos",
      path.join(parentAlias, "service-a"),
      "--format",
      "json",
    ]);
    expect(aliasRes.code, aliasRes.stderr).toBe(EXIT_OK);
    const aliasJson = JSON.parse(aliasRes.stdout) as FleetStatsResult;
    expect(aliasJson.repos_evaluated).toBe(1);
    expect(aliasJson.repos[0]?.label).toBe("service-a");

    // 6. Help UX budgets: stats --help <= 12 lines (exact 12), global --help <= 20 lines (exact 20), <= 80 cols ASCII
    const statsHelp = captureCli(["stats", "--help"]);
    expect(statsHelp.code).toBe(EXIT_OK);
    const statsHelpLines = statsHelp.stdout.trimEnd().split("\n");
    expect(statsHelpLines.length).toBeLessThanOrEqual(12);
    expect(statsHelp.stdout).toContain("--repos <csv>");
    expect(statsHelp.stdout).toContain("(human only)");
    for (const line of statsHelpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    const globalHelp = captureCli(["--help"]);
    expect(globalHelp.code).toBe(EXIT_OK);
    const globalHelpLines = globalHelp.stdout.trimEnd().split("\n");
    expect(globalHelpLines.length).toBeLessThanOrEqual(20);
    expect(globalHelp.stdout).toContain("veribrain v1.6.0");
    for (const line of globalHelpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
  });

  it("remediates Security/CQE edge cases (P2-PRG6-1..2, P3-PRG6-1..2, CQE P3-PRG6-2): baseline segment confinement, symlink-to-isolated oracle, long secret basename fallback, --repo-root quarantine precedence, and fleet baseline/corrupt-line accounting", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const splitSecret = ["AIza", "SyFleetRemediatedSecretNeverEcho99"].join("");

    // 1. P2-PRG6-2 + P2-PRG6-1: --baseline-paths traversing through a regular file (README.md/child) -> Exit 4 with zero raw paths
    const repo = makeTempDir();
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor", now });
    writeFileSync(path.join(repo, "README.md"), "# Readme\n", "utf8");

    const fileChildRes = captureCli([
      "stats",
      "--repos",
      repo,
      "--baseline-paths",
      "README.md/child",
    ]);
    expect(fileChildRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(fileChildRes.stderr).toContain("path_confinement_violation");
    expect(fileChildRes.stderr).not.toContain(repo);

    // 2. P2-PRG6-2: --baseline-paths traversing through an in-repo symlinked dir to a nonexistent file -> Exit 4 (NOT Exit 1 oracle!)
    const extDocsTarget = makeTempDir("vb-prg6-extdocs-");
    symlinkSync(
      extDocsTarget,
      path.join(repo, "docs_link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const symMissingBaselineRes = captureCli([
      "stats",
      "--repos",
      repo,
      "--baseline-paths",
      "docs_link/missing-secret-doc.md",
    ]);
    expect(symMissingBaselineRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(symMissingBaselineRes.stderr).toContain("path_confinement_violation");
    expect(symMissingBaselineRes.stderr).not.toContain("missing-secret-doc.md");
    expect(symMissingBaselineRes.stderr).not.toContain(extDocsTarget);

    // 3. P2-PRG6-2: VERIBRAIN_ISOLATION_SEGMENTS via symlinked directory to a missing nested path -> Exit 4 (NOT Exit 1 oracle!)
    const isoRoot = makeTempDir("vb-prg6-isooracle-");
    const isolatedDir = path.join(isoRoot, "vb-secret-isolated-ws");
    const isolatedNested = path.join(isolatedDir, "nested");
    mkdirSync(isolatedNested, { recursive: true });
    const linkHolder = makeTempDir("vb-prg6-isolink-");
    const symlinkToIso = path.join(linkHolder, "innocent-alias");
    symlinkSync(isolatedDir, symlinkToIso, process.platform === "win32" ? "junction" : "dir");

    const prevIso = process.env.VERIBRAIN_ISOLATION_SEGMENTS;
    try {
      process.env.VERIBRAIN_ISOLATION_SEGMENTS = "vb-secret-isolated-ws";
      // Probes symlinkToIso/nested/nonexistent: nearest existing ancestor is symlinkToIso/nested (non-symlink real dir),
      // whose realpathSync resolves inside vb-secret-isolated-ws -> MUST exit 4 (not Exit 1 existence oracle!)
      const isoOracleRes = captureCli([
        "stats",
        "--repos",
        path.join(symlinkToIso, "nested", "nonexistent-child"),
      ]);
      expect(isoOracleRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(isoOracleRes.stderr).toContain("path_confinement_violation");
      expect(isoOracleRes.stderr).not.toContain("vb-secret-isolated-ws");
      expect(isoOracleRes.stderr).not.toContain("nonexistent-child");
    } finally {
      if (prevIso === undefined) {
        delete process.env.VERIBRAIN_ISOLATION_SEGMENTS;
      } else {
        process.env.VERIBRAIN_ISOLATION_SEGMENTS = prevIso;
      }
    }

    // 4. P3-PRG6-1: Long repo basename (> 48 chars) containing a split secret starting near char 45 falls back to "repo"
    const longBaseHolder = makeTempDir("vb-prg6-longbase-");
    const longSecretFolder = path.join(
      longBaseHolder,
      `long-workspace-prefix-0123456789-0123456789-${splitSecret}`,
    );
    mkdirSync(longSecretFolder, { recursive: true });
    initBrain({ repoRoot: longSecretFolder, signedBy: "Ian Mayor", now });
    const prevCwd = process.cwd();
    try {
      process.chdir(longSecretFolder);
      const fleetLong = runFleetStats({ repos: ["."], now, envVars: cleanEnv() });
      expect(fleetLong.repos_evaluated).toBe(1);
      expect(fleetLong.repos[0]?.label).toBe("repo");
      const textLong = formatFleetStatsText(fleetLong);
      expect(textLong).not.toContain("AIza");
      expect(textLong).not.toContain("long-workspace-prefix");
    } finally {
      process.chdir(prevCwd);
    }

    // 5. P3-PRG6-2: veribrain stats --repos . --repo-root <split-secret> (and --brain-dir <split-secret>) -> Exit 2 with zero echo
    for (const extraFlag of ["--repo-root", "--brain-dir"] as const) {
      const qFlagRes = captureCli(["stats", "--repos", repo, extraFlag, splitSecret]);
      expect(qFlagRes.code).toBe(EXIT_QUARANTINE_VIOLATION);
      expect(qFlagRes.stdout).toBe("");
      expect(qFlagRes.stderr).not.toContain("AIza");
      expect(qFlagRes.stderr).not.toContain("FleetRemediatedSecret");
    }

    // 6. CQE P3-PRG6-2: Happy-path --baseline-paths & corrupt .metrics.jsonl line accounting in fleet mode
    const fleetHolder = makeTempDir("vb-prg6-happy-");
    const fRepoA = path.join(fleetHolder, "svc-a");
    const fRepoB = path.join(fleetHolder, "svc-b");
    for (const d of [fRepoA, fRepoB]) {
      mkdirSync(path.join(d, "docs"), { recursive: true });
      initBrain({ repoRoot: d, signedBy: "Ian Mayor", now });
      setMetricsEnabled(d, true);
    }
    writeFileSync(path.join(fRepoA, "docs", "spec.md"), "x".repeat(4000), "utf8"); // 1,000 est tok
    writeFileSync(path.join(fRepoA, "README.md"), "y".repeat(20_000), "utf8"); // excluded by explicit --baseline-paths!
    writeFileSync(path.join(fRepoB, "docs", "spec.md"), "z".repeat(8000), "utf8"); // 2,000 est tok

    appendMetricEvent(
      path.join(fRepoA, ".brain"),
      {
        ts: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
        source: "cli",
        role: "builder",
        env: "local",
        layout: "split",
        zone_a0_sha256: "1234567890ab",
        zone_a_sha256: "1234567890cd",
        zone_a0_tokens: 1100,
        zone_a_tokens: 1200,
        zone_b_tokens: 50,
        total_tokens: 200,
        compile_ms: 3.0,
      },
      { repoRoot: fRepoA },
    );
    // Append 2 corrupt JSONL lines to svc-a and 1 corrupt line to svc-b
    const metricsA = path.join(fRepoA, ".brain", METRICS_FILENAME);
    writeFileSync(
      metricsA,
      `${readFileSync(metricsA, "utf8")}not-valid-json\n{"bad":true}\n`,
      "utf8",
    );
    writeFileSync(path.join(fRepoB, ".brain", METRICS_FILENAME), "{corrupt_line\n", "utf8");

    const happyRes = captureCli([
      "stats",
      "--repos",
      `${fRepoA},${fRepoB}`,
      "--baseline-paths",
      "docs/spec.md",
      "--format",
      "json",
    ]);
    expect(happyRes.code, happyRes.stderr).toBe(EXIT_OK);
    const happyJson = JSON.parse(happyRes.stdout) as FleetStatsResult;
    expect(happyJson.repos_evaluated).toBe(2);
    expect(happyJson.baseline_docs_tokens_est_total).toBe(3000); // 1000 + 2000 (README.md excluded!)
    expect(happyJson.weighted_compression_ratio_pct).toBe(80); // (1000 - 200) / 1000 * 100
    expect(happyJson.skipped_corrupt_lines).toBe(3);
    expect(happyJson.repos[0]?.skipped_corrupt_lines).toBe(2);
    expect(happyJson.repos[1]?.skipped_corrupt_lines).toBe(1);

    const happyText = formatFleetStatsText(happyJson);
    expect(happyText).toContain("Notice: skipped 3 corrupt JSONL line(s)");
    for (const line of happyText.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
  });
});
