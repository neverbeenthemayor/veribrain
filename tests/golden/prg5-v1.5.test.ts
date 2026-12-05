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
  EXIT_OK,
  EXIT_PROVENANCE_VIOLATION,
  EXIT_QUARANTINE_VIOLATION,
  MAX_SCARS_BYTES,
  METRICS_FILENAME,
  type PruneResult,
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

describe("PRG-5 (v1.5.0) Golden Acceptance Suite (PM-704 veribrain prune)", () => {
  it("runs veribrain prune end-to-end over real dist/cli.js: dry-run invariance, env-scoped & over-budget scar recovery, mirror sync, Exit 4 agent/confinement, Exit 2 flag quarantine, and v1.5.0 parity", () => {
    // 1. Version & package.json parity (zero new runtime deps)
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
      bin: Record<string, string>;
      repository: { url: string };
      dependencies: Record<string, string>;
    };
    expect(pkg.version).toBe("1.6.0");
    expect(pkg.bin.veribrain).toBe("dist/cli.js");
    expect(pkg.repository.url).toBe("git+https://github.com/neverbeenthemayor/veribrain.git");
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@modelcontextprotocol/sdk", "zod"]);

    const verRes = runDistCli(["--version"], REPO_ROOT);
    expect(verRes.status).toBe(EXIT_OK);
    expect(verRes.stdout).toBe("veribrain 1.6.0\n");

    const helpRes = runDistCli(["--help"], REPO_ROOT);
    expect(helpRes.status).toBe(EXIT_OK);
    const helpLines = helpRes.stdout.trimEnd().split("\n");
    expect(helpLines.length).toBeLessThanOrEqual(20);
    expect(helpRes.stdout).toContain("promote / prune");
    for (const line of helpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    const pruneHelp = runDistCli(["prune", "--help"], REPO_ROOT);
    expect(pruneHelp.status).toBe(EXIT_OK);
    const pruneHelpLines = pruneHelp.stdout.trimEnd().split("\n");
    expect(pruneHelpLines.length).toBeLessThanOrEqual(12);
    expect(pruneHelp.stdout).toContain("(human only)");
    expect(pruneHelp.stdout).toContain("Exits:");
    for (const line of pruneHelpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    // 2. Scaffold temp repo + mirror dir with expired & active OBS/HYP/SCAR (>= 4,096 B scars!)
    const repo = makeTempDir("vb-prg5-golden-");
    const mirror = makeTempDir("vb-prg5-golden-mirror-");
    const brainDir = path.join(repo, ".brain");

    expect(runDistCli(["init", "--signed-by", "Ian Mayor"], repo).status).toBe(EXIT_OK);
    mkdirSync(path.join(repo, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(repo, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");
    writeFileSync(path.join(brainDir, "observed", ".gitkeep"), "", "utf8");
    writeFileSync(path.join(brainDir, "hypotheses", ".gitkeep"), "", "utf8");
    writeFileSync(path.join(brainDir, METRICS_FILENAME), '{"ts":"2026-01-01T00:00:00Z"}\n', "utf8");

    const nowMs = Date.now();
    const expiredIso = new Date(nowMs - 48 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const freshIso = new Date(nowMs - 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const futureHypIso = new Date(nowMs + 3 * 24 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const futureScarIso = new Date(nowMs + 20 * 24 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const oldScarCreated = new Date(nowMs - 25 * 24 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const oldScarExpired = new Date(nowMs - 5 * 24 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");

    // Expired local + expired staging + active local OBS
    writeFileSync(
      path.join(brainDir, "observed", "OBS-OLD-LOCAL.json"),
      `${JSON.stringify(
        {
          claim_id: "OBS-OLD-LOCAL",
          env: "local",
          git_sha: "abcdef1234",
          observed_at_utc: expiredIso,
          ttl_seconds: 3600,
          ttl_mode: "sha-pinned",
          roles: ["*"],
          summary: "Old local run.",
          evidence_ref: "verifier:exit=0",
          issuer: "verifier-script",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    writeFileSync(
      path.join(brainDir, "observed", "OBS-OLD-STAGING.json"),
      `${JSON.stringify(
        {
          claim_id: "OBS-OLD-STAGING",
          env: "staging",
          git_sha: "abcdef1234",
          observed_at_utc: expiredIso,
          ttl_seconds: 3600,
          ttl_mode: "env-ttl",
          roles: ["*"],
          summary: "Old staging run.",
          evidence_ref: "verifier:exit=0",
          issuer: "verifier-script",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    writeFileSync(
      path.join(brainDir, "observed", "OBS-ACTIVE.json"),
      `${JSON.stringify(
        {
          claim_id: "OBS-ACTIVE",
          env: "local",
          git_sha: "abcdef1234",
          observed_at_utc: freshIso,
          ttl_seconds: 86400,
          ttl_mode: "env-ttl",
          roles: ["*"],
          summary: "Active run.",
          evidence_ref: "verifier:exit=0",
          issuer: "verifier-script",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const oldHypCreated = new Date(nowMs - 5 * 24 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");
    const oldHypExpired = new Date(nowMs - 2 * 24 * 3600 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, "Z");

    // Expired + active HYP
    writeFileSync(
      path.join(brainDir, "hypotheses", "HYP-OLD.json"),
      `${JSON.stringify(
        {
          id: "HYP-OLD",
          created_at_utc: oldHypCreated,
          expires_at_utc: oldHypExpired,
          roles: ["builder"],
          proposed_by: "agent",
          hint: "Expired tentative note.",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    writeFileSync(
      path.join(brainDir, "hypotheses", "HYP-ACTIVE.json"),
      `${JSON.stringify(
        {
          id: "HYP-ACTIVE",
          created_at_utc: freshIso,
          expires_at_utc: futureHypIso,
          roles: ["builder"],
          proposed_by: "agent",
          hint: "Active tentative note.",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    // Over-budget scars.md (>= 4,096 B) with 18 expired scars + 1 active scar
    const expiredScarBlocks = Array.from({ length: 18 }, (_, idx) =>
      [
        `## SCAR-OLD-${String(idx + 1).padStart(3, "0")}`,
        `- created_at_utc: ${oldScarCreated}`,
        `- expires_at_utc: ${oldScarExpired}`,
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        `- hint: Expired scar block ${idx + 1} with extra detail text to push scars.md past the 4096 byte limit cleanly.`,
      ].join("\n"),
    );
    const activeScarBlock = [
      "## SCAR-KEEP-001",
      `- created_at_utc: ${freshIso}`,
      `- expires_at_utc: ${futureScarIso}`,
      "- regression_test: tests/unit/lock.test.ts#L1",
      "- roles: [*]",
      "- hint: Active golden scar.",
    ].join("\n");
    const overScars = `# VeriBrain Scars (Max 4,096 B, TTL <= 30d)\n\n${expiredScarBlocks.join("\n\n")}\n\n${activeScarBlock}\n`;
    expect(Buffer.byteLength(overScars, "utf8")).toBeGreaterThanOrEqual(MAX_SCARS_BYTES);
    writeFileSync(path.join(brainDir, "scars.md"), overScars, "utf8");

    // Seed mirror dir matching initial brain
    mkdirSync(path.join(mirror, "decided"), { recursive: true });
    writeFileSync(
      path.join(mirror, "config.json"),
      readFileSync(path.join(brainDir, "config.json")),
    );
    writeFileSync(path.join(mirror, "scars.md"), readFileSync(path.join(brainDir, "scars.md")));
    writeFileSync(
      path.join(mirror, "decided", "DEC-001-veribrain-baseline.md"),
      readFileSync(path.join(brainDir, "decided", "DEC-001-veribrain-baseline.md")),
    );

    // 3. --dry-run proves full-tree SHA-256 invariance on BOTH repo and mirror
    const repoHashBefore = hashDirectoryTree(repo);
    const mirrorHashBefore = hashDirectoryTree(mirror);
    const dryRunRes = runDistCli(["prune", "--dry-run", "--mirror-dir", mirror], repo);
    expect(dryRunRes.status, dryRunRes.stderr).toBe(EXIT_OK);
    expect(hashDirectoryTree(repo)).toBe(repoHashBefore);
    expect(hashDirectoryTree(mirror)).toBe(mirrorHashBefore);
    for (const line of dryRunRes.stdout.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
    expect(dryRunRes.stdout).toContain("Would prune 21 expired items");

    // 4. Apply full prune with mirror sync & JSON output
    const applyRes = runDistCli(["prune", "--format", "json", "--mirror-dir", mirror], repo);
    expect(applyRes.status, applyRes.stderr).toBe(EXIT_OK);
    const applyJson = JSON.parse(applyRes.stdout) as PruneResult;
    expect(applyJson.ok).toBe(true);
    expect(applyJson.dry_run).toBe(false);
    expect(applyJson.pruned_count).toBe(21);
    expect(applyJson.pruned_by_tier).toEqual({ observed: 2, hypothesis: 1, scar: 18 });
    expect(applyJson.remaining_counts).toEqual({ observed: 1, hypothesis: 1, scar: 1 });
    expect(applyJson.mirrored_to).toEqual([path.join(mirror, "scars.md")]);

    expect(existsSync(path.join(brainDir, "observed", "OBS-ACTIVE.json"))).toBe(true);
    expect(existsSync(path.join(brainDir, "hypotheses", "HYP-ACTIVE.json"))).toBe(true);
    expect(existsSync(path.join(brainDir, "observed", ".gitkeep"))).toBe(true);
    expect(existsSync(path.join(brainDir, "hypotheses", ".gitkeep"))).toBe(true);
    expect(existsSync(path.join(brainDir, METRICS_FILENAME))).toBe(true);
    expect(existsSync(path.join(brainDir, "decided", "DEC-001-veribrain-baseline.md"))).toBe(true);

    // Post-prune eval --strict --check-mirror exits 0 cleanly!
    const evalRes = runDistCli(
      ["eval", "--strict", "--check-mirror", "--mirror-dir", mirror],
      repo,
    );
    expect(evalRes.status, evalRes.stderr).toBe(EXIT_OK);

    // 5. Agent Exit 4 refusal over real dist/cli.js (even with --dry-run and --bad-flag)
    for (const argv of [["prune"], ["prune", "--dry-run"], ["prune", "--bad-flag"]]) {
      const agentRes = runDistCli(argv, repo, { VERIBRAIN_AGENT: "1" });
      expect(agentRes.status).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(agentRes.stdout).toBe("");
    }

    // 6. Quarantine precedence Exit 2 & confinement Exit 4 over real dist/cli.js
    const splitSecret = ["AIza", "SyGoldenPruneSecretNeverLeak99"].join("");
    const qRes = runDistCli(["prune", "--tier", "invalid", "--env", splitSecret], repo);
    expect(qRes.status).toBe(EXIT_QUARANTINE_VIOLATION);
    expect(qRes.stdout).toBe("");
    expect(qRes.stderr).not.toContain("AIza");

    const symTarget = makeTempDir("vb-prg5-symtarget-");
    const symLink = path.join(repo, "bad-link");
    symlinkSync(symTarget, symLink, process.platform === "win32" ? "junction" : "dir");
    expect(runDistCli(["prune", "--repo-root", symLink], repo).status).toBe(
      EXIT_PROVENANCE_VIOLATION,
    );

    // 7. Dogfood check on VeriBrain repo itself exits 0 cleanly
    const ownPrune = runDistCli(["prune", "--dry-run"], REPO_ROOT);
    expect(ownPrune.status, ownPrune.stderr).toBe(EXIT_OK);
    expect(ownPrune.stdout).toContain("VeriBrain Prune");
  }, 15_000);
});
