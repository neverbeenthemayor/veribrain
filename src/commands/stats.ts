import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, type Stats } from "node:fs";
import path from "node:path";
import {
  assertMetricsPathConfinement,
  atomicWriteBrainConfig,
  isMetricsEnabled,
  readMetricEvents,
  resetMetricsLedger,
} from "../metrics.js";
import { resolveEffectiveMirrorDirs, syncMirrorFiles } from "../mirror.js";
import { compareAscii, toPlainAscii, truncateAscii, wrapAsciiLines } from "../normalize.js";
import {
  assertPathOptionQuarantineClean,
  assertQuarantineClean,
  scanTextForQuarantine,
} from "../quarantine.js";
import { hasControlOrBidiChars, stripControlAndBidiChars } from "../sanitize.js";
import {
  defaultBrainConfig,
  defaultQuarantineConfig,
  isAgentEnvironment,
  isBlockedSystemOrIsolationPath,
  isUncOrDevicePath,
  loadBrainConfig,
  resolveBrainPaths,
} from "../schema.js";
import {
  type BrainConfig,
  type CompileMetricEvent,
  EXIT_ERROR,
  EXIT_PROVENANCE_VIOLATION,
  type FleetRepoStatsEntry,
  type FleetStatsOptions,
  type FleetStatsResult,
  KV_CACHE_MIN_FLOOR_TOKENS,
  MAX_FLEET_REPOS,
  type QuarantineConfig,
  type StatsOptions,
  type StatsResult,
  VeriBrainError,
} from "../types.js";
import { parseSinceWindowMs } from "./diff.js";

export { type FleetRepoStatsEntry, type FleetStatsOptions, type FleetStatsResult, MAX_FLEET_REPOS };

const MAX_BASELINE_FILES = 500;
const MAX_BASELINE_FILE_BYTES = 512 * 1024;
const MAX_WALK_DEPTH = 32;
const MAX_VISITED_DIRS = 5_000;
const MAX_TEXT_COLS = 80;
const EXCLUDED_DIRS = new Set([".git", "node_modules", "dist", ".brain"]);
const EXCLUDED_DEFAULT_DOCS_SUBDIRS = new Set(["archive"]);

const METHODOLOGY_NOTE =
  "Measured: local compile counts, latency, and Zone A0 hash reuse (structural reuse across window; no provider KV-cache TTL modeled) from .brain/.metrics.jsonl. Estimated: ~4 bytes/token baseline docs, utf8-3.5x1.15 compiled tokens, and nominal 90% KV-cache discount on >=1024-token Zone A0 repeat hits; no provider billing telemetry.";

const FLEET_METHODOLOGY_NOTE =
  "Measured: per-repo .brain/.metrics.jsonl compile counts, latency, and structural Zone A0 hash reuse (scoped strictly per repo; no cross-repo KV-cache pooling assumed and no provider KV-cache TTL modeled). Estimated: ~4 bytes/token baseline docs, utf8-3.5x1.15 compiled tokens, weighted compression across active repos with baseline docs, and per-repo nominal 90% KV-cache discount on >=1024-token Zone A0 repeat hits; no provider billing telemetry.";

function normalizePathCmp(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideOrEqualDir(candidate: string, parentDir: string): boolean {
  const c = normalizePathCmp(candidate);
  const p = normalizePathCmp(parentDir);
  return c === p || c.startsWith(`${p}${path.sep}`);
}

function toPosixRelPath(repoRoot: string, filePath: string): string {
  const rel = path.relative(repoRoot, filePath).split(path.sep).join("/");
  return rel.length > 0 ? rel : ".";
}

function parseStatsSince(rawSince: string | undefined): {
  sinceLabel: string;
  windowMs: number | null;
} {
  const raw = rawSince ?? "30d";
  const trimmed = raw.trim();
  assertQuarantineClean(trimmed, {
    claimId: "stats",
    field: "since",
    allowHashRefExemption: false,
  });
  if (trimmed.length === 0) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "stats",
      rule: "invalid_since_window",
      detail: "Invalid --since window (expected 24h, 7d, 30d, or all).",
      fix: "Pass --since 24h|7d|30d|all.",
    });
  }
  if (trimmed.toLowerCase() === "all") {
    return { sinceLabel: "all", windowMs: null };
  }
  try {
    const windowMs = parseSinceWindowMs(trimmed);
    return { sinceLabel: trimmed.toLowerCase(), windowMs };
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "stats",
      rule: "invalid_since_window",
      detail: "Invalid --since window (expected 24h, 7d, 30d, or all).",
      fix: "Pass --since 24h|7d|30d|all.",
    });
  }
}

interface BaselineMeasurement {
  pathsUsed: string[];
  files: number;
  bytes: number;
  tokensEst: number;
}

function measureBaselineDocs(
  realRepoRoot: string,
  explicitPaths: readonly string[] | undefined,
): BaselineMeasurement {
  const seenFiles = new Map<string, number>();
  let visitedDirs = 0;

  const recordFile = (absPath: string, size: number): void => {
    const key = normalizePathCmp(absPath);
    if (seenFiles.has(key)) {
      return;
    }
    if (seenFiles.size >= MAX_BASELINE_FILES) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "stats",
        rule: "baseline_file_limit_exceeded",
        detail: `Baseline doc scan exceeded maximum limit of ${MAX_BASELINE_FILES} files.`,
        fix: "Pass narrower repo-relative paths via --baseline-paths <csv>.",
      });
    }
    if (size > MAX_BASELINE_FILE_BYTES) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "stats",
        rule: "baseline_file_size_exceeded",
        detail: `Baseline file ${toPosixRelPath(realRepoRoot, absPath)} exceeds ${MAX_BASELINE_FILE_BYTES} bytes.`,
        fix: "Exclude oversized files (> 512 KB) from --baseline-paths.",
      });
    }
    seenFiles.set(key, size);
  };

  const walkDir = (dirPath: string, isDefaultDocsRoot: boolean, depth: number): void => {
    if (depth > MAX_WALK_DEPTH) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "stats",
        rule: "baseline_walk_depth_exceeded",
        detail: `Baseline doc scan exceeded maximum depth of ${MAX_WALK_DEPTH}.`,
        fix: "Pass explicit repo-relative paths via --baseline-paths <csv>.",
      });
    }
    visitedDirs += 1;
    if (visitedDirs > MAX_VISITED_DIRS) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "stats",
        rule: "baseline_walk_dir_limit_exceeded",
        detail: `Baseline doc scan exceeded maximum limit of ${MAX_VISITED_DIRS} directories.`,
        fix: "Pass explicit repo-relative paths via --baseline-paths <csv>.",
      });
    }
    let entries: string[];
    try {
      entries = readdirSync(dirPath).sort(compareAscii);
    } catch {
      return;
    }
    for (const name of entries) {
      const fullPath = path.join(dirPath, name);
      let st: Stats;
      try {
        st = lstatSync(fullPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        continue;
      }
      if (st.isDirectory()) {
        if (EXCLUDED_DIRS.has(name)) {
          continue;
        }
        if (isDefaultDocsRoot && EXCLUDED_DEFAULT_DOCS_SUBDIRS.has(name.toLowerCase())) {
          continue;
        }
        walkDir(fullPath, false, depth + 1);
      } else if (st.isFile() && name.toLowerCase().endsWith(".md")) {
        let realFile: string;
        try {
          realFile = realpathSync(fullPath);
        } catch {
          continue;
        }
        if (!isInsideOrEqualDir(realFile, realRepoRoot)) {
          continue;
        }
        recordFile(realFile, st.size);
      }
    }
  };

  let pathsUsed: string[] = [];

  if (explicitPaths !== undefined && explicitPaths.length > 0) {
    if (explicitPaths.length > MAX_BASELINE_FILES) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "stats",
        rule: "baseline_file_limit_exceeded",
        detail: `--baseline-paths exceeds maximum limit of ${MAX_BASELINE_FILES} paths.`,
        fix: `Pass at most ${MAX_BASELINE_FILES} repo-relative paths.`,
      });
    }

    const usedSet = new Set<string>();
    for (const rawEntry of explicitPaths) {
      const trimmed = rawEntry.trim();
      if (
        trimmed.length === 0 ||
        trimmed.includes("\0") ||
        trimmed.includes("\n") ||
        trimmed.includes("\r") ||
        hasControlOrBidiChars(trimmed) ||
        isUncOrDevicePath(trimmed)
      ) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Baseline path contains unsafe characters or UNC/device prefix.",
          fix: "Pass repo-relative markdown/doc paths inside the repository root.",
        });
      }

      const candidate = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(realRepoRoot, trimmed);

      // Fail closed BEFORE lstatSync so out-of-repo existence is never probed or echoed
      if (!isInsideOrEqualDir(candidate, realRepoRoot)) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Baseline path escapes repository root.",
          fix: "Pass paths strictly inside the repository root.",
        });
      }
      if (isBlockedSystemOrIsolationPath(candidate)) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Baseline path points to a forbidden system or isolated path.",
          fix: "Scan only docs inside the current repository root.",
        });
      }

      const relCandidate = toPosixRelPath(realRepoRoot, candidate);

      // P2-PRG6-2: Walk every intermediate segment from realRepoRoot toward candidate BEFORE probing candidate directly
      // so symlinked/non-directory intermediates fail closed with Exit 4 on both POSIX and Windows (no Exit 1 oracle).
      const relNative = path.relative(realRepoRoot, candidate);
      const segments =
        relNative.length === 0
          ? []
          : relNative.split(path.sep).filter((seg) => seg.length > 0 && seg !== ".");
      let segCursor = realRepoRoot;
      for (let i = 0; i < segments.length - 1; i += 1) {
        const seg = segments[i] as string;
        segCursor = path.join(segCursor, seg);
        let segStat: Stats;
        try {
          segStat = lstatSync(segCursor);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            throw new VeriBrainError({
              exitCode: EXIT_ERROR,
              code: "CLI_ERROR",
              claimId: "stats",
              rule: "baseline_path_not_found",
              detail: `Baseline path not found inside repository: ${relCandidate}.`,
              fix: "Check repo-relative paths passed to --baseline-paths.",
            });
          }
          if (code === "ENOTDIR") {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "stats",
              rule: "path_confinement_violation",
              detail: "Baseline path traverses a non-directory component.",
              fix: "Pass regular repo-confined files or directories to --baseline-paths.",
            });
          }
          throw new VeriBrainError({
            exitCode: EXIT_ERROR,
            code: "FS_ERROR",
            claimId: "stats",
            rule: "fs_inspection_failed",
            detail: "Unable to inspect baseline path inside repository.",
            fix: "Verify filesystem permissions on paths passed to --baseline-paths.",
          });
        }
        if (segStat.isSymbolicLink() || !segStat.isDirectory()) {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "stats",
            rule: "path_confinement_violation",
            detail:
              "Symbolic links and non-directory intermediates are denied in --baseline-paths.",
            fix: "Pass regular repo-confined files or directories to --baseline-paths.",
          });
        }
        let realSeg: string;
        try {
          realSeg = realpathSync(segCursor);
        } catch {
          throw new VeriBrainError({
            exitCode: EXIT_ERROR,
            code: "FS_ERROR",
            claimId: "stats",
            rule: "fs_inspection_failed",
            detail: "Unable to resolve baseline path inside repository.",
            fix: "Verify filesystem permissions on paths passed to --baseline-paths.",
          });
        }
        if (!isInsideOrEqualDir(realSeg, realRepoRoot) || isBlockedSystemOrIsolationPath(realSeg)) {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "stats",
            rule: "path_confinement_violation",
            detail: "Baseline path intermediate resolved outside repository confinement.",
            fix: "Pass paths strictly inside the repository root.",
          });
        }
      }

      let lst: Stats;
      try {
        lst = lstatSync(candidate);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          throw new VeriBrainError({
            exitCode: EXIT_ERROR,
            code: "CLI_ERROR",
            claimId: "stats",
            rule: "baseline_path_not_found",
            detail: `Baseline path not found inside repository: ${relCandidate}.`,
            fix: "Check repo-relative paths passed to --baseline-paths.",
          });
        }
        if (code === "ENOTDIR") {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "stats",
            rule: "path_confinement_violation",
            detail: "Baseline path traverses a non-directory component.",
            fix: "Pass regular repo-confined files or directories to --baseline-paths.",
          });
        }
        throw new VeriBrainError({
          exitCode: EXIT_ERROR,
          code: "FS_ERROR",
          claimId: "stats",
          rule: "fs_inspection_failed",
          detail: "Unable to inspect baseline path inside repository.",
          fix: "Verify filesystem permissions on paths passed to --baseline-paths.",
        });
      }

      if (lst.isSymbolicLink()) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Symbolic links are denied in --baseline-paths.",
          fix: "Pass regular repo-confined files or directories to --baseline-paths.",
        });
      }

      let realTarget: string;
      try {
        realTarget = realpathSync(candidate);
      } catch {
        throw new VeriBrainError({
          exitCode: EXIT_ERROR,
          code: "FS_ERROR",
          claimId: "stats",
          rule: "fs_inspection_failed",
          detail: "Unable to resolve baseline path inside repository.",
          fix: "Verify filesystem permissions on paths passed to --baseline-paths.",
        });
      }
      if (
        !isInsideOrEqualDir(realTarget, realRepoRoot) ||
        isBlockedSystemOrIsolationPath(realTarget)
      ) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Baseline path resolved outside repository root confinement.",
          fix: "Pass paths strictly inside the repository root.",
        });
      }

      usedSet.add(toPosixRelPath(realRepoRoot, realTarget));
      if (lst.isFile()) {
        recordFile(realTarget, lst.size);
      } else if (lst.isDirectory()) {
        walkDir(realTarget, false, 1);
      } else {
        throw new VeriBrainError({
          exitCode: EXIT_ERROR,
          code: "CLI_ERROR",
          claimId: "stats",
          rule: "baseline_not_file_or_dir",
          detail: `Baseline path is not a regular file or directory: ${relCandidate}.`,
          fix: "Pass regular files or directories to --baseline-paths.",
        });
      }
    }
    pathsUsed = [...usedSet].sort(compareAscii);
  } else {
    // Safe default scan: top-level repo *.md + docs/**/*.md (skipping docs/archive and excluded dirs)
    let rootEntries: string[] = [];
    try {
      rootEntries = readdirSync(realRepoRoot).sort(compareAscii);
    } catch {
      rootEntries = [];
    }
    for (const name of rootEntries) {
      if (!name.toLowerCase().endsWith(".md")) {
        continue;
      }
      const abs = path.join(realRepoRoot, name);
      let st: Stats;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (!st.isSymbolicLink() && st.isFile()) {
        let realFile: string;
        try {
          realFile = realpathSync(abs);
        } catch {
          continue;
        }
        if (isInsideOrEqualDir(realFile, realRepoRoot)) {
          recordFile(realFile, st.size);
        }
      }
    }

    const docsDir = path.join(realRepoRoot, "docs");
    let docsStat: Stats | null = null;
    try {
      docsStat = lstatSync(docsDir);
    } catch {
      docsStat = null;
    }
    if (docsStat !== null && !docsStat.isSymbolicLink() && docsStat.isDirectory()) {
      let realDocs: string | null = null;
      try {
        realDocs = realpathSync(docsDir);
      } catch {
        realDocs = null;
      }
      if (realDocs !== null && isInsideOrEqualDir(realDocs, realRepoRoot)) {
        walkDir(realDocs, true, 1);
      }
    }

    if (seenFiles.size > 0) {
      pathsUsed = ["*.md", "docs/**/*.md"];
    }
  }

  let totalBytes = 0;
  for (const size of seenFiles.values()) {
    totalBytes += size;
  }
  const tokensEst = totalBytes === 0 ? 0 : Math.ceil(totalBytes / 4);

  return {
    pathsUsed,
    files: seenFiles.size,
    bytes: totalBytes,
    tokensEst,
  };
}

function assertSafeBrainAncestorsBeforeMkdir(brainDir: string, realRepoRoot: string): void {
  const resolvedBrainDir = path.resolve(brainDir);
  const insideRepoRoot = isInsideOrEqualDir(resolvedBrainDir, realRepoRoot);
  const chain: string[] = [];
  let cursor = resolvedBrainDir;
  while (true) {
    chain.push(cursor);
    if (insideRepoRoot && normalizePathCmp(cursor) === normalizePathCmp(realRepoRoot)) {
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }

  let nearestExistingIdx = -1;
  let nearestStat: Stats | null = null;
  for (let i = 0; i < chain.length; i += 1) {
    const candidate = chain[i];
    if (!candidate) continue;
    try {
      nearestStat = lstatSync(candidate);
      nearestExistingIdx = i;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "stats",
        rule: "path_confinement_violation",
        detail: "Cannot verify ancestor confinement for .brain directory.",
        fix: "Use a local repo-confined .brain directory without symlinks.",
      });
    }
  }

  if (nearestExistingIdx === -1 || nearestStat === null) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "No valid local ancestor directory exists for .brain.",
      fix: "Use a local repo-confined .brain directory.",
    });
  }

  const nearestExisting = chain[nearestExistingIdx] as string;
  if (nearestStat.isSymbolicLink() || !nearestStat.isDirectory()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: ".brain ancestor cannot be a symbolic link or non-directory.",
      fix: "Use a real local directory without symlinks for --brain-dir.",
    });
  }

  // Verify every existing ancestor up to root is not a symlink and not UNC/blocked
  for (let i = nearestExistingIdx; i < chain.length; i += 1) {
    const anc = chain[i];
    if (!anc) continue;
    const isFsRoot = path.dirname(anc) === anc;
    if (!isFsRoot && isBlockedSystemOrIsolationPath(anc)) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "stats",
        rule: "path_confinement_violation",
        detail: "Cannot initialize .brain inside a forbidden system or isolated directory.",
        fix: "Run inside an authorized local repository directory.",
      });
    }
    let st: Stats;
    try {
      st = lstatSync(anc);
    } catch {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "stats",
        rule: "path_confinement_violation",
        detail: "Cannot inspect ancestor directory for .brain confinement.",
        fix: "Use an authorized local directory without symlinks.",
      });
    }
    if (st.isSymbolicLink()) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "stats",
        rule: "path_confinement_violation",
        detail: "Symlinked ancestor directories are denied for .brain creation.",
        fix: "Point --brain-dir to a real directory without symlink ancestors.",
      });
    }
  }

  const realNearest = realpathSync(nearestExisting);
  if (isUncOrDevicePath(realNearest) || isBlockedSystemOrIsolationPath(realNearest)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Resolved .brain ancestor points to a forbidden system or isolated directory.",
      fix: "Run inside an authorized local repository directory.",
    });
  }
}

function toggleMetricsConfig(brainDir: string, repoRoot: string, enabled: boolean): BrainConfig {
  let brainStat: Stats | null = null;
  try {
    brainStat = lstatSync(brainDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
  if (brainStat !== null) {
    if (brainStat.isSymbolicLink() || !brainStat.isDirectory()) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "stats",
        rule: "path_confinement_violation",
        detail: ".brain directory cannot be a symbolic link or non-directory.",
        fix: "Replace symlinked .brain with a real directory.",
      });
    }
  } else {
    assertSafeBrainAncestorsBeforeMkdir(brainDir, repoRoot);
    mkdirSync(brainDir, { recursive: true });
  }

  const confinedConfig = assertMetricsPathConfinement(brainDir, repoRoot, "config.json", "stats");
  let rawObj: Record<string, unknown>;
  let quarantineConfig: QuarantineConfig = defaultQuarantineConfig();

  if (confinedConfig.exists) {
    const validated = loadBrainConfig(brainDir, true);
    quarantineConfig = validated.quarantine;
    const rawText = readFileSync(confinedConfig.filePath, "utf8");
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    rawObj = { ...parsed };
    const existingMetrics =
      parsed.metrics !== null &&
      typeof parsed.metrics === "object" &&
      !Array.isArray(parsed.metrics)
        ? { ...(parsed.metrics as Record<string, unknown>) }
        : {};
    rawObj.metrics = { ...existingMetrics, enabled };
  } else {
    rawObj = {
      ...defaultBrainConfig(),
      metrics: { enabled },
    };
  }

  const serialized = `${JSON.stringify(rawObj, null, 2)}\n`;
  assertQuarantineClean(serialized, {
    claimId: "config.json",
    config: quarantineConfig,
  });
  atomicWriteBrainConfig(brainDir, serialized, repoRoot);
  const updatedConfig = loadBrainConfig(brainDir, true);
  if (updatedConfig.mirror_dirs && updatedConfig.mirror_dirs.length > 0) {
    const mirrorDirs = resolveEffectiveMirrorDirs(updatedConfig, undefined, brainDir, repoRoot);
    if (mirrorDirs.length > 0) {
      syncMirrorFiles(brainDir, mirrorDirs, ["config.json"], false);
    }
  }
  return updatedConfig;
}

export function formatStatsText(result: StatsResult): string {
  const lines: string[] = [];
  const statusTag = result.enabled ? "ENABLED" : "DISABLED (opt-in)";
  const actionSuffix = result.action ? ` [${result.action}]` : "";
  lines.push(
    truncateAscii(
      `VeriBrain Local Stats (${result.since}): ${statusTag}${actionSuffix}`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Compiles: ${result.compiles_total} total (cli=${result.cli_compiles}, mcp=${result.mcp_compiles}) | avg=${result.avg_compile_ms}ms`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Avg Tokens: total=${result.avg_total_tokens} (A0=${result.avg_zone_a0_tokens}, A=${result.avg_zone_a_tokens}, B=${result.avg_zone_b_tokens})`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Zone A0 Cache (>=1024t): eligible=${result.zone_a0_eligible_compiles}, hits=${result.zone_a0_repeat_hits}, xrole=${result.zone_a0_cross_role_hits}`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Zone A0 Reuse (est): ${result.zone_a0_cacheable_tokens_reused} tok reused | 90% discount=${result.estimated_cache_discount_tokens_at_90pct} tok`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Baseline Docs: ${result.baseline_docs_files} files (${result.baseline_docs_bytes} B, ~${result.baseline_docs_tokens_est} tok)`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Tokens Avoided vs Baseline (est): ${result.tokens_avoided_vs_baseline_docs} tok (${result.compression_ratio_pct}% reduction)`,
      MAX_TEXT_COLS,
    ),
  );
  if (result.skipped_corrupt_lines > 0) {
    lines.push(
      truncateAscii(
        `Notice: skipped ${result.skipped_corrupt_lines} corrupt JSONL line(s) in .brain/.metrics.jsonl.`,
        MAX_TEXT_COLS,
      ),
    );
  }
  if (!result.enabled && result.compiles_total === 0) {
    lines.push(
      truncateAscii(
        "Tip: run `veribrain stats --enable` (human) or set VERIBRAIN_METRICS=1.",
        MAX_TEXT_COLS,
      ),
    );
  } else if (result.enabled && result.compiles_total === 0) {
    lines.push(
      truncateAscii("Tip: run `veribrain compile` to record local telemetry.", MAX_TEXT_COLS),
    );
  }
  for (const noteLine of wrapAsciiLines(`Note: ${result.methodology_note}`, MAX_TEXT_COLS, "  ")) {
    lines.push(noteLine);
  }
  return `${lines.join("\n")}\n`;
}

export function formatStatsMarkdown(result: StatsResult): string {
  const lines: string[] = [
    `# VeriBrain Local ROI & Telemetry Stats (${result.since})`,
    "",
    `- Telemetry Status: ${result.enabled ? "ENABLED" : "DISABLED (opt-in)"}${result.action ? ` (${result.action})` : ""}`,
    `- Window: ${result.since}`,
    `- Corrupt JSONL Lines Skipped: ${result.skipped_corrupt_lines}`,
    "",
    "## Measured Local Compile Telemetry",
    "| Metric | Value |",
    "| :--- | ---: |",
    `| Compiles Total | ${result.compiles_total} |`,
    `| CLI Compiles | ${result.cli_compiles} |`,
    `| MCP Compiles | ${result.mcp_compiles} |`,
    `| Avg Compile Latency (ms) | ${result.avg_compile_ms} |`,
    `| Avg Zone A0 Tokens (est.) | ${result.avg_zone_a0_tokens} |`,
    `| Avg Zone A Tokens (est.) | ${result.avg_zone_a_tokens} |`,
    `| Avg Zone B Tokens (est.) | ${result.avg_zone_b_tokens} |`,
    `| Avg Total Tokens (est.) | ${result.avg_total_tokens} |`,
    "",
    "## Zone A0 Prefix Reuse & Estimated Cache Savings",
    "| Metric | Value |",
    "| :--- | ---: |",
    `| Zone A0 Eligible Compiles (split & >= 1,024 tok) | ${result.zone_a0_eligible_compiles} |`,
    `| Zone A0 Repeat Hits | ${result.zone_a0_repeat_hits} |`,
    `| Zone A0 Cross-Role Hits | ${result.zone_a0_cross_role_hits} |`,
    `| Zone A0 Cacheable Tokens Reused (est.) | ${result.zone_a0_cacheable_tokens_reused} |`,
    `| Estimated Cache Discount Tokens (nominal 90%) | ${result.estimated_cache_discount_tokens_at_90pct} |`,
    "",
    "## Baseline Docs Comparison (Estimated)",
    `- Baseline Paths: ${result.baseline_paths_used.length > 0 ? result.baseline_paths_used.join(", ") : "none"}`,
    `- Baseline Docs: ${result.baseline_docs_files} files (${result.baseline_docs_bytes} bytes, ~${result.baseline_docs_tokens_est} est. tokens)`,
    `- Tokens Avoided vs Baseline Docs: ${result.tokens_avoided_vs_baseline_docs} (${result.compression_ratio_pct}% compression)`,
    "",
    "## Methodology",
    result.methodology_note,
    "",
  ];
  return lines.join("\n");
}

interface SingleRepoStatsCore {
  stats: StatsResult;
  raw: {
    sumA0: number;
    sumA: number;
    sumB: number;
    sumTotal: number;
    sumMs: number;
    uniqueZoneA0PrefixCount: number;
    activeBaselineOpportunityTokens: number;
    activeCompiledTokens: number;
    hasMetricsFile: boolean;
  };
}

function computeSingleRepoStatsCore(params: {
  realRepoRoot: string;
  config: BrainConfig | undefined;
  events: readonly CompileMetricEvent[];
  skippedCorruptLines: number;
  hasMetricsFile: boolean;
  sinceLabel: string;
  explicitBaselinePaths: readonly string[] | undefined;
  action?: "enabled" | "disabled" | "reset";
  envVars: NodeJS.ProcessEnv;
}): SingleRepoStatsCore {
  const {
    realRepoRoot,
    config,
    events,
    skippedCorruptLines,
    hasMetricsFile,
    sinceLabel,
    explicitBaselinePaths,
    action,
    envVars,
  } = params;

  const enabled = isMetricsEnabled(config, { envVars });

  let cliCompiles = 0;
  let mcpCompiles = 0;
  let sumA0 = 0;
  let sumA = 0;
  let sumB = 0;
  let sumTotal = 0;
  let sumMs = 0;

  let zoneA0Eligible = 0;
  let zoneA0RepeatHits = 0;
  let zoneA0CrossRoleHits = 0;
  let zoneA0CacheableTokensReused = 0;
  const lastRoleByA0Hash = new Map<string, string>();

  for (const ev of events) {
    if (ev.source === "mcp") {
      mcpCompiles += 1;
    } else {
      cliCompiles += 1;
    }
    sumA0 += ev.zone_a0_tokens;
    sumA += ev.zone_a_tokens;
    sumB += ev.zone_b_tokens;
    sumTotal += ev.total_tokens;
    sumMs += ev.compile_ms;

    if (ev.layout === "split" && ev.zone_a0_tokens >= KV_CACHE_MIN_FLOOR_TOKENS) {
      zoneA0Eligible += 1;
      const lastRole = lastRoleByA0Hash.get(ev.zone_a0_sha256);
      if (lastRole === undefined) {
        lastRoleByA0Hash.set(ev.zone_a0_sha256, ev.role);
      } else {
        zoneA0RepeatHits += 1;
        zoneA0CacheableTokensReused += ev.zone_a0_tokens;
        if (ev.role !== lastRole) {
          zoneA0CrossRoleHits += 1;
        }
        lastRoleByA0Hash.set(ev.zone_a0_sha256, ev.role);
      }
    }
  }

  const compilesTotal = events.length;
  const avgZoneA0Tokens = compilesTotal === 0 ? 0 : Math.round(sumA0 / compilesTotal);
  const avgZoneATokens = compilesTotal === 0 ? 0 : Math.round(sumA / compilesTotal);
  const avgZoneBTokens = compilesTotal === 0 ? 0 : Math.round(sumB / compilesTotal);
  const avgTotalTokens = compilesTotal === 0 ? 0 : Math.round(sumTotal / compilesTotal);
  const avgCompileMs = compilesTotal === 0 ? 0 : Number((sumMs / compilesTotal).toFixed(2));
  const estimatedCacheDiscount = Math.round(zoneA0CacheableTokensReused * 0.9);

  const effectiveBaselinePaths = explicitBaselinePaths ?? config?.metrics?.baseline_paths;
  const baseline = measureBaselineDocs(realRepoRoot, effectiveBaselinePaths);

  let tokensAvoidedVsBaseline = 0;
  let compressionRatioPct = 0;
  let activeBaselineOpportunityTokens = 0;
  let activeCompiledTokens = 0;
  if (compilesTotal > 0 && baseline.tokensEst > 0) {
    activeBaselineOpportunityTokens = compilesTotal * baseline.tokensEst;
    activeCompiledTokens = sumTotal;
    for (const ev of events) {
      tokensAvoidedVsBaseline += Math.max(0, baseline.tokensEst - ev.total_tokens);
    }
    const meanTotal = sumTotal / compilesTotal;
    const rawPct = ((baseline.tokensEst - meanTotal) / baseline.tokensEst) * 100;
    compressionRatioPct = Number(Math.max(0, Math.min(100, rawPct)).toFixed(1));
  }

  const stats: StatsResult = {
    enabled,
    since: sinceLabel,
    ...(action !== undefined ? { action } : {}),
    compiles_total: compilesTotal,
    cli_compiles: cliCompiles,
    mcp_compiles: mcpCompiles,
    zone_a0_eligible_compiles: zoneA0Eligible,
    zone_a0_repeat_hits: zoneA0RepeatHits,
    zone_a0_cross_role_hits: zoneA0CrossRoleHits,
    zone_a0_cacheable_tokens_reused: zoneA0CacheableTokensReused,
    estimated_cache_discount_tokens_at_90pct: estimatedCacheDiscount,
    avg_zone_a0_tokens: avgZoneA0Tokens,
    avg_zone_a_tokens: avgZoneATokens,
    avg_zone_b_tokens: avgZoneBTokens,
    avg_total_tokens: avgTotalTokens,
    avg_compile_ms: avgCompileMs,
    baseline_paths_used: baseline.pathsUsed,
    baseline_docs_files: baseline.files,
    baseline_docs_bytes: baseline.bytes,
    baseline_docs_tokens_est: baseline.tokensEst,
    tokens_avoided_vs_baseline_docs: tokensAvoidedVsBaseline,
    compression_ratio_pct: compressionRatioPct,
    skipped_corrupt_lines: skippedCorruptLines,
    methodology_note: METHODOLOGY_NOTE,
  };

  return {
    stats,
    raw: {
      sumA0,
      sumA,
      sumB,
      sumTotal,
      sumMs,
      uniqueZoneA0PrefixCount: lastRoleByA0Hash.size,
      activeBaselineOpportunityTokens,
      activeCompiledTokens,
      hasMetricsFile,
    },
  };
}

function lstatOrNullSafe(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "FS_ERROR",
      claimId: "stats",
      rule: "fs_inspection_failed",
      detail: "Unable to inspect repository directory during fleet stats.",
      fix: "Verify filesystem permissions on directories passed to --repos.",
    });
  }
}

function resolveAndValidateFleetRepo(rawEntry: string): string {
  if (
    rawEntry.includes("\0") ||
    rawEntry.includes("\n") ||
    rawEntry.includes("\r") ||
    hasControlOrBidiChars(rawEntry) ||
    isUncOrDevicePath(rawEntry) ||
    isBlockedSystemOrIsolationPath(rawEntry)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Fleet stats refuses UNC, device, system, control, or isolated workspace paths.",
      fix: "Pass only authorized local repository directories to --repos.",
    });
  }

  const resolvedRepo = path.resolve(rawEntry);
  if (isUncOrDevicePath(resolvedRepo) || isBlockedSystemOrIsolationPath(resolvedRepo)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Resolved fleet repository path points to a forbidden system or isolated location.",
      fix: "Pass only authorized local repository directories to --repos.",
    });
  }

  let repoStat: Stats;
  try {
    repoStat = lstatSync(resolvedRepo);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR") {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "stats",
        rule: "path_confinement_violation",
        detail: "Fleet repository path traverses a non-directory component.",
        fix: "Pass real local repository directories to --repos.",
      });
    }
    if (code === "ENOENT") {
      // Cross-platform parity: Windows libuv reports ENOENT when an ancestor is a regular file.
      let ancestor = path.dirname(resolvedRepo);
      while (true) {
        const ancStat = lstatOrNullSafe(ancestor);
        if (ancStat !== null) {
          if (ancStat.isSymbolicLink() || !ancStat.isDirectory()) {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "stats",
              rule: "path_confinement_violation",
              detail: "Fleet repository path traverses a symlinked or non-directory component.",
              fix: "Pass real local repository directories to --repos.",
            });
          }
          // P2-PRG6-2: Verify canonical ancestor is not UNC/blocked/isolated before reporting ENOENT
          let realAnc: string;
          try {
            realAnc = realpathSync(ancestor);
          } catch {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "stats",
              rule: "path_confinement_violation",
              detail: "Unable to verify canonical ancestor for fleet repository path.",
              fix: "Pass real local repository directories to --repos.",
            });
          }
          if (isUncOrDevicePath(realAnc) || isBlockedSystemOrIsolationPath(realAnc)) {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "stats",
              rule: "path_confinement_violation",
              detail:
                "Fleet repository ancestor resolves to a forbidden system or isolated location.",
              fix: "Pass only authorized local repository directories to --repos.",
            });
          }
          break;
        }
        const parent = path.dirname(ancestor);
        if (parent === ancestor) {
          break;
        }
        ancestor = parent;
      }
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "REPO_ROOT_NOT_FOUND",
        claimId: "stats",
        rule: "repo_root_not_found",
        detail: "One or more repository directories in --repos do not exist.",
        fix: "Verify every path in --repos points to an existing local repository directory.",
      });
    }
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "FS_ERROR",
      claimId: "stats",
      rule: "repo_root_unreadable",
      detail: "Unable to inspect one or more repository directories in --repos.",
      fix: "Verify filesystem permissions on all paths passed to --repos.",
    });
  }

  if (repoStat.isSymbolicLink() || !repoStat.isDirectory()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Every fleet repository root must be a real non-symlink directory.",
      fix: "Pass real local repository directories without symlinks to --repos.",
    });
  }

  let realRepoRoot: string;
  try {
    realRepoRoot = realpathSync(resolvedRepo);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "FS_ERROR",
      claimId: "stats",
      rule: "repo_root_unreadable",
      detail: "Unable to resolve canonical path for one or more fleet repositories.",
      fix: "Pass accessible local repository directories to --repos.",
    });
  }
  if (isUncOrDevicePath(realRepoRoot) || isBlockedSystemOrIsolationPath(realRepoRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Resolved fleet repository path points to a forbidden system or isolated location.",
      fix: "Pass only authorized local repository directories to --repos.",
    });
  }

  return realRepoRoot;
}

function sanitizeRepoDisplayLabel(realRepoRoot: string): string {
  const rawBase = path.basename(realRepoRoot);
  const stripped = toPlainAscii(stripControlAndBidiChars(rawBase));
  // P3-PRG6-1: Quarantine-scan rawBase and stripped BEFORE slicing to 48 chars so long secret basenames never emit truncated prefixes
  if (
    scanTextForQuarantine(rawBase, {
      claimId: "stats",
      field: "label",
      allowHashRefExemption: false,
    }) !== null ||
    scanTextForQuarantine(stripped, {
      claimId: "stats",
      field: "label",
      allowHashRefExemption: false,
    }) !== null
  ) {
    return "repo";
  }
  const cleaned = stripped
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const candidate = cleaned.length === 0 || cleaned === "." || cleaned === ".." ? "repo" : cleaned;
  if (
    scanTextForQuarantine(candidate, {
      claimId: "stats",
      field: "label",
      allowHashRefExemption: false,
    }) !== null
  ) {
    return "repo";
  }
  return candidate;
}

export function formatFleetStatsText(result: FleetStatsResult): string {
  const lines: string[] = [];
  lines.push(
    truncateAscii(
      `VeriBrain Fleet Stats (${result.since}): ${result.repos_evaluated} repos (${result.repos_with_metrics} metrics, ${result.repos_with_compiles} active)`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Compiles: ${result.compiles_total} total | avg=${result.avg_compile_ms}ms | avg_tok=${result.avg_total_tokens} (A0=${result.avg_zone_a0_tokens}, A=${result.avg_zone_a_tokens}, B=${result.avg_zone_b_tokens})`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Zone A0 Cache (>=1024t): prefixes=${result.unique_zone_a0_prefixes}, hits=${result.zone_a0_reuse_hits} (${result.zone_a0_reuse_rate_pct}%), xrole=${result.cross_role_reuse_hits}`,
      MAX_TEXT_COLS,
    ),
  );
  lines.push(
    truncateAscii(
      `Est. Cache Saved (90%): ${result.estimated_cached_tokens_saved} tok | Baseline Docs: ~${result.baseline_docs_tokens_est_total} tok`,
      MAX_TEXT_COLS,
    ),
  );
  const compressionSummary =
    result.weighted_compression_ratio_pct === null
      ? "n/a (no active compiles with baseline docs)"
      : `${result.weighted_compression_ratio_pct}% weighted reduction across active repos`;
  lines.push(truncateAscii(`Compression (est): ${compressionSummary}`, MAX_TEXT_COLS));

  if (result.skipped_corrupt_lines > 0) {
    lines.push(
      truncateAscii(
        `Notice: skipped ${result.skipped_corrupt_lines} corrupt JSONL line(s) across fleet ledgers.`,
        MAX_TEXT_COLS,
      ),
    );
  }

  lines.push("Repos:");
  for (const repo of result.repos) {
    const status = repo.enabled ? "ON" : "OFF";
    const compText =
      repo.compiles_total > 0 && repo.baseline_docs_tokens_est > 0
        ? `${repo.compression_ratio_pct}%`
        : "n/a";
    lines.push(
      truncateAscii(
        `- ${repo.label} [${status}] c=${repo.compiles_total} avg=${repo.avg_total_tokens}t ${repo.avg_compile_ms}ms hit=${repo.zone_a0_repeat_hits}(${repo.zone_a0_reuse_rate_pct}%) cmp=${compText}`,
        MAX_TEXT_COLS,
      ),
    );
  }

  for (const noteLine of wrapAsciiLines(`Note: ${result.methodology_note}`, MAX_TEXT_COLS, "  ")) {
    lines.push(noteLine);
  }
  return `${lines.join("\n")}\n`;
}

export function formatFleetStatsMarkdown(result: FleetStatsResult): string {
  const weightedCompDisplay =
    result.weighted_compression_ratio_pct === null
      ? "n/a"
      : `${result.weighted_compression_ratio_pct}%`;
  const lines: string[] = [
    `# VeriBrain Fleet ROI & Telemetry Stats (${result.since})`,
    "",
    `- Window: ${result.since}`,
    `- Repositories Evaluated: ${result.repos_evaluated} (${result.repos_with_metrics} with metrics, ${result.repos_with_compiles} with compiles)`,
    `- Corrupt JSONL Lines Skipped: ${result.skipped_corrupt_lines}`,
    "",
    "## Fleet Summary (Exact Weighted Rollup)",
    "| Metric | Value |",
    "| :--- | ---: |",
    `| Compiles Total | ${result.compiles_total} |`,
    `| Unique Zone A0 Prefixes (per-repo scoped) | ${result.unique_zone_a0_prefixes} |`,
    `| Zone A0 Eligible Compiles (split & >= 1,024 tok) | ${result.zone_a0_eligible_compiles} |`,
    `| Zone A0 Reuse Hits | ${result.zone_a0_reuse_hits} |`,
    `| Zone A0 Reuse Rate | ${result.zone_a0_reuse_rate_pct}% |`,
    `| Cross-Role Reuse Hits | ${result.cross_role_reuse_hits} |`,
    `| Avg Compile Latency (ms) | ${result.avg_compile_ms} |`,
    `| Avg Zone A0 Tokens (est.) | ${result.avg_zone_a0_tokens} |`,
    `| Avg Zone A Tokens (est.) | ${result.avg_zone_a_tokens} |`,
    `| Avg Zone B Tokens (est.) | ${result.avg_zone_b_tokens} |`,
    `| Avg Total Tokens (est.) | ${result.avg_total_tokens} |`,
    `| Baseline Docs Total (est. tokens) | ${result.baseline_docs_tokens_est_total} |`,
    `| Weighted Compression Ratio (est.) | ${weightedCompDisplay} |`,
    `| Estimated Cached Tokens Saved (per-repo 90%) | ${result.estimated_cached_tokens_saved} |`,
    "",
    "## Per-Repository Breakdown",
    "| Repo | Metrics | Compiles | A0 Hits | A0 Reuse % | Avg Tok | Avg ms | Baseline Tok | Compression | Est. Saved |",
    "| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const repo of result.repos) {
    const compCell =
      repo.compiles_total > 0 && repo.baseline_docs_tokens_est > 0
        ? `${repo.compression_ratio_pct}%`
        : "n/a";
    lines.push(
      `| ${repo.label} | ${repo.enabled ? "ON" : "OFF"} | ${repo.compiles_total} | ${repo.zone_a0_repeat_hits} | ${repo.zone_a0_reuse_rate_pct}% | ${repo.avg_total_tokens} | ${repo.avg_compile_ms} | ${repo.baseline_docs_tokens_est} | ${compCell} | ${repo.estimated_cached_tokens_saved} |`,
    );
  }

  lines.push("", "## Methodology", result.methodology_note, "");
  return lines.join("\n");
}

export function runFleetStats(options: FleetStatsOptions): FleetStatsResult {
  const envVars = options.envVars ?? process.env;

  // 1. Human-only enforcement FIRST (Exit 4 in agent mode)
  if (isAgentEnvironment(envVars)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "agent_fleet_stats_denied",
      detail: "Agents cannot run cross-repo fleet stats via --repos.",
      fix: "Run single-repo read-only `veribrain stats` or ask a human to run --repos.",
    });
  }

  // 2. Quarantine-scan ALL raw flag/option inputs BEFORE enum, empty-CSV, or cap checks (Exit 2 wins!)
  if (typeof options.repos === "string") {
    assertPathOptionQuarantineClean(options.repos, {
      claimId: "stats",
      field: "repos",
      allowHashRefExemption: false,
    });
  } else if (Array.isArray(options.repos)) {
    for (const rawRepo of options.repos) {
      assertPathOptionQuarantineClean(String(rawRepo), {
        claimId: "stats",
        field: "repos",
        allowHashRefExemption: false,
      });
    }
  }
  if (options.since !== undefined) {
    assertQuarantineClean(String(options.since), {
      claimId: "stats",
      field: "since",
      allowHashRefExemption: false,
    });
  }
  if (options.format !== undefined) {
    assertQuarantineClean(String(options.format), {
      claimId: "stats",
      field: "format",
      allowHashRefExemption: false,
    });
  }
  if (options.baselinePaths !== undefined) {
    for (const rawBaseline of options.baselinePaths) {
      assertPathOptionQuarantineClean(String(rawBaseline), {
        claimId: "stats",
        field: "baseline_paths",
        allowHashRefExemption: false,
      });
    }
  }

  if (
    options.format !== undefined &&
    options.format !== "text" &&
    options.format !== "md" &&
    options.format !== "json"
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "stats",
      rule: "invalid_format",
      detail: "--format must be text, md, or json.",
      fix: "Pass --format text|md|json.",
    });
  }

  let explicitBaselinePaths: string[] | undefined;
  if (options.baselinePaths !== undefined) {
    const cleaned = options.baselinePaths.map((p) => p.trim()).filter((p) => p.length > 0);
    if (cleaned.length === 0) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "stats",
        rule: "empty_baseline_paths",
        detail: "--baseline-paths cannot be empty when specified.",
        fix: "Pass comma-separated repo-relative paths or omit --baseline-paths.",
      });
    }
    explicitBaselinePaths = cleaned;
  }

  const { sinceLabel, windowMs } = parseStatsSince(options.since);

  // 3. Parse CSV/array entries and enforce empty/cap limits BEFORE any filesystem stat
  const rawEntries: string[] = (
    typeof options.repos === "string"
      ? options.repos.split(",")
      : Array.isArray(options.repos)
        ? options.repos.map((r) => String(r))
        : []
  )
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (rawEntries.length === 0) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "stats",
      rule: "empty_fleet_repos",
      detail: "--repos requires at least one local repository directory.",
      fix: `Pass 1..${MAX_FLEET_REPOS} comma-separated repository paths to --repos.`,
    });
  }
  if (rawEntries.length > MAX_FLEET_REPOS) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "stats",
      rule: "fleet_repo_limit_exceeded",
      detail: `--repos supports at most ${MAX_FLEET_REPOS} repository entries per run.`,
      fix: `Split your fleet query into batches of at most ${MAX_FLEET_REPOS} repositories.`,
    });
  }

  // 4. Confinement-validate every entry and deduplicate canonical realRepoRoot in first-seen order
  const canonicalRepos: string[] = [];
  const seenCanonKeys = new Set<string>();
  for (const rawEntry of rawEntries) {
    const realRepoRoot = resolveAndValidateFleetRepo(rawEntry);
    const key = normalizePathCmp(realRepoRoot);
    if (!seenCanonKeys.has(key)) {
      seenCanonKeys.add(key);
      canonicalRepos.push(realRepoRoot);
    }
  }

  const nowMs = (options.now ?? new Date()).getTime();
  const labelCounts = new Map<string, number>();

  let reposWithMetrics = 0;
  let reposWithCompiles = 0;
  let fleetCompilesTotal = 0;
  let fleetUniqueA0Prefixes = 0;
  let fleetEligibleCompiles = 0;
  let fleetReuseHits = 0;
  let fleetCrossRoleHits = 0;
  let fleetSumA0 = 0;
  let fleetSumA = 0;
  let fleetSumB = 0;
  let fleetSumTotal = 0;
  let fleetSumMs = 0;
  let fleetBaselineTokensTotal = 0;
  let fleetOpportunityTokens = 0;
  let fleetActiveCompiledTokens = 0;
  let fleetEstimatedCachedSaved = 0;
  let fleetSkippedCorrupt = 0;

  const repoEntries: FleetRepoStatsEntry[] = [];

  // 5. Strictly read-only evaluation of every deduplicated repository
  for (const realRepoRoot of canonicalRepos) {
    const baseLabel = sanitizeRepoDisplayLabel(realRepoRoot);
    const labelKey = baseLabel.toLowerCase();
    const seenCount = (labelCounts.get(labelKey) ?? 0) + 1;
    labelCounts.set(labelKey, seenCount);
    const displayLabel = seenCount === 1 ? baseLabel : `${baseLabel}#${seenCount}`;

    const brainDir = path.join(realRepoRoot, ".brain");
    let config: BrainConfig | undefined;
    let events: CompileMetricEvent[] = [];
    let skippedCorruptLines = 0;
    let hasMetricsFile = false;

    let brainStat: Stats | null = null;
    try {
      brainStat = lstatSync(brainDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        brainStat = null;
      } else if (code === "ENOTDIR") {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Target repository .brain path traverses a non-directory component.",
          fix: "Ensure each repository uses a real local .brain directory.",
        });
      } else {
        throw new VeriBrainError({
          exitCode: EXIT_ERROR,
          code: "FS_ERROR",
          claimId: "stats",
          rule: "fs_inspection_failed",
          detail: "Unable to inspect .brain directory in target repository.",
          fix: "Verify filesystem permissions on target repositories.",
        });
      }
    }

    if (brainStat !== null) {
      if (brainStat.isSymbolicLink() || !brainStat.isDirectory()) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Target repository .brain directory cannot be a symbolic link or non-directory.",
          fix: "Replace symlinked .brain directories with real local directories.",
        });
      }
      let realBrainDir: string;
      try {
        realBrainDir = realpathSync(brainDir);
      } catch {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Unable to resolve canonical .brain directory in target repository.",
          fix: "Ensure each repository uses a real local .brain directory.",
        });
      }
      if (
        !isInsideOrEqualDir(realBrainDir, realRepoRoot) ||
        isUncOrDevicePath(realBrainDir) ||
        isBlockedSystemOrIsolationPath(realBrainDir)
      ) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "stats",
          rule: "path_confinement_violation",
          detail: "Target repository .brain resolved outside repository confinement.",
          fix: "Keep .brain strictly inside its local repository root.",
        });
      }

      // P2-PRG6-1: Wrap confinement/config/metrics reads so non-VeriBrainError OS errors & raw-path errors never leak absolute paths
      try {
        const confinedConfig = assertMetricsPathConfinement(
          realBrainDir,
          realRepoRoot,
          "config.json",
          "stats",
        );
        if (confinedConfig.exists) {
          config = loadBrainConfig(realBrainDir, true);
        }

        const confinedMetrics = assertMetricsPathConfinement(
          realBrainDir,
          realRepoRoot,
          ".metrics.jsonl",
          "stats",
        );
        hasMetricsFile = confinedMetrics.exists;

        const readRes = readMetricEvents(realBrainDir, {
          repoRoot: realRepoRoot,
          sinceWindowMs: windowMs,
          nowMs,
        });
        events = readRes.events;
        skippedCorruptLines = readRes.skippedCorruptLines;
      } catch (err) {
        if (err instanceof VeriBrainError) {
          if (
            err.code === "MISSING_BRAIN" ||
            err.detail.includes(realRepoRoot) ||
            err.detail.includes(realBrainDir) ||
            err.fix.includes(realRepoRoot) ||
            err.fix.includes(realBrainDir)
          ) {
            throw new VeriBrainError({
              exitCode: err.exitCode,
              code: err.code,
              claimId: err.claimId,
              rule: err.rule,
              detail: `Repository "${displayLabel}" failed .brain telemetry inspection (${err.rule}).`,
              fix: `Inspect .brain/ configuration and permissions for repository "${displayLabel}".`,
            });
          }
          throw err;
        }
        const osCode = (err as NodeJS.ErrnoException).code;
        if (osCode === "ENOTDIR") {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "stats",
            rule: "path_confinement_violation",
            detail: `Repository "${displayLabel}" .brain path traverses a non-directory component.`,
            fix: `Ensure repository "${displayLabel}" uses a real local .brain directory.`,
          });
        }
        throw new VeriBrainError({
          exitCode: EXIT_ERROR,
          code: "FS_ERROR",
          claimId: "stats",
          rule: "fs_inspection_failed",
          detail: `Unable to read .brain telemetry files for repository "${displayLabel}".`,
          fix: `Verify filesystem permissions inside .brain/ for repository "${displayLabel}".`,
        });
      }
    }

    const core = computeSingleRepoStatsCore({
      realRepoRoot,
      config,
      events,
      skippedCorruptLines,
      hasMetricsFile,
      sinceLabel,
      explicitBaselinePaths,
      envVars,
    });
    const repoStats = core.stats;
    const raw = core.raw;

    if (repoStats.enabled || raw.hasMetricsFile || repoStats.compiles_total > 0) {
      reposWithMetrics += 1;
    }
    if (repoStats.compiles_total > 0) {
      reposWithCompiles += 1;
    }

    fleetCompilesTotal += repoStats.compiles_total;
    fleetUniqueA0Prefixes += raw.uniqueZoneA0PrefixCount;
    fleetEligibleCompiles += repoStats.zone_a0_eligible_compiles;
    fleetReuseHits += repoStats.zone_a0_repeat_hits;
    fleetCrossRoleHits += repoStats.zone_a0_cross_role_hits;
    fleetSumA0 += raw.sumA0;
    fleetSumA += raw.sumA;
    fleetSumB += raw.sumB;
    fleetSumTotal += raw.sumTotal;
    fleetSumMs += raw.sumMs;
    fleetBaselineTokensTotal += repoStats.baseline_docs_tokens_est;
    fleetOpportunityTokens += raw.activeBaselineOpportunityTokens;
    fleetActiveCompiledTokens += raw.activeCompiledTokens;
    fleetEstimatedCachedSaved += repoStats.estimated_cache_discount_tokens_at_90pct;
    fleetSkippedCorrupt += repoStats.skipped_corrupt_lines;

    const repoReuseRatePct =
      repoStats.zone_a0_eligible_compiles === 0
        ? 0
        : Number(
            ((repoStats.zone_a0_repeat_hits / repoStats.zone_a0_eligible_compiles) * 100).toFixed(
              1,
            ),
          );

    repoEntries.push({
      label: displayLabel,
      enabled: repoStats.enabled,
      compiles_total: repoStats.compiles_total,
      zone_a0_eligible_compiles: repoStats.zone_a0_eligible_compiles,
      zone_a0_repeat_hits: repoStats.zone_a0_repeat_hits,
      zone_a0_cross_role_hits: repoStats.zone_a0_cross_role_hits,
      zone_a0_reuse_rate_pct: repoReuseRatePct,
      avg_total_tokens: repoStats.avg_total_tokens,
      avg_compile_ms: repoStats.avg_compile_ms,
      baseline_docs_tokens_est: repoStats.baseline_docs_tokens_est,
      compression_ratio_pct: repoStats.compression_ratio_pct,
      estimated_cached_tokens_saved: repoStats.estimated_cache_discount_tokens_at_90pct,
      skipped_corrupt_lines: repoStats.skipped_corrupt_lines,
    });
  }

  const fleetReuseRatePct =
    fleetEligibleCompiles === 0
      ? 0
      : Number(((fleetReuseHits / fleetEligibleCompiles) * 100).toFixed(1));

  const weightedCompressionRatioPct: number | null =
    fleetOpportunityTokens === 0
      ? null
      : Number(
          Math.max(
            0,
            Math.min(
              100,
              ((fleetOpportunityTokens - fleetActiveCompiledTokens) / fleetOpportunityTokens) * 100,
            ),
          ).toFixed(1),
        );

  const result: FleetStatsResult = {
    since: sinceLabel,
    repos_evaluated: canonicalRepos.length,
    repos_with_metrics: reposWithMetrics,
    repos_with_compiles: reposWithCompiles,
    compiles_total: fleetCompilesTotal,
    unique_zone_a0_prefixes: fleetUniqueA0Prefixes,
    zone_a0_eligible_compiles: fleetEligibleCompiles,
    zone_a0_reuse_hits: fleetReuseHits,
    zone_a0_reuse_rate_pct: fleetReuseRatePct,
    cross_role_reuse_hits: fleetCrossRoleHits,
    avg_zone_a0_tokens: fleetCompilesTotal === 0 ? 0 : Math.round(fleetSumA0 / fleetCompilesTotal),
    avg_zone_a_tokens: fleetCompilesTotal === 0 ? 0 : Math.round(fleetSumA / fleetCompilesTotal),
    avg_zone_b_tokens: fleetCompilesTotal === 0 ? 0 : Math.round(fleetSumB / fleetCompilesTotal),
    avg_total_tokens: fleetCompilesTotal === 0 ? 0 : Math.round(fleetSumTotal / fleetCompilesTotal),
    avg_compile_ms:
      fleetCompilesTotal === 0 ? 0 : Number((fleetSumMs / fleetCompilesTotal).toFixed(2)),
    baseline_docs_tokens_est_total: fleetBaselineTokensTotal,
    weighted_compression_ratio_pct: weightedCompressionRatioPct,
    estimated_cached_tokens_saved: fleetEstimatedCachedSaved,
    skipped_corrupt_lines: fleetSkippedCorrupt,
    repos: repoEntries,
    methodology_note: FLEET_METHODOLOGY_NOTE,
  };

  // 6. Fail-closed quarantine check across all 3 rendered representations (Exit 2)
  assertQuarantineClean(formatFleetStatsText(result), {
    claimId: "stats",
    allowHashRefExemption: false,
  });
  assertQuarantineClean(formatFleetStatsMarkdown(result), {
    claimId: "stats",
    allowHashRefExemption: false,
  });
  assertQuarantineClean(JSON.stringify(result), {
    claimId: "stats",
    allowHashRefExemption: false,
  });

  return result;
}

export function runStats(options: StatsOptions = {}): StatsResult {
  const envVars = options.envVars ?? process.env;
  const mutatorCount =
    (options.enable ? 1 : 0) + (options.disable ? 1 : 0) + (options.reset ? 1 : 0);

  // Fail closed in agent mode BEFORE any mutation or path access
  if (mutatorCount > 0 && isAgentEnvironment(envVars)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "agent_mutator_denied",
      detail: "Agents cannot mutate metrics settings or reset .brain/.metrics.jsonl.",
      fix: "Run read-only `veribrain stats` or ask a human to run --enable/--disable/--reset.",
    });
  }

  if (mutatorCount > 1) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "stats",
      rule: "mutually_exclusive_flags",
      detail: "Flags --enable, --disable, and --reset are mutually exclusive.",
      fix: "Pass at most one of --enable, --disable, or --reset.",
    });
  }

  if (
    options.format !== undefined &&
    options.format !== "text" &&
    options.format !== "md" &&
    options.format !== "json"
  ) {
    assertQuarantineClean(String(options.format), {
      claimId: "stats",
      field: "format",
      allowHashRefExemption: false,
    });
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "stats",
      rule: "invalid_format",
      detail: "--format must be text, md, or json.",
      fix: "Pass --format text|md|json.",
    });
  }

  let explicitBaselinePaths: string[] | undefined;
  if (options.baselinePaths !== undefined) {
    const cleaned = options.baselinePaths.map((p) => p.trim()).filter((p) => p.length > 0);
    if (cleaned.length === 0) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "stats",
        rule: "empty_baseline_paths",
        detail: "--baseline-paths cannot be empty when specified.",
        fix: "Pass comma-separated repo-relative paths or omit --baseline-paths.",
      });
    }
    explicitBaselinePaths = cleaned;
  }

  const { sinceLabel, windowMs } = parseStatsSince(options.since);

  for (const rawPath of [options.repoRoot, options.brainDir]) {
    if (
      rawPath !== undefined &&
      (rawPath.includes("\0") ||
        hasControlOrBidiChars(rawPath) ||
        isUncOrDevicePath(rawPath) ||
        isBlockedSystemOrIsolationPath(rawPath))
    ) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "stats",
        rule: "path_confinement_violation",
        detail: "stats refuses UNC, device, system, or isolated workspace paths.",
        fix: "Run veribrain stats inside an authorized local repository directory.",
      });
    }
  }

  const { brainDir: resolvedBrainDir, repoRoot } = resolveBrainPaths(
    options.brainDir,
    options.repoRoot,
    {
      allowWorktreeFallback: mutatorCount === 0,
    },
  );
  if (
    isUncOrDevicePath(repoRoot) ||
    isUncOrDevicePath(resolvedBrainDir) ||
    isBlockedSystemOrIsolationPath(repoRoot) ||
    isBlockedSystemOrIsolationPath(resolvedBrainDir)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Resolved repository or .brain path points to a forbidden system or isolated path.",
      fix: "Run veribrain stats inside an authorized local repository directory.",
    });
  }

  // P2-PRG3-1: lstatSync(repoRoot) BEFORE realpathSync(repoRoot)
  let repoStat: Stats;
  try {
    repoStat = lstatSync(repoRoot);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "REPO_ROOT_NOT_FOUND",
        claimId: "stats",
        rule: "repo_root_not_found",
        detail: "Repository root directory does not exist.",
        fix: "Pass an existing local repository directory to --repo-root.",
      });
    }
    throw err;
  }
  if (repoStat.isSymbolicLink() || !repoStat.isDirectory()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Repository root must be a real non-symlink directory.",
      fix: "Pass a real local repository directory to --repo-root.",
    });
  }

  const realRepoRoot = realpathSync(repoRoot);
  if (isUncOrDevicePath(realRepoRoot) || isBlockedSystemOrIsolationPath(realRepoRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "stats",
      rule: "path_confinement_violation",
      detail: "Resolved repository root points to a forbidden system or isolated path.",
      fix: "Run veribrain stats inside an authorized local repository directory.",
    });
  }

  // Rebase brainDir onto canonical realRepoRoot when inside repoRoot so OS temp-dir symlinks do not cause false positives
  const brainDir = isInsideOrEqualDir(resolvedBrainDir, repoRoot)
    ? path.resolve(realRepoRoot, path.relative(repoRoot, resolvedBrainDir))
    : resolvedBrainDir;

  let action: "enabled" | "disabled" | "reset" | undefined;
  let config: BrainConfig | undefined;

  if (options.enable) {
    config = toggleMetricsConfig(brainDir, realRepoRoot, true);
    action = "enabled";
  } else if (options.disable) {
    config = toggleMetricsConfig(brainDir, realRepoRoot, false);
    action = "disabled";
  } else if (options.reset) {
    resetMetricsLedger(brainDir, realRepoRoot);
    action = "reset";
  }

  if (config === undefined) {
    const confinedConfig = assertMetricsPathConfinement(
      brainDir,
      realRepoRoot,
      "config.json",
      "stats",
    );
    if (confinedConfig.exists) {
      config = loadBrainConfig(brainDir, true);
    }
  }

  const nowMs = (options.now ?? new Date()).getTime();
  const confinedMetrics = assertMetricsPathConfinement(
    brainDir,
    realRepoRoot,
    ".metrics.jsonl",
    "stats",
  );
  const { events, skippedCorruptLines } = readMetricEvents(brainDir, {
    repoRoot: realRepoRoot,
    sinceWindowMs: windowMs,
    nowMs,
  });

  const { stats: result } = computeSingleRepoStatsCore({
    realRepoRoot,
    config,
    events,
    skippedCorruptLines,
    hasMetricsFile: confinedMetrics.exists,
    sinceLabel,
    explicitBaselinePaths,
    ...(action !== undefined ? { action } : {}),
    envVars,
  });

  // Quarantine-scrub all rendered representations fail-closed (Exit 2)
  const quarantineConfig = config?.quarantine;
  assertQuarantineClean(formatStatsText(result), {
    claimId: "stats",
    ...(quarantineConfig !== undefined ? { config: quarantineConfig } : {}),
    allowHashRefExemption: false,
  });
  assertQuarantineClean(formatStatsMarkdown(result), {
    claimId: "stats",
    ...(quarantineConfig !== undefined ? { config: quarantineConfig } : {}),
    allowHashRefExemption: false,
  });
  assertQuarantineClean(JSON.stringify(result), {
    claimId: "stats",
    ...(quarantineConfig !== undefined ? { config: quarantineConfig } : {}),
    allowHashRefExemption: false,
  });

  return result;
}
