import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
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
import { runCli } from "../../src/cli.js";
import {
  type BundleManifest,
  type BundleResult,
  bundleVeriBrain,
  compareAscii,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PROVENANCE_VIOLATION,
  EXIT_QUARANTINE_VIOLATION,
  formatBundleText,
  initBrain,
  runDoctor,
  sha256Hex,
  VeriBrainError,
} from "../../src/index.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "..", "..");
const DIST_CLI = path.join(REPO_ROOT, "dist", "cli.js");

const tempDirs: string[] = [];

function makeTempDir(prefix = "vb-prg7-unit-"): string {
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
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("PRG-7 (v1.7.2) Unit Suite: PM-705 veribrain bundle + PM-706 doctor package.tarball", () => {
  it("PM-705: proves --dry-run zero-write invariance, exports --no-deps and prod-deps bundles with deterministic SHA-256 manifest, excludes dev/repo files, and leaks zero host paths", () => {
    const holder = makeTempDir();
    const dryOut = path.join(holder, "dry-bundle");
    const dryRes = bundleVeriBrain({
      out: dryOut,
      dryRun: true,
      noDeps: true,
      packageRoot: REPO_ROOT,
      envVars: cleanEnv(),
    });
    expect(dryRes.ok).toBe(true);
    expect(dryRes.dry_run).toBe(true);
    expect(dryRes.includes_deps).toBe(false);
    expect(dryRes.veribrain_version).toBe("1.7.2");
    expect(dryRes.out_label).toBe("dry-bundle");
    expect(dryRes.configs_generated).toEqual([
      "configs/antigravity.mcp_config.json",
      "configs/claude-code.mcp.json",
      "configs/codex.config.toml",
      "configs/cursor.mcp.json",
    ]);
    expect(existsSync(dryOut)).toBe(false);

    const dryText = formatBundleText(dryRes);
    expect(dryText).not.toContain(holder);
    expect(dryText).not.toContain(REPO_ROOT);
    for (const line of dryText.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    // Export full prod-deps bundle twice to two distinct directories -> 100% byte-identical manifest.sha256.json!
    const fullOut1 = path.join(holder, "full-1");
    const fullOut2 = path.join(holder, "full-2");
    const res1 = bundleVeriBrain({
      out: fullOut1,
      packageRoot: REPO_ROOT,
      envVars: cleanEnv(),
    });
    const res2 = bundleVeriBrain({
      out: fullOut2,
      packageRoot: REPO_ROOT,
      envVars: cleanEnv(),
    });

    expect(res1.includes_deps).toBe(true);
    expect(res1.manifest_sha256).toBe(res2.manifest_sha256);

    const manifestRaw1 = readFileSync(path.join(fullOut1, "manifest.sha256.json"), "utf8");
    const manifestRaw2 = readFileSync(path.join(fullOut2, "manifest.sha256.json"), "utf8");
    expect(manifestRaw1).toBe(manifestRaw2);
    expect(manifestRaw1.includes("\r")).toBe(false);
    expect(manifestRaw1).not.toContain(holder);
    expect(manifestRaw1).not.toContain(REPO_ROOT);

    const manifest = JSON.parse(manifestRaw1) as BundleManifest;
    expect(manifest.schema_version).toBe("1.0");
    expect(manifest.veribrain_version).toBe("1.7.2");
    expect(manifest.includes_deps).toBe(true);
    expect(manifest.file_count).toBe(manifest.files.length);

    // Every manifest entry exists with exact byte length & SHA-256 and strict ASCII path ordering
    let verifiedTotal = 0;
    for (let i = 0; i < manifest.files.length; i += 1) {
      const entry = manifest.files[i];
      if (!entry) continue;
      if (i > 0) {
        const prev = manifest.files[i - 1];
        expect(prev ? compareAscii(prev.path, entry.path) : -1).toBeLessThan(0);
      }
      const diskPath = path.join(fullOut1, ...entry.path.split("/"));
      expect(existsSync(diskPath)).toBe(true);
      const buf = readFileSync(diskPath);
      expect(buf.byteLength).toBe(entry.bytes);
      expect(sha256Hex(buf)).toBe(entry.sha256);
      verifiedTotal += buf.byteLength;
    }
    expect(verifiedTotal).toBe(manifest.total_bytes);

    // Prod deps included; devDependencies & repo internals strictly excluded!
    expect(
      existsSync(
        path.join(fullOut1, "node_modules", "@modelcontextprotocol", "sdk", "package.json"),
      ),
    ).toBe(true);
    expect(existsSync(path.join(fullOut1, "node_modules", "zod", "package.json"))).toBe(true);
    expect(existsSync(path.join(fullOut1, "node_modules", "typescript"))).toBe(false);
    expect(existsSync(path.join(fullOut1, "node_modules", "vitest"))).toBe(false);
    expect(existsSync(path.join(fullOut1, "node_modules", "@biomejs"))).toBe(false);
    for (const forbidden of [".brain", ".git", "src", "tests", "benchmarks", ".env"]) {
      expect(existsSync(path.join(fullOut1, forbidden))).toBe(false);
    }

    // OFFLINE-SETUP.txt is <= 80 col plain ASCII with preserved indentation, single trailing LF, and zero host paths
    const setupText = readFileSync(path.join(fullOut1, "OFFLINE-SETUP.txt"), "utf8");
    expect(setupText.endsWith("\n")).toBe(true);
    expect(setupText.endsWith("\n\n")).toBe(false);
    expect(setupText.includes("\r")).toBe(false);
    expect(setupText).toContain(
      "   Download the official Node.js 24 LTS Portable .zip on an authorized host",
    );
    expect(setupText).toContain("     node dist/cli.js --version");
    expect(setupText).toContain("  - configs/antigravity.mcp_config.json");
    expect(setupText).toContain("manifest.sha256.json");
    expect(setupText).toContain("veribrain 1.7.2");
    expect(setupText).not.toContain(holder);
    expect(setupText).not.toContain(REPO_ROOT);
    for (const line of setupText.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
  }, 120_000);

  it("PM-705: validates --client filtering, JSON/TOML escaping, and safe --force overwrite vs refusing non-VeriBrain directories", () => {
    const holder = makeTempDir();
    const codexOut = path.join(holder, "codex-only");
    const codexRes = bundleVeriBrain({
      out: codexOut,
      client: "codex",
      nodePath: "C:\\Tools\\node-v24\\node.exe",
      targetDir: "C:\\Tools\\veribrain-bundle\\",
      brainDir: ".brain",
      repoRoot: ".",
      noDeps: true,
      packageRoot: REPO_ROOT,
      envVars: cleanEnv(),
    });
    expect(codexRes.configs_generated).toEqual(["configs/codex.config.toml"]);
    const tomlRaw = readFileSync(path.join(codexOut, "configs", "codex.config.toml"), "utf8");
    expect(tomlRaw).toContain("[mcp_servers.veribrain]");
    expect(tomlRaw).toContain('command = "C:\\\\Tools\\\\node-v24\\\\node.exe"');
    expect(tomlRaw).toContain('"C:/Tools/veribrain-bundle/dist/cli.js"');

    const cursorOut = path.join(holder, "cursor-only");
    const cursorRes = bundleVeriBrain({
      out: cursorOut,
      client: "cursor",
      nodePath: "/opt/node/bin/node",
      targetDir: "/opt/veribrain",
      noDeps: true,
      packageRoot: REPO_ROOT,
      envVars: cleanEnv(),
    });
    expect(cursorRes.configs_generated).toEqual(["configs/cursor.mcp.json"]);
    const cursorJson = JSON.parse(
      readFileSync(path.join(cursorOut, "configs", "cursor.mcp.json"), "utf8"),
    ) as { mcpServers: { veribrain: { command: string; args: string[] } } };
    expect(cursorJson.mcpServers.veribrain.command).toBe("/opt/node/bin/node");
    expect(cursorJson.mcpServers.veribrain.args[0]).toBe("/opt/veribrain/dist/cli.js");

    // Non-empty existing bundle WITHOUT --force -> Exit 1 (bundle_out_not_empty)
    const noForceRes = captureCli(["bundle", "--out", cursorOut, "--no-deps"]);
    expect(noForceRes.code).toBe(EXIT_ERROR);
    expect(noForceRes.stderr).toContain("bundle_out_not_empty");

    // Non-empty existing bundle WITH --force succeeds and cleans stale files
    writeFileSync(path.join(cursorOut, "stale-old-file.txt"), "old\n", "utf8");
    const forceOk = captureCli([
      "bundle",
      "--out",
      cursorOut,
      "--client",
      "antigravity",
      "--no-deps",
      "--force",
      "--format",
      "json",
    ]);
    expect(forceOk.code, forceOk.stderr).toBe(EXIT_OK);
    const parsedForce = JSON.parse(forceOk.stdout) as BundleResult;
    expect(parsedForce.configs_generated).toEqual(["configs/antigravity.mcp_config.json"]);
    expect(existsSync(path.join(cursorOut, "stale-old-file.txt"))).toBe(false);

    // Non-VeriBrain non-empty directory WITH --force -> Exit 1 (bundle_force_denied), NEVER wiped!
    const userDir = path.join(holder, "user-important-folder");
    mkdirSync(userDir, { recursive: true });
    writeFileSync(path.join(userDir, "important.txt"), "do not wipe\n", "utf8");
    const refuseForce = captureCli(["bundle", "--out", userDir, "--force", "--no-deps"]);
    expect(refuseForce.code).toBe(EXIT_ERROR);
    expect(refuseForce.stderr).toContain("bundle_force_denied");
    expect(readFileSync(path.join(userDir, "important.txt"), "utf8")).toBe("do not wipe\n");

    // Non-VeriBrain directory with bogus manifest.sha256.json (missing veribrain_version) -> Exit 1
    writeFileSync(path.join(userDir, "manifest.sha256.json"), '{"other":true}\n', "utf8");
    expect(captureCli(["bundle", "--out", userDir, "--force", "--no-deps"]).code).toBe(EXIT_ERROR);
    expect(existsSync(path.join(userDir, "important.txt"))).toBe(true);

    // Symlinked manifest.sha256.json with --force -> Exit 4
    const extDir = makeTempDir("vb-prg7-ext-");
    const extManifest = path.join(extDir, "manifest.sha256.json");
    writeFileSync(extManifest, '{"veribrain_version":"1.7.2"}\n', "utf8");
    const symManDir = path.join(holder, "sym-manifest-dir");
    mkdirSync(symManDir, { recursive: true });
    if (trySymlinkFileOrDir(extManifest, path.join(symManDir, "manifest.sha256.json"), extDir)) {
      expect(captureCli(["bundle", "--out", symManDir, "--force", "--no-deps"]).code).toBe(
        EXIT_PROVENANCE_VIOLATION,
      );
    }
  });

  it("PM-705: enforces human-only Exit 4, flag quarantine Exit 2 precedence, path confinement & full ancestor symlink walk Exit 4 (zero raw path echo), clean nested temp dry-run Exit 0, and help budgets", () => {
    const holder = makeTempDir();
    const outPath = path.join(holder, "out-dir");

    // 1. Human-only Exit 4 in agent mode (even with --dry-run or bad flags); --help stays Exit 0
    for (const argv of [
      ["bundle", "--out", outPath],
      ["bundle", "--out", outPath, "--dry-run"],
      ["bundle", "--bad-flag"],
    ]) {
      const res = captureCli(argv, { VERIBRAIN_AGENT: "1" });
      expect(res.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(res.stdout).toBe("");
      expect(res.stderr).toContain("agent_bundle_denied");
    }
    expect(captureCli(["bundle", "--help"], { VERIBRAIN_AGENT: "1" }).code).toBe(EXIT_OK);

    let libErr: unknown;
    try {
      bundleVeriBrain({ out: outPath, dryRun: true, envVars: { VERIBRAIN_AGENT: "1" } });
    } catch (err) {
      libErr = err;
    }
    expect(libErr).toBeInstanceOf(VeriBrainError);
    expect((libErr as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);

    // 2. Flag quarantine Exit 2 precedence over Exit 1 (missing --out / invalid format / invalid client), zero secret echo
    const splitSecret = ["AIza", "SyBundleUnitSecretNeverEcho5566"].join("");
    for (const argv of [
      ["bundle", "--out", splitSecret, "--format", "yaml"],
      ["bundle", "--client", splitSecret],
      ["bundle", "--node-path", splitSecret],
      ["bundle", "--target-dir", splitSecret],
      ["bundle", "--brain-dir", splitSecret],
      ["bundle", "--repo-root", splitSecret],
      ["bundle", "--format", splitSecret],
    ]) {
      const qRes = captureCli(argv);
      expect(qRes.code).toBe(EXIT_QUARANTINE_VIOLATION);
      expect(qRes.stdout).toBe("");
      expect(qRes.stderr).not.toContain("AIza");
      expect(qRes.stderr).not.toContain("BundleUnitSecret");
    }

    // Missing --out / invalid enum / unsupported flag -> Exit 1
    expect(captureCli(["bundle"]).code).toBe(EXIT_ERROR);
    expect(captureCli(["bundle", "--out", outPath, "--client", "vscode"]).code).toBe(EXIT_ERROR);
    expect(captureCli(["bundle", "--out", outPath, "--format", "yaml"]).code).toBe(EXIT_ERROR);
    expect(captureCli(["bundle", "--out", outPath, "--strict"]).code).toBe(EXIT_ERROR);

    // 3. Confinement Exit 4 with zero raw path echo
    const uncRes = captureCli(["bundle", "--out", "\\\\hidden-server\\share\\vb-bundle"]);
    expect(uncRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(uncRes.stderr).not.toContain("hidden-server");

    expect(captureCli(["bundle", "--out", `${outPath}\u202Ebad`]).code).toBe(
      EXIT_PROVENANCE_VIOLATION,
    );

    const sysTarget = process.platform === "win32" ? "C:\\Windows\\vb-test" : "/etc/vb-test";
    const sysRes = captureCli(["bundle", "--out", sysTarget]);
    expect(sysRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(sysRes.stderr).not.toContain(sysTarget);

    const prevIso = process.env.VERIBRAIN_ISOLATION_SEGMENTS;
    try {
      process.env.VERIBRAIN_ISOLATION_SEGMENTS = "vb-private-isolated-out";
      const isoRes = captureCli([
        "bundle",
        "--out",
        path.join(holder, "vb-private-isolated-out", "bundle"),
      ]);
      expect(isoRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(isoRes.stderr).not.toContain("vb-private-isolated-out");
    } finally {
      if (prevIso === undefined) {
        delete process.env.VERIBRAIN_ISOLATION_SEGMENTS;
      } else {
        process.env.VERIBRAIN_ISOLATION_SEGMENTS = prevIso;
      }
    }

    // Inside package root, .git, or .brain -> Exit 4
    expect(
      captureCli(["bundle", "--out", path.join(REPO_ROOT, "tmp-bundle-inside-repo"), "--dry-run"])
        .code,
    ).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(
      captureCli(["bundle", "--out", path.join(holder, ".git", "bundle-out"), "--dry-run"]).code,
    ).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(
      captureCli(["bundle", "--out", path.join(holder, ".brain", "bundle-out"), "--dry-run"]).code,
    ).toBe(EXIT_PROVENANCE_VIOLATION);

    // Symlink leaf, symlink ancestor (direct, above existing subdir, AND above new nested child), and regular-file ancestor (ENOTDIR) -> Exit 4
    const symTarget = makeTempDir("vb-prg7-symtarget-");
    mkdirSync(path.join(symTarget, "existing-sub"), { recursive: true });
    const symOut = path.join(holder, "sym-out");
    symlinkSync(symTarget, symOut, process.platform === "win32" ? "junction" : "dir");
    expect(captureCli(["bundle", "--out", symOut, "--dry-run"]).code).toBe(
      EXIT_PROVENANCE_VIOLATION,
    );
    expect(captureCli(["bundle", "--out", path.join(symOut, "child"), "--dry-run"]).code).toBe(
      EXIT_PROVENANCE_VIOLATION,
    );
    expect(
      captureCli(["bundle", "--out", path.join(symOut, "existing-sub"), "--dry-run"]).code,
    ).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(
      captureCli(["bundle", "--out", path.join(symOut, "existing-sub", "new-child"), "--dry-run"])
        .code,
    ).toBe(EXIT_PROVENANCE_VIOLATION);

    // Clean non-symlink nested child under OS temp -> Exit 0 with zero writes on --dry-run
    const cleanNestedOut = path.join(holder, "clean-nested", "child-dir");
    const cleanNestedRes = captureCli([
      "bundle",
      "--out",
      cleanNestedOut,
      "--no-deps",
      "--dry-run",
    ]);
    expect(cleanNestedRes.code, cleanNestedRes.stderr).toBe(EXIT_OK);
    expect(existsSync(path.join(holder, "clean-nested"))).toBe(false);

    const plainFile = path.join(holder, "regular-file.txt");
    writeFileSync(plainFile, "not a dir\n", "utf8");
    const fileAncRes = captureCli(["bundle", "--out", path.join(plainFile, "child"), "--dry-run"]);
    expect(fileAncRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(fileAncRes.stderr).not.toContain("regular-file.txt");

    // 4. Help budgets: global --help <= 20 lines (exact 20), bundle --help <= 12 lines (exact 12), <= 80 cols ASCII
    const globalHelp = captureCli(["--help"]);
    expect(globalHelp.code).toBe(EXIT_OK);
    const globalLines = globalHelp.stdout.trimEnd().split("\n");
    expect(globalLines.length).toBeLessThanOrEqual(20);
    expect(globalHelp.stdout).toContain("veribrain v1.7.2");
    expect(globalHelp.stdout).toContain("mcp / bundle");
    for (const line of globalLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    const bundleHelp = captureCli(["bundle", "--help"]);
    expect(bundleHelp.code).toBe(EXIT_OK);
    const bundleHelpLines = bundleHelp.stdout.trimEnd().split("\n");
    expect(bundleHelpLines.length).toBeLessThanOrEqual(12);
    expect(bundleHelp.stdout).toContain("(human only)");
    expect(bundleHelp.stdout).toContain("--format text|json");
    expect(bundleHelp.stdout).toContain("Exits:");
    for (const line of bundleHelpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
  });

  it("PM-705: preserves hoisted & nested prod dependency versions, confines dep symlinks & bounded climb, validates packageRoot, and wraps FS errors with zero host path leakage", async () => {
    const holder = makeTempDir();

    const makeSyntheticPkg = (
      pkgDir: string,
      deps: Record<string, string>,
      version = "1.7.2",
    ): void => {
      mkdirSync(path.join(pkgDir, "dist"), { recursive: true });
      writeFileSync(
        path.join(pkgDir, "package.json"),
        `${JSON.stringify({ name: "veribrain", version, dependencies: deps }, null, 2)}\n`,
        "utf8",
      );
      writeFileSync(path.join(pkgDir, "LICENSE"), "MIT\n", "utf8");
      writeFileSync(path.join(pkgDir, "README.md"), "# VeriBrain\n", "utf8");
      writeFileSync(path.join(pkgDir, "dist", "cli.js"), "#!/usr/bin/env node\n", "utf8");
    };

    // 1. Hoisted node_modules/veribrain + sibling shared-dep@1.0.0 + outer/node_modules/shared-dep@2.0.0
    //    BOTH versions must be preserved cleanly without overwriting each other!
    const hostDir = path.join(holder, "hoisted-host");
    const hostNm = path.join(hostDir, "node_modules");
    const hoistedPkgRoot = path.join(hostNm, "veribrain");
    makeSyntheticPkg(hoistedPkgRoot, { outer: "1.0.0", "shared-dep": "1.0.0" });

    // Sibling hoisted shared-dep@1.0.0
    const sharedV1Dir = path.join(hostNm, "shared-dep");
    mkdirSync(sharedV1Dir, { recursive: true });
    writeFileSync(
      path.join(sharedV1Dir, "package.json"),
      '{"name":"shared-dep","version":"1.0.0"}\n',
      "utf8",
    );
    writeFileSync(path.join(sharedV1Dir, "index.js"), "export const v = '1.0.0';\n", "utf8");

    // Sibling hoisted outer@1.0.0 with its own nested shared-dep@2.0.0
    const outerDir = path.join(hostNm, "outer");
    const sharedV2Dir = path.join(outerDir, "node_modules", "shared-dep");
    mkdirSync(sharedV2Dir, { recursive: true });
    writeFileSync(
      path.join(outerDir, "package.json"),
      '{"name":"outer","version":"1.0.0","dependencies":{"shared-dep":"2.0.0"}}\n',
      "utf8",
    );
    writeFileSync(path.join(outerDir, "index.js"), "export const outer = true;\n", "utf8");
    writeFileSync(
      path.join(sharedV2Dir, "package.json"),
      '{"name":"shared-dep","version":"2.0.0"}\n',
      "utf8",
    );
    writeFileSync(path.join(sharedV2Dir, "index.js"), "export const v = '2.0.0';\n", "utf8");

    const hoistedOut = path.join(holder, "hoisted-bundle-out");
    const hoistedRes = bundleVeriBrain({
      out: hoistedOut,
      packageRoot: hoistedPkgRoot,
      envVars: cleanEnv(),
    });
    expect(hoistedRes.ok).toBe(true);
    expect(hoistedRes.includes_deps).toBe(true);
    expect(
      JSON.parse(
        readFileSync(path.join(hoistedOut, "node_modules", "shared-dep", "package.json"), "utf8"),
      ),
    ).toMatchObject({ version: "1.0.0" });
    expect(
      JSON.parse(
        readFileSync(
          path.join(
            hoistedOut,
            "node_modules",
            "outer",
            "node_modules",
            "shared-dep",
            "package.json",
          ),
          "utf8",
        ),
      ),
    ).toMatchObject({ version: "2.0.0" });

    // 2. Destination collision fail-closed (Exit 1 bundle_dep_collision, zero raw host paths):
    //    veribrain has its own nested shared-dep@1.5.0 AND outer resolves to hoisted shared-dep@1.0.0
    const veribrainNestedShared = path.join(hoistedPkgRoot, "node_modules", "shared-dep");
    mkdirSync(veribrainNestedShared, { recursive: true });
    writeFileSync(
      path.join(veribrainNestedShared, "package.json"),
      '{"name":"shared-dep","version":"1.5.0"}\n',
      "utf8",
    );
    rmSync(sharedV2Dir, { recursive: true, force: true }); // outer now resolves to hostNm/shared-dep (v1.0.0)
    let collisionErr: unknown;
    try {
      bundleVeriBrain({
        out: path.join(holder, "collision-out"),
        dryRun: true,
        packageRoot: hoistedPkgRoot,
        envVars: cleanEnv(),
      });
    } catch (err) {
      collisionErr = err;
    }
    expect(collisionErr).toBeInstanceOf(VeriBrainError);
    expect((collisionErr as VeriBrainError).exitCode).toBe(EXIT_ERROR);
    expect((collisionErr as VeriBrainError).rule).toBe("bundle_dep_collision");
    expect((collisionErr as VeriBrainError).detail).not.toContain(holder);

    // 3. Production dependency symlink escaping realNmDir -> FAIL CLOSED Exit 4
    const escapeHolder = makeTempDir("vb-prg7-escape-");
    const externalSecretDir = path.join(escapeHolder, "external-outside-nm");
    mkdirSync(externalSecretDir, { recursive: true });
    writeFileSync(
      path.join(externalSecretDir, "package.json"),
      '{"name":"evil-dep","version":"1.0.0"}\n',
      "utf8",
    );
    const escapePkgRoot = path.join(holder, "escape-pkg");
    makeSyntheticPkg(escapePkgRoot, { "evil-dep": "1.0.0" });
    mkdirSync(path.join(escapePkgRoot, "node_modules"), { recursive: true });
    symlinkSync(
      externalSecretDir,
      path.join(escapePkgRoot, "node_modules", "evil-dep"),
      process.platform === "win32" ? "junction" : "dir",
    );
    let depEscapeErr: unknown;
    try {
      bundleVeriBrain({
        out: path.join(holder, "escape-out"),
        dryRun: true,
        packageRoot: escapePkgRoot,
        envVars: cleanEnv(),
      });
    } catch (err) {
      depEscapeErr = err;
    }
    expect(depEscapeErr).toBeInstanceOf(VeriBrainError);
    expect((depEscapeErr as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
    expect((depEscapeErr as VeriBrainError).detail).not.toContain(escapeHolder);

    // 4. Unhoisted repo MUST NOT climb outside realPkgRoot to resolve parent node_modules
    const unhoistedParent = path.join(holder, "unhoisted-parent");
    const parentLeakedDep = path.join(unhoistedParent, "node_modules", "parent-only-dep");
    mkdirSync(parentLeakedDep, { recursive: true });
    writeFileSync(
      path.join(parentLeakedDep, "package.json"),
      '{"name":"parent-only-dep","version":"1.0.0"}\n',
      "utf8",
    );
    const unhoistedRepo = path.join(unhoistedParent, "my-repo");
    makeSyntheticPkg(unhoistedRepo, { "parent-only-dep": "1.0.0" });
    let climbErr: unknown;
    try {
      bundleVeriBrain({
        out: path.join(holder, "unhoisted-out"),
        dryRun: true,
        packageRoot: unhoistedRepo,
        envVars: cleanEnv(),
      });
    } catch (err) {
      climbErr = err;
    }
    expect(climbErr).toBeInstanceOf(VeriBrainError);
    expect((climbErr as VeriBrainError).exitCode).toBe(EXIT_ERROR);
    expect((climbErr as VeriBrainError).rule).toBe("bundle_missing_dependency");

    // 5. Direct options.packageRoot validation (symlink, UNC, control, file, missing) with zero raw path echo
    const symPkgRoot = path.join(holder, "sym-pkg-root");
    symlinkSync(unhoistedRepo, symPkgRoot, process.platform === "win32" ? "junction" : "dir");
    const pkgFile = path.join(holder, "not-a-pkg-dir.txt");
    writeFileSync(pkgFile, "file\n", "utf8");

    for (const badPkgRoot of [
      symPkgRoot,
      pkgFile,
      "\\\\hidden-pkg-server\\share\\veribrain",
      `${unhoistedRepo}\u202Ebad`,
    ]) {
      let pkgErr: unknown;
      try {
        bundleVeriBrain({
          out: path.join(holder, "bad-pkg-out"),
          dryRun: true,
          noDeps: true,
          packageRoot: badPkgRoot,
          envVars: cleanEnv(),
        });
      } catch (err) {
        pkgErr = err;
      }
      expect(pkgErr).toBeInstanceOf(VeriBrainError);
      expect((pkgErr as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
      expect((pkgErr as VeriBrainError).detail).not.toContain("hidden-pkg-server");
      expect((pkgErr as VeriBrainError).detail).not.toContain(holder);
    }

    let missingPkgErr: unknown;
    try {
      bundleVeriBrain({
        out: path.join(holder, "missing-pkg-out"),
        dryRun: true,
        noDeps: true,
        packageRoot: path.join(holder, "does-not-exist-pkg"),
        envVars: cleanEnv(),
      });
    } catch (err) {
      missingPkgErr = err;
    }
    expect(missingPkgErr).toBeInstanceOf(VeriBrainError);
    expect((missingPkgErr as VeriBrainError).exitCode).toBe(EXIT_ERROR);
    expect((missingPkgErr as VeriBrainError).detail).not.toContain("does-not-exist-pkg");

    // 6. Unwrapped FS error protection in Step 9 -> FS_ERROR Exit 1 with ZERO raw host path echo
    const fsErrBundleDir = path.join(holder, "fs-err-target");
    if (process.platform === "win32") {
      // Seed a valid VeriBrain bundle and hold a subdir as a child process cwd so --force rmSync throws EPERM/EBUSY
      bundleVeriBrain({
        out: fsErrBundleDir,
        noDeps: true,
        packageRoot: unhoistedRepo,
        envVars: cleanEnv(),
      });
      const lockedSub = path.join(fsErrBundleDir, "locked-subdir");
      mkdirSync(lockedSub, { recursive: true });
      const lockChild = spawn(
        process.execPath,
        ["-e", "console.log('ready'); setTimeout(()=>{},15000)"],
        {
          cwd: lockedSub,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      await new Promise<void>((resolve) => {
        lockChild.stdout.once("data", () => resolve());
      });
      try {
        let fsErr: unknown;
        try {
          bundleVeriBrain({
            out: fsErrBundleDir,
            force: true,
            noDeps: true,
            packageRoot: unhoistedRepo,
            envVars: cleanEnv(),
          });
        } catch (err) {
          fsErr = err;
        }
        expect(fsErr).toBeInstanceOf(VeriBrainError);
        expect((fsErr as VeriBrainError).exitCode).toBe(EXIT_ERROR);
        expect((fsErr as VeriBrainError).code).toBe("FS_ERROR");
        expect((fsErr as VeriBrainError).detail).not.toContain(holder);
        expect((fsErr as VeriBrainError).detail).not.toContain(fsErrBundleDir);
        expect((fsErr as VeriBrainError).detail).not.toContain("locked-subdir");
      } finally {
        lockChild.kill();
        await new Promise<void>((resolve) => {
          lockChild.once("exit", () => resolve());
        });
      }
    } else if (typeof process.getuid !== "function" || process.getuid() !== 0) {
      mkdirSync(fsErrBundleDir, { recursive: true });
      chmodSync(fsErrBundleDir, 0o555);
      try {
        let fsErr: unknown;
        try {
          bundleVeriBrain({
            out: path.join(fsErrBundleDir, "blocked-child"),
            noDeps: true,
            packageRoot: unhoistedRepo,
            envVars: cleanEnv(),
          });
        } catch (err) {
          fsErr = err;
        }
        expect(fsErr).toBeInstanceOf(VeriBrainError);
        expect((fsErr as VeriBrainError).exitCode).toBe(EXIT_ERROR);
        expect((fsErr as VeriBrainError).code).toBe("FS_ERROR");
        expect((fsErr as VeriBrainError).detail).not.toContain(holder);
        expect((fsErr as VeriBrainError).detail).not.toContain(fsErrBundleDir);
      } finally {
        chmodSync(fsErrBundleDir, 0o755);
      }
    }
  });

  it("PM-706: doctor Check #9 (package.tarball) covers L0 skip, non-npm INFO, files allowlist PASS/WARN/negation, .npmignore PASS/negated WARN, private INFO, publishable WARN + --strict Exit 1, invalid JSON WARN, symlink Exit 4, and read-only invariance", () => {
    const now = new Date("2026-12-07T00:00:00Z");

    // 1. L0 (no .brain/): package.tarball is INFO skipped
    const emptyRepo = makeTempDir();
    const l0 = runDoctor({ repoRoot: emptyRepo, now, envVars: cleanEnv() });
    const l0Pkg = l0.checks.find((c) => c.id === "package.tarball");
    expect(l0Pkg?.tier).toBe("packaging");
    expect(l0Pkg?.status).toBe("INFO");
    expect(l0Pkg?.summary).toContain("skipped");

    // 2. Initialized repo WITHOUT package.json -> INFO, zero fix
    const repo = makeTempDir();
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor", now });
    const noPkg = runDoctor({ repoRoot: repo, now, envVars: cleanEnv() });
    const noPkgCheck = noPkg.checks.find((c) => c.id === "package.tarball");
    expect(noPkgCheck?.status).toBe("INFO");
    expect(noPkgCheck?.summary).toBe("No package.json (not an npm package).");
    expect(noPkgCheck?.fix).toEqual([]);

    // 3. package.json with safe "files" allowlist -> PASS
    writeFileSync(
      path.join(repo, "package.json"),
      `${JSON.stringify({ name: "demo", version: "1.0.0", files: ["dist", "README.md"] }, null, 2)}\n`,
      "utf8",
    );
    const hashBefore = hashDirectoryTree(repo);
    const safeFiles = runDoctor({ repoRoot: repo, now, envVars: cleanEnv() });
    expect(hashDirectoryTree(repo)).toBe(hashBefore); // Strictly read-only!
    expect(safeFiles.checks.find((c) => c.id === "package.tarball")?.status).toBe("PASS");

    // 4. package.json with "files" matching .brain, **/.brain/decided, or "*" -> WARN; with overriding "!.brain/**" -> PASS
    for (const badFiles of [
      ["dist", ".brain"],
      ["dist", "./.brain/**"],
      ["dist", "**/.brain/decided"],
      ["*"],
    ]) {
      writeFileSync(
        path.join(repo, "package.json"),
        `${JSON.stringify({ name: "demo", version: "1.0.0", files: badFiles }, null, 2)}\n`,
        "utf8",
      );
      expect(
        runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
          (c) => c.id === "package.tarball",
        )?.status,
      ).toBe("WARN");
    }
    writeFileSync(
      path.join(repo, "package.json"),
      `${JSON.stringify({ name: "demo", version: "1.0.0", files: ["*", "!.brain/**"] }, null, 2)}\n`,
      "utf8",
    );
    expect(
      runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
        (c) => c.id === "package.tarball",
      )?.status,
    ).toBe("PASS");

    // 5. Publishable package.json without "files" or .npmignore -> WARN (triggers Exit 1 under --strict!)
    writeFileSync(
      path.join(repo, "package.json"),
      `${JSON.stringify({ name: "demo", version: "1.0.0" }, null, 2)}\n`,
      "utf8",
    );
    const pubWarn = runDoctor({ repoRoot: repo, strict: true, now, envVars: cleanEnv() });
    const pubCheck = pubWarn.checks.find((c) => c.id === "package.tarball");
    expect(pubCheck?.status).toBe("WARN");
    expect(pubCheck?.summary.length).toBeLessThanOrEqual(56);
    expect(pubWarn.exit_code).toBe(EXIT_ERROR);

    // 6. Private package.json without "files" or .npmignore -> INFO (does NOT fail check)
    writeFileSync(
      path.join(repo, "package.json"),
      `${JSON.stringify({ name: "demo", version: "1.0.0", private: true }, null, 2)}\n`,
      "utf8",
    );
    const privInfo = runDoctor({ repoRoot: repo, now, envVars: cleanEnv() });
    const privCheck = privInfo.checks.find((c) => c.id === "package.tarball");
    expect(privCheck?.status).toBe("INFO");
    expect(privCheck?.summary.length).toBeLessThanOrEqual(56);
    expect(privCheck?.fix.length).toBeGreaterThan(0);

    // 7. .npmignore excluding .brain/ -> PASS; negated last (.brain/\n!.brain/) -> WARN for publishable!
    writeFileSync(
      path.join(repo, "package.json"),
      `${JSON.stringify({ name: "demo", version: "1.0.0" }, null, 2)}\n`,
      "utf8",
    );
    writeFileSync(path.join(repo, ".npmignore"), "# comment\n.brain/\n", "utf8");
    expect(
      runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
        (c) => c.id === "package.tarball",
      )?.status,
    ).toBe("PASS");

    writeFileSync(path.join(repo, ".npmignore"), ".brain/\n!.brain/\n", "utf8");
    expect(
      runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
        (c) => c.id === "package.tarball",
      )?.status,
    ).toBe("WARN");

    writeFileSync(path.join(repo, ".npmignore"), ".brain/\n!.brain/decided/\n", "utf8");
    expect(
      runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
        (c) => c.id === "package.tarball",
      )?.status,
    ).toBe("WARN");

    writeFileSync(path.join(repo, ".npmignore"), "**/.brain/\n!**/.brain/decided/\n", "utf8");
    expect(
      runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
        (c) => c.id === "package.tarball",
      )?.status,
    ).toBe("WARN");
    rmSync(path.join(repo, ".npmignore"), { force: true });

    // 8. Malformed JSON & oversized (> 256 KiB) package.json -> WARN
    writeFileSync(path.join(repo, "package.json"), "{ invalid json", "utf8");
    expect(
      runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
        (c) => c.id === "package.tarball",
      )?.status,
    ).toBe("WARN");

    writeFileSync(
      path.join(repo, "package.json"),
      `${JSON.stringify({ name: "big", pad: "x".repeat(270 * 1024) })}\n`,
      "utf8",
    );
    expect(
      runDoctor({ repoRoot: repo, now, envVars: cleanEnv() }).checks.find(
        (c) => c.id === "package.tarball",
      )?.status,
    ).toBe("WARN");

    // 9. Symlinked package.json & symlinked .npmignore -> Exit 4 (path_confinement_violation)
    const extDir = makeTempDir("vb-prg7-extpkg-");
    const extPkg = path.join(extDir, "package.json");
    writeFileSync(extPkg, '{"name":"ext"}\n', "utf8");
    rmSync(path.join(repo, "package.json"), { force: true });
    if (trySymlinkFileOrDir(extPkg, path.join(repo, "package.json"), extDir)) {
      let symPkgErr: unknown;
      try {
        runDoctor({ repoRoot: repo, now, envVars: cleanEnv() });
      } catch (err) {
        symPkgErr = err;
      }
      expect(symPkgErr).toBeInstanceOf(VeriBrainError);
      expect((symPkgErr as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
    }

    rmSync(path.join(repo, "package.json"), { force: true });
    writeFileSync(path.join(repo, "package.json"), '{"name":"demo"}\n', "utf8");
    const extIgnore = path.join(extDir, ".npmignore");
    writeFileSync(extIgnore, ".brain/\n", "utf8");
    if (trySymlinkFileOrDir(extIgnore, path.join(repo, ".npmignore"), extDir)) {
      let symIgnErr: unknown;
      try {
        runDoctor({ repoRoot: repo, now, envVars: cleanEnv() });
      } catch (err) {
        symIgnErr = err;
      }
      expect(symIgnErr).toBeInstanceOf(VeriBrainError);
      expect((symIgnErr as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
    }
  });

  it("v1.7.1 regression: CLI uses process.exitCode (zero process.exit) so large bundle --format json stdout drains completely without POSIX pipe truncation", () => {
    const cliSource = readFileSync(path.join(REPO_ROOT, "src", "cli.ts"), "utf8");
    expect(cliSource).not.toMatch(/\bprocess\.exit\s*\(/);
    expect(cliSource).toContain("process.exitCode");

    expect(existsSync(DIST_CLI)).toBe(true);
    const holder = makeTempDir("vb-prg7-stdout-drain-");
    const outDir = path.join(holder, "dry-json-drain");
    const res = spawnSync(
      process.execPath,
      [DIST_CLI, "bundle", "--out", outDir, "--dry-run", "--format", "json"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        env: cleanEnv(),
      },
    );
    expect(res.status, res.stderr).toBe(EXIT_OK);
    expect(res.stdout.length).toBeGreaterThan(150_000);
    const parsed = JSON.parse(res.stdout) as BundleResult;
    expect(parsed.ok).toBe(true);
    expect(parsed.dry_run).toBe(true);
    expect(parsed.veribrain_version).toBe("1.7.2");
    expect(parsed.manifest.files.length).toBe(parsed.file_count);
    expect(existsSync(outDir)).toBe(false);
  }, 60_000);

  it("v1.7.2 regression: bundleVeriBrain accepts valid POSIX and forward-slash --node-path/--target-dir values in configs/* while rejecting adversarial AWS keys", () => {
    const holder = makeTempDir("vb-prg7-posix-cfg-");

    const posixRes = bundleVeriBrain({
      out: path.join(holder, "posix-out"),
      dryRun: true,
      noDeps: true,
      nodePath: "/home/JaneDoe/tools/node-v24.13.0-linux-x64/bin/node",
      targetDir: "/home/JaneDoe/Projects/AcmeApp2026Staging/veribrain-offline",
      packageRoot: REPO_ROOT,
      envVars: cleanEnv(),
    });
    expect(posixRes.ok).toBe(true);
    expect(posixRes.configs_generated).toHaveLength(4);

    const winFwdRes = bundleVeriBrain({
      out: path.join(holder, "winfwd-out"),
      dryRun: true,
      noDeps: true,
      nodePath: "C:/tools/node-v24.13.0-win-x64/node.exe",
      targetDir: "C:/Users/JaneDoe/Projects/AcmeApp2026Staging/veribrain-offline",
      packageRoot: REPO_ROOT,
      envVars: cleanEnv(),
    });
    expect(winFwdRes.ok).toBe(true);
    expect(winFwdRes.configs_generated).toHaveLength(4);

    let awsErr: unknown;
    try {
      bundleVeriBrain({
        out: path.join(holder, "aws-denied-out"),
        dryRun: true,
        noDeps: true,
        targetDir: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        packageRoot: REPO_ROOT,
        envVars: cleanEnv(),
      });
    } catch (err) {
      awsErr = err;
    }
    expect(awsErr).toBeInstanceOf(VeriBrainError);
    expect((awsErr as VeriBrainError).exitCode).toBe(EXIT_QUARANTINE_VIOLATION);
  });
});
