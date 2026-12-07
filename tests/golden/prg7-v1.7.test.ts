import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type BundleResult,
  type DoctorResult,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PROVENANCE_VIOLATION,
  EXIT_QUARANTINE_VIOLATION,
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

function runNodeCli(
  cliScript: string,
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
  const res = spawnSync(process.execPath, [cliScript, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env,
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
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

describe("PRG-7 (v1.7.2) Golden Acceptance Suite (PM-705 veribrain bundle + PM-706 doctor package.tarball)", () => {
  it("exports a standalone deterministic offline bundle (running CLI & 7-tool stdio MCP from an isolated cwd), enforces Exit 4/2 gates, and verifies doctor package.tarball + v1.7.2 parity", async () => {
    // 1. Version, package.json, & help parity (zero new runtime deps)
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
      bin: Record<string, string>;
      repository: { url: string };
      dependencies: Record<string, string>;
    };
    expect(pkg.version).toBe("1.7.2");
    expect(pkg.bin.veribrain).toBe("dist/cli.js");
    expect(pkg.repository.url).toBe("git+https://github.com/neverbeenthemayor/veribrain.git");
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@modelcontextprotocol/sdk", "zod"]);

    const verRes = runNodeCli(DIST_CLI, ["--version"], REPO_ROOT);
    expect(verRes.status).toBe(EXIT_OK);
    expect(verRes.stdout).toBe("veribrain 1.7.2\n");

    const globalHelp = runNodeCli(DIST_CLI, ["--help"], REPO_ROOT);
    expect(globalHelp.status).toBe(EXIT_OK);
    expect(globalHelp.stdout.trimEnd().split("\n").length).toBeLessThanOrEqual(20);
    expect(globalHelp.stdout).toContain("mcp / bundle");

    const bundleHelp = runNodeCli(DIST_CLI, ["bundle", "--help"], REPO_ROOT);
    expect(bundleHelp.status).toBe(EXIT_OK);
    const bundleHelpLines = bundleHelp.stdout.trimEnd().split("\n");
    expect(bundleHelpLines.length).toBeLessThanOrEqual(12);
    for (const line of bundleHelpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    // 2. Export two full standalone bundles via dist/cli.js -> byte-identical manifest.sha256.json
    const workRoot = makeTempDir("vb-prg7-golden-");
    const bundle1 = path.join(workRoot, "bundle-a");
    const bundle2 = path.join(workRoot, "bundle-b");

    const exp1 = runNodeCli(DIST_CLI, ["bundle", "--out", bundle1, "--format", "json"], REPO_ROOT);
    expect(exp1.status, exp1.stderr).toBe(EXIT_OK);
    const res1 = JSON.parse(exp1.stdout) as BundleResult;
    expect(res1.ok).toBe(true);
    expect(res1.dry_run).toBe(false);
    expect(res1.includes_deps).toBe(true);
    expect(res1.veribrain_version).toBe("1.7.2");
    expect(res1.out_label).toBe("bundle-a");

    const exp2 = runNodeCli(DIST_CLI, ["bundle", "--out", bundle2, "--format", "json"], REPO_ROOT);
    expect(exp2.status, exp2.stderr).toBe(EXIT_OK);
    const res2 = JSON.parse(exp2.stdout) as BundleResult;
    expect(res1.manifest_sha256).toBe(res2.manifest_sha256);
    expect(readFileSync(path.join(bundle1, "manifest.sha256.json"), "utf8")).toBe(
      readFileSync(path.join(bundle2, "manifest.sha256.json"), "utf8"),
    );

    // Zero .brain/.git/src/tests/benchmarks inside exported bundle
    for (const forbidden of [".brain", ".git", "src", "tests", "benchmarks"]) {
      expect(existsSync(path.join(bundle1, forbidden))).toBe(false);
    }

    // 3. Execute exported standalone bundle CLI & real 7-tool stdio MCP from an isolated temp cwd outside repo!
    const isolatedRepo = makeTempDir("vb-prg7-isolated-");
    const bundledCli = path.join(bundle1, "dist", "cli.js");

    const standaloneVer = runNodeCli(bundledCli, ["--version"], isolatedRepo);
    expect(standaloneVer.status, standaloneVer.stderr).toBe(EXIT_OK);
    expect(standaloneVer.stdout).toBe("veribrain 1.7.2\n");

    expect(runNodeCli(bundledCli, ["init", "--signed-by", "Ian Mayor"], isolatedRepo).status).toBe(
      EXIT_OK,
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bundledCli, "mcp", "--brain-dir", ".brain", "--repo-root", isolatedRepo],
      cwd: isolatedRepo,
      stderr: "pipe",
    });
    const client = new Client({ name: "prg7-golden-client", version: "1.0.0" });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      const toolNames = tools.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "veribrain_compile_context",
        "veribrain_get_claim",
        "veribrain_list_claims",
        "veribrain_propose_scar",
        "veribrain_record_hypothesis",
        "veribrain_stats",
        "veribrain_status",
      ]);
    } finally {
      await client.close();
    }

    // 4. Security gates over real dist/cli.js (agent Exit 4 & quarantine Exit 2)
    const agentOut = path.join(workRoot, "agent-denied");
    expect(
      runNodeCli(DIST_CLI, ["bundle", "--out", agentOut, "--dry-run"], REPO_ROOT, {
        VERIBRAIN_AGENT: "1",
      }).status,
    ).toBe(EXIT_PROVENANCE_VIOLATION);

    const splitSecret = ["AIza", "SyGoldenBundleSecretNeverLeak77"].join("");
    const qRes = runNodeCli(
      DIST_CLI,
      ["bundle", "--out", splitSecret, "--format", "yaml"],
      REPO_ROOT,
    );
    expect(qRes.status).toBe(EXIT_QUARANTINE_VIOLATION);
    expect(qRes.stdout).toBe("");
    expect(qRes.stderr).not.toContain("AIza");

    // 5. PM-706 doctor package.tarball over real dist/cli.js
    const ownDoc = runNodeCli(DIST_CLI, ["doctor", "--format", "json"], REPO_ROOT);
    expect(ownDoc.status, ownDoc.stderr).toBe(EXIT_OK);
    const ownDocJson = JSON.parse(ownDoc.stdout) as DoctorResult;
    const ownPkgCheck = ownDocJson.checks.find((c) => c.id === "package.tarball");
    expect(ownPkgCheck?.status).toBe("PASS");

    // Publishable temp npm + .brain repo lacking files/.npmignore -> WARN + --strict Exit 1
    const npmRepo = path.join(workRoot, "adopter-npm-repo");
    mkdirSync(npmRepo, { recursive: true });
    expect(runNodeCli(DIST_CLI, ["init", "--signed-by", "Ian Mayor"], npmRepo).status).toBe(
      EXIT_OK,
    );
    writeFileSync(
      path.join(npmRepo, "package.json"),
      `${JSON.stringify({ name: "adopter-pkg", version: "1.0.0" }, null, 2)}\n`,
      "utf8",
    );

    const warnDoc = runNodeCli(DIST_CLI, ["doctor", "--format", "json"], npmRepo);
    expect(warnDoc.status, warnDoc.stderr).toBe(EXIT_OK);
    const warnDocJson = JSON.parse(warnDoc.stdout) as DoctorResult;
    expect(warnDocJson.checks.find((c) => c.id === "package.tarball")?.status).toBe("WARN");
    expect(runNodeCli(DIST_CLI, ["doctor", "--strict"], npmRepo).status).toBe(EXIT_ERROR);

    // Adding .npmignore with .brain/ flips package.tarball to PASS!
    writeFileSync(path.join(npmRepo, ".npmignore"), ".brain/\n", "utf8");
    const passDoc = runNodeCli(DIST_CLI, ["doctor", "--format", "json"], npmRepo);
    expect(passDoc.status, passDoc.stderr).toBe(EXIT_OK);
    const passDocJson = JSON.parse(passDoc.stdout) as DoctorResult;
    expect(passDocJson.checks.find((c) => c.id === "package.tarball")?.status).toBe("PASS");
  }, 120_000);
});
