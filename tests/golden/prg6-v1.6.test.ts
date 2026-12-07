import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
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
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  compareAscii,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PROVENANCE_VIOLATION,
  EXIT_QUARANTINE_VIOLATION,
  type FleetStatsResult,
  MAX_FLEET_REPOS,
  sha256Hex,
} from "../../src/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "..", "..");
const DIST_CLI = path.join(REPO_ROOT, "dist", "cli.js");

const extraCleanupDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  extraCleanupDirs.push(dir);
  return dir;
}

function runDistCli(
  args: readonly string[],
  cwd: string,
  extraEnv?: NodeJS.ProcessEnv,
): { status: number; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VERIBRAIN_AGENT;
  delete env.VERIBRAIN_AGENT_MODE;
  delete env.VERIBRAIN_CALLER_ROLE;
  delete env.VERIBRAIN_METRICS;
  if (extraEnv) {
    Object.assign(env, extraEnv);
  }
  const res = spawnSync(process.execPath, [DIST_CLI, ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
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

beforeAll(() => {
  if (!existsSync(DIST_CLI)) {
    const tscEntry = path.join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
    execFileSync(process.execPath, [tscEntry, "-p", "tsconfig.build.json"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
  expect(existsSync(DIST_CLI)).toBe(true);
});

afterEach(() => {
  while (extraCleanupDirs.length > 0) {
    const dir = extraCleanupDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("PRG-6 (v1.6.0) Golden Acceptance Suite (PM-703 veribrain stats --repos)", () => {
  it("runs veribrain stats --repos end-to-end over real dist/cli.js: weighted fleet rollup, collision labels, read-only invariance, agent Exit 4, quarantine Exit 2, confinement Exit 4/1, and v1.6.0 parity", () => {
    // 1. Version, package.json, & help parity (zero new runtime deps)
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
      bin: Record<string, string>;
      repository: { url: string };
      dependencies: Record<string, string>;
    };
    expect(pkg.version).toBe("1.7.0");
    expect(pkg.bin.veribrain).toBe("dist/cli.js");
    expect(pkg.repository.url).toBe("git+https://github.com/neverbeenthemayor/veribrain.git");
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@modelcontextprotocol/sdk", "zod"]);

    const verRes = runDistCli(["--version"], REPO_ROOT);
    expect(verRes.status).toBe(EXIT_OK);
    expect(verRes.stdout).toBe("veribrain 1.7.0\n");

    const globalHelp = runDistCli(["--help"], REPO_ROOT);
    expect(globalHelp.status).toBe(EXIT_OK);
    const globalLines = globalHelp.stdout.trimEnd().split("\n");
    expect(globalLines.length).toBeLessThanOrEqual(20);
    for (const line of globalLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    const statsHelp = runDistCli(["stats", "--help"], REPO_ROOT);
    expect(statsHelp.status).toBe(EXIT_OK);
    const statsHelpLines = statsHelp.stdout.trimEnd().split("\n");
    expect(statsHelpLines.length).toBeLessThanOrEqual(12);
    expect(statsHelp.stdout).toContain("--repos <csv>");
    for (const line of statsHelpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    // 2. Build 3 local repos (2 colliding basenames "app" + 1 disabled "docs-only")
    const workspace = makeTempDir("vb-prg6-golden-");
    const app1 = path.join(workspace, "org-a", "app");
    const app2 = path.join(workspace, "org-b", "app");
    const docsOnly = path.join(workspace, "docs-only");
    for (const dir of [app1, app2, docsOnly]) {
      mkdirSync(dir, { recursive: true });
      expect(runDistCli(["init", "--signed-by", "Ian Mayor"], dir).status).toBe(EXIT_OK);
    }

    const longBody = Array.from(
      { length: 24 },
      (_, idx) =>
        `${idx + 1}. Deterministic context compilation requires byte-frozen Zone A0 headers, verified Tier 1 decisions, and strict zero-secret provenance gates across all roles.`,
    ).join("\n");

    for (const activeRepo of [app1, app2]) {
      expect(
        runDistCli(
          [
            "decide",
            "--id",
            "DEC-002",
            "--priority",
            "P0",
            "--roles",
            "*",
            "--signed-by",
            "Ian Mayor",
            "--title",
            "Shared Floor",
            "--body",
            longBody,
          ],
          activeRepo,
        ).status,
      ).toBe(EXIT_OK);
      expect(runDistCli(["stats", "--enable"], activeRepo).status).toBe(EXIT_OK);
      writeFileSync(path.join(activeRepo, "README.md"), "# Guide\n".repeat(4000), "utf8");
    }

    // Record 3 compiles in app1 (builder, cqe, security) & 1 compile in app2 (builder)
    for (const role of ["builder", "cqe", "security"]) {
      expect(
        runDistCli(["compile", "--role", role, "--env", "local", "--zone-a-layout", "split"], app1)
          .status,
      ).toBe(EXIT_OK);
    }
    expect(
      runDistCli(
        ["compile", "--role", "builder", "--env", "local", "--zone-a-layout", "split"],
        app2,
      ).status,
    ).toBe(EXIT_OK);

    // 3. Run fleet stats in text, md, & json modes and prove strict read-only tree invariance
    const hashBefore = hashDirectoryTree(workspace);
    const csvArg = [app1, app2, app1, docsOnly].join(",");

    const textRes = runDistCli(["stats", "--repos", csvArg, "--format", "text"], REPO_ROOT);
    const mdRes = runDistCli(["stats", "--repos", csvArg, "--format", "md"], REPO_ROOT);
    const jsonRes = runDistCli(["stats", "--repos", csvArg, "--format", "json"], REPO_ROOT);

    expect(hashDirectoryTree(workspace)).toBe(hashBefore);
    expect(textRes.status, textRes.stderr).toBe(EXIT_OK);
    expect(mdRes.status, mdRes.stderr).toBe(EXIT_OK);
    expect(jsonRes.status, jsonRes.stderr).toBe(EXIT_OK);

    const fleet = JSON.parse(jsonRes.stdout) as FleetStatsResult;
    expect(fleet.repos_evaluated).toBe(3);
    expect(fleet.repos_with_metrics).toBe(2);
    expect(fleet.repos_with_compiles).toBe(2);
    expect(fleet.compiles_total).toBe(4);
    expect(fleet.unique_zone_a0_prefixes).toBe(2); // Per-repo scoped despite identical DEC-002!
    expect(fleet.zone_a0_reuse_hits).toBe(2); // 2 repeat hits in app1, 0 in app2 (no cross-repo pooling!)
    expect(fleet.cross_role_reuse_hits).toBe(2);
    expect(fleet.repos.map((r) => r.label)).toEqual(["app", "app#2", "docs-only"]);
    expect(fleet.weighted_compression_ratio_pct).not.toBeNull();

    for (const out of [textRes.stdout, mdRes.stdout, jsonRes.stdout]) {
      expect(out).not.toContain(workspace);
      expect(out).not.toContain("org-a");
      expect(out).not.toContain("org-b");
    }
    for (const line of textRes.stdout.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
    expect(mdRes.stdout).toContain("| app |");
    expect(mdRes.stdout).toContain("| app#2 |");

    // 4. Security gates over real dist/cli.js
    expect(runDistCli(["stats", "--repos", app1], REPO_ROOT, { VERIBRAIN_AGENT: "1" }).status).toBe(
      EXIT_PROVENANCE_VIOLATION,
    );
    expect(
      runDistCli(["stats", `--repos=${app1}`], REPO_ROOT, { VERIBRAIN_AGENT: "1" }).status,
    ).toBe(EXIT_PROVENANCE_VIOLATION);
    // Single-repo stats stays allowed in agent mode!
    expect(runDistCli(["stats"], app1, { VERIBRAIN_AGENT: "1" }).status).toBe(EXIT_OK);

    // Flag quarantine Exit 2 beats Exit 1 (including --repo-root secret on --repos)
    const splitSecret = ["AIza", "SyGoldenFleetStatsSecretNeverLeak"].join("");
    for (const argv of [
      ["stats", "--repos", splitSecret, "--enable"],
      ["stats", "--repos", ".", "--repo-root", splitSecret],
    ]) {
      const qRes = runDistCli(argv, REPO_ROOT);
      expect(qRes.status).toBe(EXIT_QUARANTINE_VIOLATION);
      expect(qRes.stdout).toBe("");
      expect(qRes.stderr).not.toContain("AIza");
    }

    // > 20 entries cap Exit 1
    const tooMany = Array.from({ length: MAX_FLEET_REPOS + 1 }, () => app1).join(",");
    expect(runDistCli(["stats", "--repos", tooMany], REPO_ROOT).status).toBe(EXIT_ERROR);

    // Symlink Exit 4 & ENOENT Exit 1 (zero raw path echo)
    const symLink = path.join(workspace, "sym-link-hidden");
    symlinkSync(app1, symLink, process.platform === "win32" ? "junction" : "dir");
    const symRes = runDistCli(["stats", "--repos", symLink], REPO_ROOT);
    expect(symRes.status).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(symRes.stderr).not.toContain("sym-link-hidden");

    const missingRes = runDistCli(
      ["stats", "--repos", path.join(workspace, "no-such-secret-repo")],
      REPO_ROOT,
    );
    expect(missingRes.status).toBe(EXIT_ERROR);
    expect(missingRes.stderr).not.toContain("no-such-secret-repo");

    // 5. Dogfood check on VeriBrain repo itself exits 0 cleanly
    const dogfood = runDistCli(["stats", "--repos", ".", "--format", "text"], REPO_ROOT);
    expect(dogfood.status, dogfood.stderr).toBe(EXIT_OK);
    expect(dogfood.stdout).toContain("VeriBrain Fleet Stats");
  }, 15_000);
});
