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
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/cli.js";
import {
  compareAscii,
  EXIT_ERROR,
  EXIT_OK,
  EXIT_PROVENANCE_VIOLATION,
  EXIT_QUARANTINE_VIOLATION,
  evaluateBrain,
  formatPruneText,
  initBrain,
  MAX_SCARS_BYTES,
  METRICS_FILENAME,
  type PruneResult,
  pruneBrain,
  sha256Hex,
  VeriBrainError,
} from "../../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "vb-prg5-unit-"): string {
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

function writeObservedJson(
  brainDir: string,
  fileName: string,
  record: {
    claim_id: string;
    env: "local" | "pre-staging" | "staging" | "prod";
    observed_at_utc: string;
    ttl_seconds: number;
    ttl_mode?: "sha-pinned" | "env-ttl";
    git_sha?: string;
    summary?: string;
  },
): string {
  const obsDir = path.join(brainDir, "observed");
  mkdirSync(obsDir, { recursive: true });
  const filePath = path.join(obsDir, fileName);
  const payload = {
    claim_id: record.claim_id,
    env: record.env,
    git_sha: record.git_sha ?? "abcdef1234",
    observed_at_utc: record.observed_at_utc,
    ttl_seconds: record.ttl_seconds,
    ...(record.ttl_mode !== undefined ? { ttl_mode: record.ttl_mode } : {}),
    roles: ["*"],
    summary: record.summary ?? `Observed receipt for ${record.claim_id}.`,
    evidence_ref: "verifier:exit=0",
    issuer: "verifier-script",
  };
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return filePath;
}

function writeHypothesisJson(
  brainDir: string,
  fileName: string,
  record: {
    id: string;
    created_at_utc: string;
    expires_at_utc: string;
    hint?: string;
  },
): string {
  const hypDir = path.join(brainDir, "hypotheses");
  mkdirSync(hypDir, { recursive: true });
  const filePath = path.join(hypDir, fileName);
  const payload = {
    id: record.id,
    created_at_utc: record.created_at_utc,
    expires_at_utc: record.expires_at_utc,
    roles: ["builder"],
    proposed_by: "agent",
    hint: record.hint ?? `Tentative finding for ${record.id}.`,
  };
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return filePath;
}

function syncBaseMirror(brainDir: string, mirrorDir: string): void {
  mkdirSync(path.join(mirrorDir, "decided"), { recursive: true });
  writeFileSync(
    path.join(mirrorDir, "config.json"),
    readFileSync(path.join(brainDir, "config.json")),
  );
  writeFileSync(path.join(mirrorDir, "scars.md"), readFileSync(path.join(brainDir, "scars.md")));
  for (const name of readdirSync(path.join(brainDir, "decided"))) {
    if (name.endsWith(".md")) {
      writeFileSync(
        path.join(mirrorDir, "decided", name),
        readFileSync(path.join(brainDir, "decided", name)),
      );
    }
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("PRG-5 (v1.5.0) PM-704 Unit Suite: veribrain prune", () => {
  it("proves --dry-run full-tree SHA-256 invariance across repo and mirrors with <= 80 col plain-ASCII output", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const repo = makeTempDir();
    const mirror = makeTempDir("vb-prg5-mirror-");
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor", now });
    const brainDir = path.join(repo, ".brain");

    mkdirSync(path.join(repo, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(repo, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");
    writeFileSync(path.join(brainDir, "observed", ".gitkeep"), "", "utf8");
    writeFileSync(path.join(brainDir, "hypotheses", ".gitkeep"), "", "utf8");
    writeFileSync(path.join(brainDir, METRICS_FILENAME), '{"ts":"2026-06-15T11:00:00Z"}\n', "utf8");

    writeObservedJson(brainDir, "OBS-OLD-LOCAL.json", {
      claim_id: "OBS-OLD-LOCAL",
      env: "local",
      observed_at_utc: "2026-06-14T00:00:00Z",
      ttl_seconds: 3600,
    });
    writeObservedJson(brainDir, "OBS-FRESH.json", {
      claim_id: "OBS-FRESH",
      env: "local",
      observed_at_utc: "2026-06-15T11:30:00Z",
      ttl_seconds: 7200,
    });
    writeHypothesisJson(brainDir, "HYP-OLD.json", {
      id: "HYP-OLD",
      created_at_utc: "2026-06-01T00:00:00Z",
      expires_at_utc: "2026-06-05T00:00:00Z",
    });
    writeFileSync(
      path.join(brainDir, "scars.md"),
      [
        "# VeriBrain Scars (Max 4,096 B, TTL <= 30d)",
        "",
        "## SCAR-001",
        "- created_at_utc: 2026-05-01T00:00:00Z",
        "- expires_at_utc: 2026-05-20T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Expired scar entry.",
        "",
        "## SCAR-002",
        "- created_at_utc: 2026-06-10T00:00:00Z",
        "- expires_at_utc: 2026-07-05T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Active scar entry.",
        "",
      ].join("\n"),
      "utf8",
    );
    syncBaseMirror(brainDir, mirror);

    const repoHashBefore = hashDirectoryTree(repo);
    const mirrorHashBefore = hashDirectoryTree(mirror);

    const dryRes = pruneBrain({
      repoRoot: repo,
      mirrorDirs: [mirror],
      dryRun: true,
      now,
      envVars: cleanEnv(),
    });

    expect(hashDirectoryTree(repo)).toBe(repoHashBefore);
    expect(hashDirectoryTree(mirror)).toBe(mirrorHashBefore);
    expect(dryRes.ok).toBe(true);
    expect(dryRes.dry_run).toBe(true);
    expect(dryRes.tier).toBe("all");
    expect(dryRes.env_filter).toBeNull();
    expect(dryRes.pruned_count).toBe(3);
    expect(dryRes.pruned_by_tier).toEqual({ observed: 1, hypothesis: 1, scar: 1 });
    expect(dryRes.remaining_counts).toEqual({ observed: 1, hypothesis: 0, scar: 1 });
    expect(dryRes.bytes_freed).toBe(dryRes.items.reduce((sum, i) => sum + i.bytes_freed, 0));
    expect(dryRes.bytes_freed).toBeGreaterThan(0);
    expect(dryRes.mirrored_to).toEqual([path.join(mirror, "scars.md")]);

    const rendered = formatPruneText(dryRes);
    expect(rendered).toContain("mode=dry-run");
    expect(rendered).toContain("[OBS] OBS-OLD-LOCAL");
    expect(rendered).toContain("[HYP] HYP-OLD");
    expect(rendered).toContain("[SCAR] SCAR-001");
    expect(rendered).toContain("Dry run: no files were modified.");
    for (const line of rendered.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }
  });

  it("prunes selectively by --tier and --env, preserves active/Tier 1/config/metrics/dotfiles, syncs mirrors, and handles partial tiers with expired scars", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const repo = makeTempDir();
    const mirror = makeTempDir("vb-prg5-mirror-");
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor", now });
    const brainDir = path.join(repo, ".brain");

    mkdirSync(path.join(repo, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(repo, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");
    writeFileSync(path.join(brainDir, "observed", ".gitkeep"), "", "utf8");
    writeFileSync(path.join(brainDir, "hypotheses", ".gitkeep"), "", "utf8");
    writeFileSync(path.join(brainDir, METRICS_FILENAME), '{"ts":"2026-06-15T11:00:00Z"}\n', "utf8");

    const dec001Before = readFileSync(
      path.join(brainDir, "decided", "DEC-001-veribrain-baseline.md"),
      "utf8",
    );
    const cfgBefore = readFileSync(path.join(brainDir, "config.json"), "utf8");
    const metricsBefore = readFileSync(path.join(brainDir, METRICS_FILENAME), "utf8");

    // 2 expired observed (local sha-pinned + staging env-ttl) + 1 active observed
    const obsLocalExp = writeObservedJson(brainDir, "OBS-EXP-LOCAL.json", {
      claim_id: "OBS-EXP-LOCAL",
      env: "local",
      observed_at_utc: "2026-06-14T10:00:00Z",
      ttl_seconds: 3600,
      ttl_mode: "sha-pinned",
    });
    const obsStagingExp = writeObservedJson(brainDir, "OBS-EXP-STAGING.json", {
      claim_id: "OBS-EXP-STAGING",
      env: "staging",
      observed_at_utc: "2026-06-10T10:00:00Z",
      ttl_seconds: 86400,
      ttl_mode: "env-ttl",
    });
    const obsActive = writeObservedJson(brainDir, "OBS-ACTIVE.json", {
      claim_id: "OBS-ACTIVE",
      env: "local",
      observed_at_utc: "2026-06-15T11:00:00Z",
      ttl_seconds: 86400,
      ttl_mode: "env-ttl",
    });

    // 1 expired hypothesis + 1 active hypothesis
    const hypExp = writeHypothesisJson(brainDir, "HYP-EXP.json", {
      id: "HYP-EXP",
      created_at_utc: "2026-06-01T00:00:00Z",
      expires_at_utc: "2026-06-04T00:00:00Z",
    });
    const hypActive = writeHypothesisJson(brainDir, "HYP-ACTIVE.json", {
      id: "HYP-ACTIVE",
      created_at_utc: "2026-06-14T00:00:00Z",
      expires_at_utc: "2026-06-18T00:00:00Z",
    });

    // 2 expired scars (heading style + scar_id: field style) + 1 active scar
    writeFileSync(
      path.join(brainDir, "scars.md"),
      [
        "# Custom Scars Header",
        "",
        "## SCAR-001",
        "- created_at_utc: 2026-05-01T00:00:00Z",
        "- expires_at_utc: 2026-05-15T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Expired heading scar.",
        "",
        "- scar_id: SCAR-002",
        "- created_at_utc: 2026-05-02T00:00:00Z",
        "- expires_at_utc: 2026-05-16T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [builder]",
        "- hint: Expired field-style scar.",
        "",
        "## SCAR-003",
        "- created_at_utc: 2026-06-10T00:00:00Z",
        "- expires_at_utc: 2026-07-05T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Keep this active scar verbatim.",
        "",
      ].join("\n"),
      "utf8",
    );
    syncBaseMirror(brainDir, mirror);

    // 1. Partial --tier observed --env local succeeds even while expired scars exist
    const resObsLocal = pruneBrain({
      repoRoot: repo,
      tier: "observed",
      env: "local",
      mirrorDirs: [mirror],
      now,
      envVars: cleanEnv(),
    });
    expect(resObsLocal.pruned_count).toBe(1);
    expect(resObsLocal.env_filter).toBe("local");
    expect(resObsLocal.items[0]?.id).toBe("OBS-EXP-LOCAL");
    expect(resObsLocal.mirrored_to).toEqual([]);
    expect(existsSync(obsLocalExp)).toBe(false);
    expect(existsSync(obsStagingExp)).toBe(true); // Other env preserved!
    expect(existsSync(obsActive)).toBe(true);

    // 2. Partial --tier hypothesis succeeds even while expired scars exist
    const resHyp = pruneBrain({
      repoRoot: repo,
      tier: "hypothesis",
      now,
      envVars: cleanEnv(),
    });
    expect(resHyp.pruned_count).toBe(1);
    expect(resHyp.items[0]?.id).toBe("HYP-EXP");
    expect(existsSync(hypExp)).toBe(false);
    expect(existsSync(hypActive)).toBe(true);

    // 3. --tier scar removes BOTH expired styles, preserves preamble + SCAR-003 verbatim, syncs mirror
    const resScar = pruneBrain({
      repoRoot: repo,
      tier: "scar",
      mirrorDirs: [mirror],
      now,
      envVars: cleanEnv(),
    });
    expect(resScar.pruned_count).toBe(2);
    expect(resScar.items.map((i) => i.id)).toEqual(["SCAR-001", "SCAR-002"]);
    expect(resScar.remaining_counts.scar).toBe(1);
    expect(resScar.mirrored_to).toEqual([path.join(mirror, "scars.md")]);
    const scarsAfter = readFileSync(path.join(brainDir, "scars.md"), "utf8");
    expect(scarsAfter).toContain("# Custom Scars Header");
    expect(scarsAfter).toContain("## SCAR-003");
    expect(scarsAfter).toContain("- hint: Keep this active scar verbatim.");
    expect(scarsAfter).not.toContain("SCAR-001");
    expect(scarsAfter).not.toContain("SCAR-002");
    expect(scarsAfter.includes("\r")).toBe(false);
    expect(readFileSync(path.join(mirror, "scars.md"), "utf8")).toBe(scarsAfter);

    // 4. Re-running --tier scar when 0 expired does NOT rewrite or mirror scars.md
    const resScarNoop = pruneBrain({
      repoRoot: repo,
      tier: "scar",
      mirrorDirs: [mirror],
      now,
      envVars: cleanEnv(),
    });
    expect(resScarNoop.pruned_count).toBe(0);
    expect(resScarNoop.bytes_freed).toBe(0);
    expect(resScarNoop.mirrored_to).toEqual([]);

    // 5. Final --tier all cleans remaining expired staging OBS; eval --strict --check-mirror passes!
    const resAll = pruneBrain({
      repoRoot: repo,
      tier: "all",
      mirrorDirs: [mirror],
      now,
      envVars: cleanEnv(),
    });
    expect(resAll.pruned_count).toBe(1);
    expect(resAll.items[0]?.id).toBe("OBS-EXP-STAGING");
    expect(existsSync(obsStagingExp)).toBe(false);

    const evalStrict = evaluateBrain({
      brainDir,
      repoRoot: repo,
      strict: true,
      checkMirror: true,
      mirrorDirs: [mirror],
      now,
      bypassReadCache: true,
    });
    expect(evalStrict.ok, JSON.stringify(evalStrict.issues)).toBe(true);

    // Tier 1, config, metrics, dotfiles all untouched
    expect(
      readFileSync(path.join(brainDir, "decided", "DEC-001-veribrain-baseline.md"), "utf8"),
    ).toBe(dec001Before);
    expect(readFileSync(path.join(brainDir, "config.json"), "utf8")).toBe(cfgBefore);
    expect(readFileSync(path.join(brainDir, METRICS_FILENAME), "utf8")).toBe(metricsBefore);
    expect(existsSync(path.join(brainDir, "observed", ".gitkeep"))).toBe(true);
    expect(existsSync(path.join(brainDir, "hypotheses", ".gitkeep"))).toBe(true);

    // 6. Pruning ALL scars preserves existing preamble (and emits default header if no preamble)
    const futureNow = new Date("2026-07-06T00:00:00Z");
    const resAllScarsGone = pruneBrain({
      repoRoot: repo,
      tier: "scar",
      now: futureNow,
      envVars: cleanEnv(),
    });
    expect(resAllScarsGone.pruned_count).toBe(1);
    expect(readFileSync(path.join(brainDir, "scars.md"), "utf8")).toBe("# Custom Scars Header\n");

    writeFileSync(
      path.join(brainDir, "scars.md"),
      [
        "## SCAR-009",
        "- created_at_utc: 2026-05-01T00:00:00Z",
        "- expires_at_utc: 2026-05-10T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: No header block.",
        "",
      ].join("\n"),
      "utf8",
    );
    const resNoHeader = pruneBrain({
      repoRoot: repo,
      tier: "scar",
      now: futureNow,
      envVars: cleanEnv(),
    });
    expect(resNoHeader.pruned_count).toBe(1);
    expect(readFileSync(path.join(brainDir, "scars.md"), "utf8")).toBe(
      "# VeriBrain Scars (Max 4,096 B, TTL <= 30d)\n",
    );
  });

  it("enforces exact timestamp boundary: nowMs === expiresMs is kept, nowMs === expiresMs + 1 is pruned across OBS, HYP, and SCAR", () => {
    const boundaryIso = "2026-06-15T12:00:00Z";
    const boundaryMs = Date.parse(boundaryIso);
    const repo = makeTempDir();
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor", now: new Date(boundaryMs - 86_400_000) });
    const brainDir = path.join(repo, ".brain");

    mkdirSync(path.join(repo, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(repo, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");

    writeObservedJson(brainDir, "OBS-BOUNDARY.json", {
      claim_id: "OBS-BOUNDARY",
      env: "local",
      observed_at_utc: "2026-06-15T11:00:00Z",
      ttl_seconds: 3600,
    });
    writeHypothesisJson(brainDir, "HYP-BOUNDARY.json", {
      id: "HYP-BOUNDARY",
      created_at_utc: "2026-06-14T12:00:00Z",
      expires_at_utc: boundaryIso,
    });
    writeFileSync(
      path.join(brainDir, "scars.md"),
      [
        "# Scars",
        "",
        "## SCAR-BOUNDARY",
        "- created_at_utc: 2026-06-01T12:00:00Z",
        `- expires_at_utc: ${boundaryIso}`,
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Exact boundary scar.",
        "",
      ].join("\n"),
      "utf8",
    );

    // At exact boundary (nowMs === expiresMs): NOT expired (strictly > parity with eval.ts & compiler.ts)
    const atBoundary = pruneBrain({
      repoRoot: repo,
      now: new Date(boundaryMs),
      envVars: cleanEnv(),
    });
    expect(atBoundary.pruned_count).toBe(0);
    expect(atBoundary.remaining_counts).toEqual({ observed: 1, hypothesis: 1, scar: 1 });

    // At boundary + 1 ms: ALL 3 expired and pruned!
    const afterBoundary = pruneBrain({
      repoRoot: repo,
      now: new Date(boundaryMs + 1),
      envVars: cleanEnv(),
    });
    expect(afterBoundary.pruned_count).toBe(3);
    expect(afterBoundary.pruned_by_tier).toEqual({ observed: 1, hypothesis: 1, scar: 1 });
    expect(afterBoundary.remaining_counts).toEqual({ observed: 0, hypothesis: 0, scar: 0 });
  });

  it("recovers scars.md from >= 4,096 B overrun, rejects still-over-budget active scars, and rolls back all mutations on post-prune eval failure", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const repo = makeTempDir();
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor", now });
    const brainDir = path.join(repo, ".brain");

    mkdirSync(path.join(repo, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(repo, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");

    // 1. Over-budget scars.md (>= 4,096 B) due to expired scars -> prune recovers cleanly!
    const expiredBlocks = Array.from({ length: 18 }, (_, idx) =>
      [
        `## SCAR-EXP-${String(idx + 1).padStart(3, "0")}`,
        "- created_at_utc: 2026-05-01T00:00:00Z",
        "- expires_at_utc: 2026-05-15T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        `- hint: Expired regression guard ${idx + 1} padding text to push scars.md safely past four thousand bytes.`,
      ].join("\n"),
    );
    const activeBlock = [
      "## SCAR-KEEP-001",
      "- created_at_utc: 2026-06-10T00:00:00Z",
      "- expires_at_utc: 2026-07-05T00:00:00Z",
      "- regression_test: tests/unit/lock.test.ts#L1",
      "- roles: [*]",
      "- hint: Keep this active scar after recovery.",
    ].join("\n");
    const overBudgetContent = `# VeriBrain Scars\n\n${expiredBlocks.join("\n\n")}\n\n${activeBlock}\n`;
    expect(Buffer.byteLength(overBudgetContent, "utf8")).toBeGreaterThanOrEqual(MAX_SCARS_BYTES);
    writeFileSync(path.join(brainDir, "scars.md"), overBudgetContent, "utf8");

    // Pre-prune eval fails on scars_size_limit_exceeded
    const evalBefore = evaluateBrain({
      brainDir,
      repoRoot: repo,
      strict: false,
      now,
      bypassReadCache: true,
    });
    expect(evalBefore.ok).toBe(false);
    expect(evalBefore.issues.some((i) => i.rule === "scars_size_limit_exceeded")).toBe(true);

    // Prune recovers cleanly!
    const recoverRes = pruneBrain({ repoRoot: repo, tier: "scar", now, envVars: cleanEnv() });
    expect(recoverRes.pruned_count).toBe(18);
    expect(recoverRes.remaining_counts.scar).toBe(1);
    const recoveredRaw = readFileSync(path.join(brainDir, "scars.md"), "utf8");
    expect(Buffer.byteLength(recoveredRaw, "utf8")).toBeLessThan(MAX_SCARS_BYTES);
    expect(recoveredRaw).toContain("## SCAR-KEEP-001");
    expect(
      evaluateBrain({ brainDir, repoRoot: repo, strict: true, now, bypassReadCache: true }).ok,
    ).toBe(true);

    // 2. If active scars alone still exceed >= 4,096 B after pruning, fail closed without modifying scars.md
    const activeOverBlocks = Array.from({ length: 18 }, (_, idx) =>
      [
        `## SCAR-ACT-${String(idx + 1).padStart(3, "0")}`,
        "- created_at_utc: 2026-06-10T00:00:00Z",
        "- expires_at_utc: 2026-07-05T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        `- hint: Active regression guard ${idx + 1} with long description text exceeding four thousand bytes even after pruning.`,
      ].join("\n"),
    );
    const stillOverRaw = `# VeriBrain Scars\n\n${expiredBlocks[0]}\n\n${activeOverBlocks.join("\n\n")}\n`;
    writeFileSync(path.join(brainDir, "scars.md"), stillOverRaw, "utf8");
    let overBudgetErr: unknown;
    try {
      pruneBrain({ repoRoot: repo, tier: "scar", now, envVars: cleanEnv() });
    } catch (err) {
      overBudgetErr = err;
    }
    expect(overBudgetErr).toBeInstanceOf(VeriBrainError);
    expect((overBudgetErr as VeriBrainError).code).toBe("SCARS_BUDGET_EXCEEDED");
    expect((overBudgetErr as VeriBrainError).exitCode).toBe(EXIT_ERROR);
    expect(readFileSync(path.join(brainDir, "scars.md"), "utf8")).toBe(stillOverRaw);

    // 3. Rollback test: tampered DEC-001.md causes post-prune eval failure -> restores deleted OBS & rewritten scars.md byte-for-byte with ZERO mirror mutation
    const rbRepo = makeTempDir();
    const rbMirror = makeTempDir("vb-prg5-rb-mirror-");
    initBrain({ repoRoot: rbRepo, signedBy: "Ian Mayor", now });
    const rbBrain = path.join(rbRepo, ".brain");
    mkdirSync(path.join(rbRepo, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(rbRepo, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");

    const obsPath = writeObservedJson(rbBrain, "OBS-ROLLBACK.json", {
      claim_id: "OBS-ROLLBACK",
      env: "local",
      observed_at_utc: "2026-06-10T00:00:00Z",
      ttl_seconds: 3600,
    });
    const scarsBeforeRb = [
      "# Scars",
      "",
      "## SCAR-RB-001",
      "- created_at_utc: 2026-05-01T00:00:00Z",
      "- expires_at_utc: 2026-05-15T00:00:00Z",
      "- regression_test: tests/unit/lock.test.ts#L1",
      "- roles: [*]",
      "- hint: Should be rolled back.",
      "",
    ].join("\n");
    writeFileSync(path.join(rbBrain, "scars.md"), scarsBeforeRb, "utf8");
    syncBaseMirror(rbBrain, rbMirror);
    const rbMirrorHashBefore = hashDirectoryTree(rbMirror);
    const obsBytesBeforeRb = readFileSync(obsPath);

    // Tamper DEC-001 body without updating sha256_body so post-prune evaluateBrain fails Exit 4
    const decPath = path.join(rbBrain, "decided", "DEC-001-veribrain-baseline.md");
    writeFileSync(decPath, `${readFileSync(decPath, "utf8")}\nTampered line.\n`, "utf8");

    let caught: unknown;
    try {
      pruneBrain({
        repoRoot: rbRepo,
        tier: "all",
        mirrorDirs: [rbMirror],
        now,
        envVars: cleanEnv(),
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(VeriBrainError);
    expect((caught as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(existsSync(obsPath)).toBe(true);
    expect(readFileSync(obsPath).equals(obsBytesBeforeRb)).toBe(true);
    expect(readFileSync(path.join(rbBrain, "scars.md"), "utf8")).toBe(scarsBeforeRb);
    expect(hashDirectoryTree(rbMirror)).toBe(rbMirrorHashBefore);
  });

  it("enforces agent Exit 4 refusal, pre-read/pre-unlink confinement, ENOTDIR, raw flag quarantine precedence, and help UX limits", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const repo = makeTempDir();
    initBrain({ repoRoot: repo, signedBy: "Ian Mayor", now });
    const brainDir = path.join(repo, ".brain");

    // 1. Pre-flag Exit 4 agent refusal (even with --dry-run or unknown flags), while --help stays Exit 0
    for (const argv of [
      ["prune", "--repo-root", repo],
      ["prune", "--dry-run", "--repo-root", repo],
      ["prune", "--bad-flag"],
      ["prune", "--tier", "invalid"],
    ]) {
      const res = captureCli(argv, { VERIBRAIN_AGENT: "1" });
      expect(res.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(res.stdout).toBe("");
    }
    expect(captureCli(["prune", "--help"], { VERIBRAIN_AGENT: "1" }).code).toBe(EXIT_OK);
    try {
      pruneBrain({ repoRoot: repo, dryRun: true, envVars: { VERIBRAIN_AGENT: "1" } });
      expect.fail("Expected programmatic agent refusal Exit 4");
    } catch (err) {
      expect(err).toBeInstanceOf(VeriBrainError);
      expect((err as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
    }

    // 2. Flag quarantine precedence: Exit 2 beats Exit 1 with zero secret reflection
    const splitSecret = ["AIza", "SyPruneUnitSecretNeverEcho12345"].join("");
    for (const argv of [
      ["prune", "--tier", "invalid", "--env", splitSecret, "--repo-root", repo],
      ["prune", "--format", "yaml", "--tier", splitSecret, "--repo-root", repo],
      ["prune", "--format", splitSecret, "--repo-root", repo],
      ["prune", "--tier", "invalid", "--mirror-dir", splitSecret, "--repo-root", repo],
    ]) {
      const qRes = captureCli(argv);
      expect(qRes.code).toBe(EXIT_QUARANTINE_VIOLATION);
      expect(qRes.stdout).toBe("");
      expect(qRes.stderr).not.toContain("AIza");
      expect(qRes.stderr).not.toContain("PruneUnitSecret");
    }

    // 3. Unsupported flags / unexpected positionals / invalid enums -> Exit 1 static
    for (const argv of [
      ["prune", "--strict", "--repo-root", repo],
      ["prune", "--force", "--repo-root", repo],
      ["prune", "extra-pos", "--repo-root", repo],
      ["prune", "--tier", "bogus", "--repo-root", repo],
      ["prune", "--env", "production", "--repo-root", repo],
      ["prune", "--format", "xml", "--repo-root", repo],
      ["prune", "--repo-root", repo, "--", "extra"],
    ]) {
      expect(captureCli(argv).code).toBe(EXIT_ERROR);
    }

    // 4. ENOTDIR (<file>/sub) -> Exit 4 with zero raw filename echo; missing repo/brain -> Exit 1
    const plainFile = path.join(repo, "plain-file.txt");
    writeFileSync(plainFile, "not a dir\n", "utf8");
    const enotdirRepo = captureCli(["prune", "--repo-root", path.join(plainFile, "sub")]);
    expect(enotdirRepo.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(enotdirRepo.stderr).not.toContain("plain-file.txt");

    const enotdirBrain = captureCli([
      "prune",
      "--repo-root",
      repo,
      "--brain-dir",
      path.join(plainFile, ".brain"),
    ]);
    expect(enotdirBrain.code).toBe(EXIT_PROVENANCE_VIOLATION);
    expect(enotdirBrain.stderr).not.toContain("plain-file.txt");

    expect(captureCli(["prune", "--repo-root", path.join(repo, "does-not-exist")]).code).toBe(
      EXIT_ERROR,
    );
    const emptyRepo = makeTempDir();
    const noBrain = captureCli(["prune", "--repo-root", emptyRepo]);
    expect(noBrain.code).toBe(EXIT_ERROR);
    expect(noBrain.stderr).toContain("veribrain init");

    // 5. Symlinked --repo-root -> Exit 4
    const symTarget = makeTempDir("vb-prg5-sym-");
    const symRepo = path.join(repo, "repo-link");
    symlinkSync(symTarget, symRepo, process.platform === "win32" ? "junction" : "dir");
    expect(captureCli(["prune", "--repo-root", symRepo]).code).toBe(EXIT_PROVENANCE_VIOLATION);

    // 6. Symlinked scars.md pointing to secret file -> Exit 4 (NOT Exit 2!)
    const extDir = makeTempDir("vb-prg5-ext-");
    const extSecretFile = path.join(extDir, "secret.md");
    writeFileSync(extSecretFile, `Secret: ${splitSecret}\n`, "utf8");

    const symScarsRepo = makeTempDir();
    initBrain({ repoRoot: symScarsRepo, signedBy: "Ian Mayor", now });
    rmSync(path.join(symScarsRepo, ".brain", "scars.md"), { force: true });
    if (trySymlinkFileOrDir(extSecretFile, path.join(symScarsRepo, ".brain", "scars.md"), extDir)) {
      const res = captureCli(["prune", "--repo-root", symScarsRepo]);
      expect(res.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(res.stderr).not.toContain("AIza");
    }

    // 7. Symlinked observed/ dir -> Exit 4
    const symObsDirRepo = makeTempDir();
    initBrain({ repoRoot: symObsDirRepo, signedBy: "Ian Mayor", now });
    rmSync(path.join(symObsDirRepo, ".brain", "observed"), { recursive: true, force: true });
    symlinkSync(
      extDir,
      path.join(symObsDirRepo, ".brain", "observed"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(captureCli(["prune", "--repo-root", symObsDirRepo]).code).toBe(
      EXIT_PROVENANCE_VIOLATION,
    );

    // 8. Symlinked observed/*.json & hypotheses/*.json pointing to secret file -> Exit 4 (NOT Exit 2!)
    const symObsFileRepo = makeTempDir();
    initBrain({ repoRoot: symObsFileRepo, signedBy: "Ian Mayor", now });
    if (
      trySymlinkFileOrDir(
        extSecretFile,
        path.join(symObsFileRepo, ".brain", "observed", "OBS-LINK.json"),
        extDir,
      )
    ) {
      const res = captureCli(["prune", "--repo-root", symObsFileRepo]);
      expect(res.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(res.stderr).not.toContain("AIza");
    }

    const symHypFileRepo = makeTempDir();
    initBrain({ repoRoot: symHypFileRepo, signedBy: "Ian Mayor", now });
    if (
      trySymlinkFileOrDir(
        extSecretFile,
        path.join(symHypFileRepo, ".brain", "hypotheses", "HYP-LINK.json"),
        extDir,
      )
    ) {
      const res = captureCli(["prune", "--repo-root", symHypFileRepo]);
      expect(res.code).toBe(EXIT_PROVENANCE_VIOLATION);
      expect(res.stderr).not.toContain("AIza");
    }

    // 9. Secret inside expired scar block fails closed Exit 2 without rewriting scars.md
    const secretScarRepo = makeTempDir();
    initBrain({ repoRoot: secretScarRepo, signedBy: "Ian Mayor", now });
    const badScars = [
      "# Scars",
      "",
      "## SCAR-LEAK",
      "- created_at_utc: 2026-05-01T00:00:00Z",
      "- expires_at_utc: 2026-05-10T00:00:00Z",
      "- regression_test: tests/unit/lock.test.ts#L1",
      "- roles: [*]",
      `- hint: Token ${splitSecret}`,
      "",
    ].join("\n");
    writeFileSync(path.join(secretScarRepo, ".brain", "scars.md"), badScars, "utf8");
    const secretScarRes = captureCli(["prune", "--tier", "scar", "--repo-root", secretScarRepo]);
    expect(secretScarRes.code).toBe(EXIT_QUARANTINE_VIOLATION);
    expect(secretScarRes.stderr).not.toContain("AIza");
    expect(readFileSync(path.join(secretScarRepo, ".brain", "scars.md"), "utf8")).toBe(badScars);

    // 10. Help UX limits: global --help <= 20 lines, prune --help <= 12 lines, <= 80 cols ASCII
    const globalHelp = captureCli(["--help"]);
    expect(globalHelp.code).toBe(EXIT_OK);
    const globalLines = globalHelp.stdout.trimEnd().split("\n");
    expect(globalLines.length).toBeLessThanOrEqual(20);
    expect(globalHelp.stdout).toContain("promote / prune");
    for (const line of globalLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    const pruneHelp = captureCli(["prune", "--help"]);
    expect(pruneHelp.code).toBe(EXIT_OK);
    const pruneHelpLines = pruneHelp.stdout.trimEnd().split("\n");
    expect(pruneHelpLines.length).toBeLessThanOrEqual(12);
    expect(pruneHelp.stdout).toContain("(human only)");
    expect(pruneHelp.stdout).toContain("Exits:");
    for (const line of pruneHelpLines) {
      expect(line.length).toBeLessThanOrEqual(80);
      expect(/^[\x20-\x7E]*$/.test(line)).toBe(true);
    }

    // 11. CLI JSON format round-trip works cleanly on healthy repo
    const jsonCli = captureCli(["prune", "--dry-run", "--format", "json", "--repo-root", repo]);
    expect(jsonCli.code).toBe(EXIT_OK);
    const parsed = JSON.parse(jsonCli.stdout) as PruneResult;
    expect(parsed.ok).toBe(true);
    expect(parsed.dry_run).toBe(true);
    expect(parsed.pruned_count).toBe(0);
    expect(existsSync(path.join(brainDir, "decided", "DEC-001-veribrain-baseline.md"))).toBe(true);
  });

  it("remediates Security/CQE/Bench edge cases: mirror pre-flight Exit 4, post-resolveBrainPaths blocked dir, symlinked parent alias, missing config.json consistency, and HTML comment preservation/rejection", () => {
    const now = new Date("2026-06-15T12:00:00Z");

    // 1. Security P2-PRG5-1: Symlinked <mirror>/scars.md fails closed Exit 4 BEFORE any .brain/ mutation
    const repoMirrorTest = makeTempDir();
    const mirrorBad = makeTempDir("vb-prg5-badmirror-");
    const extTargetDir = makeTempDir("vb-prg5-mirrortarget-");
    const extTargetFile = path.join(extTargetDir, "target.md");
    writeFileSync(extTargetFile, "# External\n", "utf8");

    initBrain({ repoRoot: repoMirrorTest, signedBy: "Ian Mayor", now });
    const brainMirrorTest = path.join(repoMirrorTest, ".brain");
    mkdirSync(path.join(repoMirrorTest, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(repoMirrorTest, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");
    writeObservedJson(brainMirrorTest, "OBS-PREFLIGHT.json", {
      claim_id: "OBS-PREFLIGHT",
      env: "local",
      observed_at_utc: "2026-06-10T00:00:00Z",
      ttl_seconds: 3600,
    });
    writeFileSync(
      path.join(brainMirrorTest, "scars.md"),
      [
        "# Scars",
        "",
        "## SCAR-PRE-001",
        "- created_at_utc: 2026-05-01T00:00:00Z",
        "- expires_at_utc: 2026-05-15T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Expired scar awaiting mirror pre-flight.",
        "",
      ].join("\n"),
      "utf8",
    );
    syncBaseMirror(brainMirrorTest, mirrorBad);
    rmSync(path.join(mirrorBad, "scars.md"), { force: true });
    if (trySymlinkFileOrDir(extTargetFile, path.join(mirrorBad, "scars.md"), extTargetDir)) {
      const repoHashBefore = hashDirectoryTree(repoMirrorTest);
      let mirrorErr: unknown;
      try {
        pruneBrain({
          repoRoot: repoMirrorTest,
          tier: "all",
          mirrorDirs: [mirrorBad],
          now,
          envVars: cleanEnv(),
        });
      } catch (err) {
        mirrorErr = err;
      }
      expect(mirrorErr).toBeInstanceOf(VeriBrainError);
      expect((mirrorErr as VeriBrainError).exitCode).toBe(EXIT_PROVENANCE_VIOLATION);
      // Zero .brain/observed/* or .brain/scars.md mutation occurred!
      expect(hashDirectoryTree(repoMirrorTest)).toBe(repoHashBefore);
    }

    // 2. Security P2-PRG5-2: Relative --brain-dir resolving into blocked isolation/system path -> Exit 4 BEFORE lstat
    const parentIso = makeTempDir("vb-prg5-isoparent-");
    const cleanChildRepo = path.join(parentIso, "clean-repo");
    mkdirSync(cleanChildRepo, { recursive: true });
    initBrain({ repoRoot: cleanChildRepo, signedBy: "Ian Mayor", now });
    const prevIsoEnv = process.env.VERIBRAIN_ISOLATION_SEGMENTS;
    try {
      process.env.VERIBRAIN_ISOLATION_SEGMENTS = "vb-iso-forbidden-target";
      const relBlockedRes = captureCli([
        "prune",
        "--repo-root",
        cleanChildRepo,
        "--brain-dir",
        "../vb-iso-forbidden-target/.brain",
      ]);
      expect(relBlockedRes.code).toBe(EXIT_PROVENANCE_VIOLATION);
    } finally {
      if (prevIsoEnv === undefined) {
        delete process.env.VERIBRAIN_ISOLATION_SEGMENTS;
      } else {
        process.env.VERIBRAIN_ISOLATION_SEGMENTS = prevIsoEnv;
      }
    }
    const relRootRes = captureCli([
      "prune",
      "--repo-root",
      cleanChildRepo,
      "--brain-dir",
      "../../../../../../../../../../../../..",
    ]);
    expect(relRootRes.code).toBe(EXIT_PROVENANCE_VIOLATION);

    // 3. CQE P2-PRG5-1: Real non-symlink repoRoot inside a symlinked OS/parent ancestor (macOS /var -> /private/var parity) succeeds Exit 0,
    //    while explicit symlink repoRoot itself STILL fails closed Exit 4
    const realParent = makeTempDir("vb-prg5-realparent-");
    const subRepo = path.join(realParent, "nested-repo");
    mkdirSync(subRepo, { recursive: true });
    initBrain({ repoRoot: subRepo, signedBy: "Ian Mayor", now });
    writeObservedJson(path.join(subRepo, ".brain"), "OBS-ALIAS-EXP.json", {
      claim_id: "OBS-ALIAS-EXP",
      env: "local",
      observed_at_utc: "2026-06-10T00:00:00Z",
      ttl_seconds: 3600,
    });
    const aliasHolder = makeTempDir("vb-prg5-aliasholder-");
    const symlinkedParent = path.join(aliasHolder, "parent-alias");
    symlinkSync(realParent, symlinkedParent, process.platform === "win32" ? "junction" : "dir");
    const aliasedRepoPath = path.join(symlinkedParent, "nested-repo");

    // Non-symlink child inside symlinked parent succeeds in both dry-run and apply (including explicit --brain-dir)
    const aliasDry = pruneBrain({
      repoRoot: aliasedRepoPath,
      brainDir: path.join(aliasedRepoPath, ".brain"),
      dryRun: true,
      now,
      envVars: cleanEnv(),
    });
    expect(aliasDry.ok).toBe(true);
    expect(aliasDry.pruned_count).toBe(1);

    const aliasApply = pruneBrain({
      repoRoot: aliasedRepoPath,
      now,
      envVars: cleanEnv(),
    });
    expect(aliasApply.ok).toBe(true);
    expect(aliasApply.pruned_count).toBe(1);

    // Explicit symlink as --repo-root itself STILL fails Exit 4!
    expect(captureCli(["prune", "--repo-root", symlinkedParent]).code).toBe(
      EXIT_PROVENANCE_VIOLATION,
    );

    // 4. CQE P3-PRG5-1: Missing .brain/config.json fails consistently in BOTH --dry-run and apply
    const noCfgRepo = makeTempDir();
    initBrain({ repoRoot: noCfgRepo, signedBy: "Ian Mayor", now });
    rmSync(path.join(noCfgRepo, ".brain", "config.json"), { force: true });
    for (const dryRun of [true, false]) {
      let cfgErr: unknown;
      try {
        pruneBrain({ repoRoot: noCfgRepo, dryRun, now, envVars: cleanEnv() });
      } catch (err) {
        cfgErr = err;
      }
      expect(cfgErr).toBeInstanceOf(VeriBrainError);
      expect((cfgErr as VeriBrainError).exitCode).toBe(EXIT_ERROR);
      expect((cfgErr as VeriBrainError).rule).toBe("missing_config");
    }

    // 5. Bench P2-1 + Bench P3-1 + CQE P3-PRG5-2: HTML comment preservation, cross-boundary rejection & split-comment quarantine
    const htmlRepo = makeTempDir();
    initBrain({ repoRoot: htmlRepo, signedBy: "Ian Mayor", now });
    const htmlBrain = path.join(htmlRepo, ".brain");
    mkdirSync(path.join(htmlRepo, "tests", "unit"), { recursive: true });
    writeFileSync(path.join(htmlRepo, "tests", "unit", "lock.test.ts"), "// test\n", "utf8");

    // 5a. Preamble template comment + standalone comments between/after expired scars preserved verbatim
    const scarsWithStandaloneComments = [
      "# VeriBrain Scars",
      "",
      "<!-- Template:",
      "## SCAR-TEMPLATE",
      "- hint: Example only",
      "-->",
      "",
      "## SCAR-EXP-1",
      "- created_at_utc: 2026-05-01T00:00:00Z",
      "- expires_at_utc: 2026-05-15T00:00:00Z",
      "- regression_test: tests/unit/lock.test.ts#L1",
      "- roles: [*]",
      "- hint: Expired scar before standalone comment.",
      "",
      "<!-- Standalone team note between scars -->",
      "",
      "## SCAR-ACT-1",
      "- created_at_utc: 2026-06-10T00:00:00Z",
      "- expires_at_utc: 2026-07-05T00:00:00Z",
      "- regression_test: tests/unit/lock.test.ts#L1",
      "- roles: [*]",
      "- hint: Active scar kept verbatim.",
      "",
      "<!--",
      "Trailing multiline team note",
      "-->",
      "",
    ].join("\n");
    writeFileSync(path.join(htmlBrain, "scars.md"), scarsWithStandaloneComments, "utf8");

    const htmlPrune = pruneBrain({ repoRoot: htmlRepo, tier: "scar", now, envVars: cleanEnv() });
    expect(htmlPrune.pruned_count).toBe(1);
    expect(htmlPrune.remaining_counts.scar).toBe(1);
    const htmlScarsAfter = readFileSync(path.join(htmlBrain, "scars.md"), "utf8");
    expect(htmlScarsAfter).toContain("<!-- Template:");
    expect(htmlScarsAfter).toContain("<!-- Standalone team note between scars -->");
    expect(htmlScarsAfter).toContain("## SCAR-ACT-1");
    expect(htmlScarsAfter).toContain("Trailing multiline team note");
    expect(htmlScarsAfter).not.toContain("## SCAR-EXP-1");
    expect(
      evaluateBrain({
        brainDir: htmlBrain,
        repoRoot: htmlRepo,
        strict: true,
        now,
        bypassReadCache: true,
      }).ok,
    ).toBe(true);

    // 5b. Cross-boundary multiline HTML comment spanning across a scar content/heading line fails closed SCHEMA_ERROR without touching scars.md
    const crossBoundaryCases = [
      [
        "# Scars",
        "",
        "## SCAR-EXP-1",
        "- created_at_utc: 2026-05-01T00:00:00Z",
        "- expires_at_utc: 2026-05-15T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Expired <!-- opens on scar field",
        "## SCAR-HIDDEN",
        "-->",
        "",
        "## SCAR-ACT-1",
        "- created_at_utc: 2026-06-10T00:00:00Z",
        "- expires_at_utc: 2026-07-05T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Must never be lost.",
        "",
      ].join("\n"),
      [
        "# Scars",
        "",
        "<!-- comment closes on heading line",
        "--> ## SCAR-ACT-1",
        "- created_at_utc: 2026-06-10T00:00:00Z",
        "- expires_at_utc: 2026-07-05T00:00:00Z",
        "- regression_test: tests/unit/lock.test.ts#L1",
        "- roles: [*]",
        "- hint: Active scar.",
        "",
      ].join("\n"),
    ];
    for (const badHtml of crossBoundaryCases) {
      writeFileSync(path.join(htmlBrain, "scars.md"), badHtml, "utf8");
      for (const dryRun of [true, false]) {
        let boundaryErr: unknown;
        try {
          pruneBrain({ repoRoot: htmlRepo, tier: "scar", dryRun, now, envVars: cleanEnv() });
        } catch (err) {
          boundaryErr = err;
        }
        expect(boundaryErr).toBeInstanceOf(VeriBrainError);
        expect((boundaryErr as VeriBrainError).code).toBe("SCHEMA_ERROR");
        expect((boundaryErr as VeriBrainError).rule).toBe("scar_html_comment_boundary");
        expect(readFileSync(path.join(htmlBrain, "scars.md"), "utf8")).toBe(badHtml);
      }
    }

    // 5c. Bench P3-1: Secret split across HTML comment in scars.md fails closed Exit 2
    const splitCommentSecret = ["AIza", "<!--split-->", "SyPruneCommentBypassTest123"].join("");
    const splitCommentScars = [
      "# Scars",
      "",
      "## SCAR-ACT-SECRET",
      "- created_at_utc: 2026-06-10T00:00:00Z",
      "- expires_at_utc: 2026-07-05T00:00:00Z",
      "- regression_test: tests/unit/lock.test.ts#L1",
      "- roles: [*]",
      `- hint: Smuggled ${splitCommentSecret}`,
      "",
    ].join("\n");
    writeFileSync(path.join(htmlBrain, "scars.md"), splitCommentScars, "utf8");
    const commentSecretRes = captureCli(["prune", "--tier", "scar", "--repo-root", htmlRepo]);
    expect(commentSecretRes.code).toBe(EXIT_QUARANTINE_VIOLATION);
    expect(commentSecretRes.stderr).not.toContain("AIza");
    expect(readFileSync(path.join(htmlBrain, "scars.md"), "utf8")).toBe(splitCommentScars);
  });
});
