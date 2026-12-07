import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { atomicWriteUtf8, resolveEffectiveMirrorDirs, syncMirrorFiles } from "../mirror.js";
import { compareAscii, normalizeLf, toPlainAscii, truncateAscii } from "../normalize.js";
import { assertPathOptionQuarantineClean, assertQuarantineClean } from "../quarantine.js";
import { hasControlOrBidiChars, isValidRepoRelativeTestRef } from "../sanitize.js";
import {
  assertHumanProvenance,
  defaultQuarantineConfig,
  INVALID_ENV_FIX_HINT,
  invalidateFileReadCache,
  isBlockedSystemOrIsolationPath,
  isUncOrDevicePath,
  isValidEnv,
  loadBrainConfig,
  parseHypothesisFile,
  parseIsoTimestampMs,
  parseObservedFile,
  resolveBrainPaths,
  stripHtmlCommentsPreservingLines,
} from "../schema.js";
import {
  type BrainConfig,
  type EnvName,
  EXIT_ERROR,
  EXIT_PROVENANCE_VIOLATION,
  MAX_SCAR_TTL_SECONDS,
  MAX_SCARS_BYTES,
  type PruneFormat,
  type PruneItem,
  type PruneOptions,
  type PruneResult,
  type PruneTier,
  type QuarantineConfig,
  VALID_PRUNE_TIERS,
  VeriBrainError,
} from "../types.js";
import { evaluateBrain } from "./eval.js";

const DEFAULT_SCARS_HEADER = "# VeriBrain Scars (Max 4,096 B, TTL <= 30d)\n";
const MAX_TEXT_COLS = 80;
const MAX_PRUNE_SCARS_INPUT_BYTES = 1_048_576; // 1 MiB safety cap for over-budget scar recovery
const MAX_FUTURE_CREATED_SKEW_MS = 24 * 60 * 60 * 1000;
const SCAR_ID_RE = /^SCAR-[A-Za-z0-9._-]+$/;

function normalizePathCmp(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideOrEqualDir(candidate: string, parentDir: string): boolean {
  const c = normalizePathCmp(candidate);
  const p = normalizePathCmp(parentDir);
  return c === p || c.startsWith(`${p}${path.sep}`);
}

function isValidPruneTier(value: string): value is PruneTier {
  return (VALID_PRUNE_TIERS as readonly string[]).includes(value);
}

function isValidPruneFormat(value: string): value is PruneFormat {
  return value === "text" || value === "json";
}

function formatUtcTimestamp(ms: number): string {
  const iso = new Date(ms).toISOString();
  return iso.endsWith(".000Z") ? `${iso.slice(0, -5)}Z` : iso;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function lstatOrNull(targetPath: string): Stats | null {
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
      claimId: "prune",
      rule: "fs_inspection_failed",
      detail: "Unable to inspect path inside repository.",
      fix: "Verify filesystem permissions and path length, then re-run veribrain prune.",
    });
  }
}

function assertNoSymlinkAncestorsTo(targetPath: string, stopAtDir?: string): void {
  const resolvedTarget = path.resolve(targetPath);
  const stopCmp = stopAtDir !== undefined ? normalizePathCmp(stopAtDir) : null;
  const shouldStopInside = stopAtDir !== undefined && isInsideOrEqualDir(resolvedTarget, stopAtDir);
  let cursor = resolvedTarget;
  while (true) {
    const isFsRoot = path.dirname(cursor) === cursor;
    if (!isFsRoot && isBlockedSystemOrIsolationPath(cursor)) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "prune",
        rule: "path_confinement_violation",
        detail: "Path traverses a forbidden system or isolated directory.",
        fix: "Run veribrain prune inside an authorized local repository directory.",
      });
    }
    const st = lstatOrNull(cursor);
    if (st?.isSymbolicLink()) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "prune",
        rule: "path_confinement_violation",
        detail: "Symlinked directory or ancestor is denied during .brain prune.",
        fix: "Use real local directories without symlinks.",
      });
    }
    if (shouldStopInside && stopCmp !== null && normalizePathCmp(cursor) === stopCmp) {
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
}

function assertConfinedRegularFileIfExists(
  parentRealDir: string,
  fileName: string,
): { exists: boolean; filePath: string; size: number } {
  const filePath = path.join(parentRealDir, fileName);
  const st = lstatOrNull(filePath);
  if (st === null) {
    return { exists: false, filePath, size: 0 };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Brain file must be a regular non-symlink file inside .brain/.",
      fix: "Replace symlinked or non-regular files inside .brain/ with regular files.",
    });
  }
  let realFile: string;
  try {
    realFile = realpathSync(filePath);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Unable to resolve canonical path for .brain file.",
      fix: "Keep all .brain files as local regular files.",
    });
  }
  if (
    normalizePathCmp(realFile) !== normalizePathCmp(filePath) ||
    normalizePathCmp(path.dirname(realFile)) !== normalizePathCmp(parentRealDir) ||
    isUncOrDevicePath(realFile) ||
    isBlockedSystemOrIsolationPath(realFile)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Brain file resolved outside .brain/ confinement.",
      fix: "Keep all .brain files as local regular files.",
    });
  }
  return { exists: true, filePath: realFile, size: st.size };
}

function assertConfinedRegularFileBeforeUnlink(tierRealDir: string, filePath: string): void {
  const st = lstatOrNull(filePath);
  if (st === null || st.isSymbolicLink() || !st.isFile()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Refusing to unlink non-regular or symlinked file inside .brain/.",
      fix: "Verify .brain/ contents before re-running veribrain prune.",
    });
  }
  let realFile: string;
  try {
    realFile = realpathSync(filePath);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Unable to resolve canonical path prior to unlink.",
      fix: "Keep all .brain files as local regular files.",
    });
  }
  if (
    normalizePathCmp(realFile) !== normalizePathCmp(filePath) ||
    normalizePathCmp(path.dirname(realFile)) !== normalizePathCmp(tierRealDir) ||
    isUncOrDevicePath(realFile) ||
    isBlockedSystemOrIsolationPath(realFile)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Target file escaped .brain/ confinement prior to unlink.",
      fix: "Keep all .brain files strictly inside .brain/.",
    });
  }
}

interface ValidatedTierFile {
  filePath: string;
  tierRealDir: string;
  fileName: string;
  size: number;
}

interface ValidatedBrainPaths {
  realBrainDir: string;
  configExists: boolean;
  scarsExists: boolean;
  scarsPath: string;
  scarsSize: number;
  observedFiles: ValidatedTierFile[];
  hypothesisFiles: ValidatedTierFile[];
}

function assertBrainConfinementBeforeRead(
  brainDir: string,
  realRepoRoot: string,
): ValidatedBrainPaths {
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
    const st = lstatOrNull(candidate);
    if (st !== null) {
      nearestStat = st;
      nearestExistingIdx = i;
      break;
    }
  }

  if (nearestExistingIdx === -1 || nearestStat === null) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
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
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: ".brain directory or ancestor cannot be a symbolic link or non-directory.",
      fix: "Use a real local directory without symlinks for --brain-dir.",
    });
  }

  assertNoSymlinkAncestorsTo(nearestExisting, insideRepoRoot ? realRepoRoot : undefined);

  let realNearest: string;
  try {
    realNearest = realpathSync(nearestExisting);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Unable to resolve canonical path for .brain ancestor.",
      fix: "Run veribrain prune inside an authorized local repository directory.",
    });
  }
  if (isUncOrDevicePath(realNearest) || isBlockedSystemOrIsolationPath(realNearest)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Resolved .brain ancestor points to a forbidden system or isolated path.",
      fix: "Run veribrain prune inside an authorized local repository directory.",
    });
  }

  if (nearestExistingIdx !== 0) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "BRAIN_NOT_FOUND",
      claimId: "prune",
      rule: "brain_not_found",
      detail: ".brain directory does not exist.",
      fix: 'Run veribrain init --signed-by "<Your Name>" first.',
    });
  }

  if (insideRepoRoot && !isInsideOrEqualDir(realNearest, realRepoRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: ".brain directory resolved outside repository confinement.",
      fix: "Use a real local directory without symlinks for --brain-dir.",
    });
  }

  const configCheck = assertConfinedRegularFileIfExists(realNearest, "config.json");
  const scarsCheck = assertConfinedRegularFileIfExists(realNearest, "scars.md");

  const observedFiles: ValidatedTierFile[] = [];
  const hypothesisFiles: ValidatedTierFile[] = [];

  // Validate ALL .brain tier subdirectories and their claim files BEFORE any file read or eval
  const tierSpecs: ReadonlyArray<[string, string, ValidatedTierFile[] | null]> = [
    ["decided", ".md", null],
    ["observed", ".json", observedFiles],
    ["hypotheses", ".json", hypothesisFiles],
  ];

  for (const [subDirName, ext, collector] of tierSpecs) {
    const tierPath = path.join(realNearest, subDirName);
    const tierStat = lstatOrNull(tierPath);
    if (tierStat === null) {
      continue;
    }
    if (tierStat.isSymbolicLink() || !tierStat.isDirectory()) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "prune",
        rule: "path_confinement_violation",
        detail: "Brain tier subdirectory cannot be a symbolic link or non-directory.",
        fix: "Replace symlinked subdirectories inside .brain/ with real directories.",
      });
    }
    let realTierDir: string;
    try {
      realTierDir = realpathSync(tierPath);
    } catch {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "prune",
        rule: "path_confinement_violation",
        detail: "Unable to resolve canonical path for .brain tier directory.",
        fix: "Keep .brain subdirectories as local real directories.",
      });
    }
    if (
      normalizePathCmp(realTierDir) !== normalizePathCmp(tierPath) ||
      isUncOrDevicePath(realTierDir) ||
      isBlockedSystemOrIsolationPath(realTierDir)
    ) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "prune",
        rule: "path_confinement_violation",
        detail: "Brain tier directory resolved outside .brain/ confinement.",
        fix: "Keep .brain subdirectories strictly inside .brain/.",
      });
    }

    let entries: string[];
    try {
      entries = readdirSync(realTierDir).sort(compareAscii);
    } catch {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "FS_ERROR",
        claimId: "prune",
        rule: "fs_inspection_failed",
        detail: "Unable to list entries in .brain tier directory.",
        fix: "Verify filesystem permissions inside .brain/.",
      });
    }

    for (const entryName of entries) {
      // Never inspect, modify, or delete dotfiles (e.g., .gitkeep) or non-matching extensions
      if (entryName.startsWith(".") || !entryName.endsWith(ext)) {
        continue;
      }
      const checked = assertConfinedRegularFileIfExists(realTierDir, entryName);
      if (checked.exists && collector !== null) {
        collector.push({
          filePath: checked.filePath,
          tierRealDir: realTierDir,
          fileName: entryName,
          size: checked.size,
        });
      }
    }
  }

  return {
    realBrainDir: realNearest,
    configExists: configCheck.exists,
    scarsExists: scarsCheck.exists,
    scarsPath: scarsCheck.filePath,
    scarsSize: scarsCheck.size,
    observedFiles,
    hypothesisFiles,
  };
}

function atomicWriteBuffer(finalPath: string, data: Buffer): void {
  const dir = path.dirname(finalPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const tmpName = `.tmp-vb-rb-${process.pid}-${randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    writeFileSync(tmpPath, data, { flag: "wx" });
    renameSync(tmpPath, finalPath);
    invalidateFileReadCache(finalPath);
  } catch (err) {
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // Best-effort temp cleanup.
      }
    }
    throw err;
  }
}

interface RawTextSegment {
  kind: "raw";
  lines: string[];
}

interface ScarBlockSegment {
  kind: "scar";
  scarId: string;
  lineNumber: number;
  fields: Map<string, string>;
  lines: string[];
}

type ScarsSegment = RawTextSegment | ScarBlockSegment;

function trimOuterBlankLines(lines: readonly string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && (lines[start] ?? "").trim().length === 0) {
    start += 1;
  }
  while (end > start && (lines[end - 1] ?? "").trim().length === 0) {
    end -= 1;
  }
  return lines.slice(start, end);
}

const SCAR_FIELD_KEYS = new Set([
  "created_at_utc",
  "expires_at_utc",
  "regression_test",
  "hint",
  "roles",
]);

function isScarFieldLine(trimmed: string): boolean {
  if (trimmed.length === 0 || /^#{1,6}\s+/.test(trimmed)) {
    return false;
  }
  const fieldLine = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
  const colonIdx = fieldLine.indexOf(":");
  if (colonIdx <= 0) {
    return false;
  }
  const key = fieldLine.slice(0, colonIdx).trim().toLowerCase();
  return SCAR_FIELD_KEYS.has(key);
}

function nextStrippedContentIsScarField(
  strippedLines: readonly string[],
  startIdx: number,
): boolean {
  for (let j = startIdx; j < strippedLines.length; j += 1) {
    const nextTrimmed = (strippedLines[j] ?? "").trim();
    if (nextTrimmed.length === 0) {
      continue;
    }
    return isScarFieldLine(nextTrimmed);
  }
  return false;
}

function advanceHtmlCommentState(line: string, inCommentBefore: boolean): boolean {
  let inComment = inCommentBefore;
  let pos = 0;
  while (pos < line.length) {
    if (!inComment) {
      const openIdx = line.indexOf("<!--", pos);
      if (openIdx === -1) {
        break;
      }
      inComment = true;
      pos = openIdx + 4;
    } else {
      const closeIdx = line.indexOf("-->", pos);
      if (closeIdx === -1) {
        break;
      }
      inComment = false;
      pos = closeIdx + 3;
    }
  }
  return inComment;
}

function extractSchemaScarIds(strippedComments: string): string[] {
  const lines = strippedComments.split("\n");
  const scarIds: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const headingMatch = /^#{2,3}\s+(SCAR-[A-Za-z0-9._-]+)\s*$/.exec(trimmed);
    if (headingMatch?.[1]) {
      scarIds.push(headingMatch[1].trim());
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      continue;
    }
    const fieldLine = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
    const colonIdx = fieldLine.indexOf(":");
    if (colonIdx > 0) {
      const key = fieldLine.slice(0, colonIdx).trim().toLowerCase();
      if (key === "scar_id") {
        scarIds.push(unquoteYamlScalar(fieldLine.slice(colonIdx + 1).trim()).trim());
      }
    }
  }
  return scarIds;
}

function splitScarsSegments(rawNormalized: string, strippedComments: string): ScarsSegment[] {
  const origLines = rawNormalized.split("\n");
  const strippedLines = strippedComments.split("\n");
  const segments: ScarsSegment[] = [];
  let currentRaw: RawTextSegment | null = null;
  let currentScar: ScarBlockSegment | null = null;
  let inComment = false;

  const appendRawLine = (line: string): void => {
    if (currentRaw === null) {
      currentRaw = { kind: "raw", lines: [] };
      segments.push(currentRaw);
    }
    currentRaw.lines.push(line);
  };

  for (let i = 0; i < origLines.length; i += 1) {
    const origLine = origLines[i] ?? "";
    const strippedLine = strippedLines[i] ?? "";
    const trimmed = strippedLine.trim();
    const lineNum = i + 1;

    const inCommentBefore = inComment;
    const inCommentAfter = advanceHtmlCommentState(origLine, inCommentBefore);
    inComment = inCommentAfter;

    // Bench P2-1: Reject multiline HTML comments spanning across scar content or heading lines
    if (trimmed.length > 0 && (inCommentBefore || inCommentAfter)) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "SCHEMA_ERROR",
        claimId: "scars.md",
        rule: "scar_html_comment_boundary",
        line: lineNum,
        detail: "Multiline HTML comment cannot span across scar content or heading boundaries.",
        fix: "Close inline HTML comments on one line or keep multiline comments standalone in .brain/scars.md.",
      });
    }

    if (trimmed.length === 0) {
      const isStandaloneCommentLine =
        origLine.trim().length > 0 || inCommentBefore || inCommentAfter;
      if (isStandaloneCommentLine) {
        if (currentScar !== null && !nextStrippedContentIsScarField(strippedLines, i + 1)) {
          currentScar = null;
        }
        if (currentScar !== null) {
          currentScar.lines.push(origLine);
        } else {
          appendRawLine(origLine);
        }
      } else if (currentScar !== null) {
        currentScar.lines.push(origLine);
      } else {
        appendRawLine(origLine);
      }
      continue;
    }

    const headingMatch = /^#{2,3}\s+(SCAR-[A-Za-z0-9._-]+)\s*$/.exec(trimmed);
    if (headingMatch?.[1]) {
      currentRaw = null;
      currentScar = {
        kind: "scar",
        scarId: headingMatch[1],
        lineNumber: lineNum,
        fields: new Map(),
        lines: [origLine],
      };
      segments.push(currentScar);
      continue;
    }

    if (/^#{1,6}\s+/.test(trimmed)) {
      currentScar = null;
      appendRawLine(origLine);
      continue;
    }

    const fieldLine = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
    const colonIdx = fieldLine.indexOf(":");
    if (colonIdx > 0) {
      const key = fieldLine.slice(0, colonIdx).trim().toLowerCase();
      const value = fieldLine.slice(colonIdx + 1).trim();
      if (key === "scar_id") {
        currentRaw = null;
        currentScar = {
          kind: "scar",
          scarId: unquoteYamlScalar(value),
          lineNumber: lineNum,
          fields: new Map(),
          lines: [origLine],
        };
        segments.push(currentScar);
        continue;
      }
      if (currentScar !== null && SCAR_FIELD_KEYS.has(key)) {
        currentScar.fields.set(key, unquoteYamlScalar(value));
      }
    }

    if (currentScar !== null) {
      currentScar.lines.push(origLine);
    } else {
      appendRawLine(origLine);
    }
  }

  if (inComment) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "SCHEMA_ERROR",
      claimId: "scars.md",
      rule: "scar_html_comment_boundary",
      detail: "Unclosed HTML comment detected in .brain/scars.md.",
      fix: "Close all <!-- ... --> HTML comments in .brain/scars.md before pruning.",
    });
  }

  return segments;
}

interface ScarsPrunePlan {
  expiredItems: PruneItem[];
  remainingCount: number;
  rewritten: boolean;
  nextContent: string | null;
}

function planScarsPrune(
  scarsPath: string,
  scarsSize: number,
  quarantineConfig: QuarantineConfig,
  nowMs: number,
): ScarsPrunePlan {
  if (scarsSize > MAX_PRUNE_SCARS_INPUT_BYTES) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "SCHEMA_ERROR",
      claimId: "scars.md",
      rule: "scars_input_too_large",
      detail: `scars.md exceeds the ${MAX_PRUNE_SCARS_INPUT_BYTES}-byte safe parse limit.`,
      fix: "Manually inspect and trim .brain/scars.md before running veribrain prune.",
    });
  }

  const rawOriginal = readFileSync(scarsPath, "utf8");
  assertQuarantineClean(rawOriginal, { claimId: "scars.md", config: quarantineConfig });

  const rawNormalized = normalizeLf(rawOriginal);
  const strippedComments = stripHtmlCommentsPreservingLines(rawOriginal);
  if (strippedComments !== rawNormalized) {
    assertQuarantineClean(strippedComments, { claimId: "scars.md", config: quarantineConfig });
  }

  const segments = splitScarsSegments(rawNormalized, strippedComments);
  const keptBlocks: string[] = [];
  const expectedKeptScarIds: string[] = [];
  const expiredDrafts: Array<{
    scarId: string;
    expiresAtUtc: string;
    rawBlockBytes: number;
  }> = [];
  let remainingCount = 0;

  for (const seg of segments) {
    if (seg.kind === "raw") {
      const trimmed = trimOuterBlankLines(seg.lines);
      if (trimmed.length > 0) {
        keptBlocks.push(trimmed.join("\n"));
      }
      continue;
    }

    const scarId = seg.scarId.trim();
    if (!SCAR_ID_RE.test(scarId)) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "SCHEMA_ERROR",
        claimId: scarId || "scars.md",
        rule: "invalid_scar_id",
        line: seg.lineNumber,
        detail: `Invalid scar_id at line ${seg.lineNumber} (must match ^SCAR-[A-Za-z0-9._-]+$).`,
        fix: "Fix scar_id format in .brain/scars.md.",
      });
    }

    const createdAtUtc = seg.fields.get("created_at_utc") ?? "";
    const createdMs = parseIsoTimestampMs(createdAtUtc);
    if (createdMs === null) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "SCHEMA_ERROR",
        claimId: scarId,
        rule: "invalid_scar_created_at",
        line: seg.lineNumber,
        detail: `Scar ${scarId} missing valid created_at_utc timestamp.`,
        fix: `Add created_at_utc to ${scarId} in .brain/scars.md.`,
      });
    }

    const expiresAtUtc = seg.fields.get("expires_at_utc") ?? "";
    const expiresMs = parseIsoTimestampMs(expiresAtUtc);
    if (expiresMs === null) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "SCHEMA_ERROR",
        claimId: scarId,
        rule: "invalid_scar_expires_at",
        line: seg.lineNumber,
        detail: `Scar ${scarId} missing valid expires_at_utc timestamp.`,
        fix: `Add expires_at_utc (<= 30d) to ${scarId} in .brain/scars.md.`,
      });
    }

    const ttlMs = expiresMs - createdMs;
    if (ttlMs <= 0 || ttlMs > MAX_SCAR_TTL_SECONDS * 1000) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: scarId,
        rule: "scar_ttl_exceeded",
        line: seg.lineNumber,
        detail: `Scar ${scarId} TTL must be > 0 and <= 30 days.`,
        fix: `Set expires_at_utc <= 30 days after created_at_utc for ${scarId}.`,
      });
    }

    if (createdMs > nowMs + MAX_FUTURE_CREATED_SKEW_MS) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: scarId,
        rule: "scar_future_created_at",
        line: seg.lineNumber,
        detail: `Scar ${scarId} created_at_utc cannot be more than 24h in the future.`,
        fix: `Set created_at_utc to current UTC time for ${scarId}.`,
      });
    }

    if (expiresMs > nowMs + MAX_SCAR_TTL_SECONDS * 1000) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: scarId,
        rule: "scar_future_expires_at",
        line: seg.lineNumber,
        detail: `Scar ${scarId} expires_at_utc cannot exceed 30 days from current time.`,
        fix: `Cap expires_at_utc within 30 days of now for ${scarId}.`,
      });
    }

    const regressionTest = (seg.fields.get("regression_test") ?? "").trim();
    if (!isValidRepoRelativeTestRef(regressionTest)) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: scarId,
        rule: "invalid_scar_regression_test",
        line: seg.lineNumber,
        detail: `Scar ${scarId} requires a safe repo-relative regression_test path.`,
        fix: `Link ${scarId} to a repo-relative regression test in .brain/scars.md.`,
      });
    }

    const hint = (seg.fields.get("hint") ?? "").trim();
    if (hint.length === 0) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "SCHEMA_ERROR",
        claimId: scarId,
        rule: "missing_scar_hint",
        line: seg.lineNumber,
        detail: `Scar ${scarId} requires a non-empty hint.`,
        fix: `Add a factual hint line to ${scarId} in .brain/scars.md.`,
      });
    }

    // Exact expiry parity with eval.ts:153 & compiler.ts:470 (strictly >)
    if (nowMs > expiresMs) {
      const blockText = `${trimOuterBlankLines(seg.lines).join("\n")}\n`;
      expiredDrafts.push({
        scarId,
        expiresAtUtc,
        rawBlockBytes: Buffer.byteLength(blockText, "utf8"),
      });
      continue;
    }

    remainingCount += 1;
    expectedKeptScarIds.push(scarId);
    const keptText = trimOuterBlankLines(seg.lines).join("\n");
    if (keptText.length > 0) {
      keptBlocks.push(keptText);
    }
  }

  if (expiredDrafts.length === 0) {
    return {
      expiredItems: [],
      remainingCount,
      rewritten: false,
      nextContent: null,
    };
  }

  const nextContent = keptBlocks.length > 0 ? `${keptBlocks.join("\n\n")}\n` : DEFAULT_SCARS_HEADER;
  const nextBytes = Buffer.byteLength(nextContent, "utf8");
  if (nextBytes >= MAX_SCARS_BYTES) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "SCARS_BUDGET_EXCEEDED",
      claimId: "scars.md",
      rule: "scars_size_limit_exceeded",
      detail: `scars.md remains ${nextBytes} bytes after pruning expired scars (must be < ${MAX_SCARS_BYTES} B).`,
      fix: "Shorten or retire active scars in .brain/scars.md to stay < 4,096 bytes.",
    });
  }

  assertQuarantineClean(nextContent, {
    claimId: "scars.md",
    config: quarantineConfig,
    allowHashRefExemption: false,
  });
  const nextStripped = stripHtmlCommentsPreservingLines(nextContent);
  if (nextStripped !== nextContent) {
    assertQuarantineClean(nextStripped, {
      claimId: "scars.md",
      config: quarantineConfig,
      allowHashRefExemption: false,
    });
  }

  // Bench P2-1 / CQE P3-PRG5-2: In-memory post-rewrite round-trip verification (runs in dry-run & apply)
  const roundTripScarIds = extractSchemaScarIds(nextStripped);
  const roundTripMatches =
    roundTripScarIds.length === expectedKeptScarIds.length &&
    roundTripScarIds.every((id, idx) => id === expectedKeptScarIds[idx]);
  if (!roundTripMatches) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "SCHEMA_ERROR",
      claimId: "scars.md",
      rule: "scars_roundtrip_mismatch",
      detail: "Post-prune scars.md round-trip check did not match expected active scar entries.",
      fix: "Inspect HTML comments and scar headings in .brain/scars.md before pruning.",
    });
  }

  const oldBytes = Buffer.byteLength(rawOriginal, "utf8");
  const actualTotalFreed = Math.max(0, oldBytes - nextBytes);

  // Attribute exact UTF-8 byte savings across pruned scars so sum(item.bytes_freed) === actualTotalFreed
  const expiredItems: PruneItem[] = [];
  let remainingToAllocate = actualTotalFreed;
  for (let i = 0; i < expiredDrafts.length; i += 1) {
    const draft = expiredDrafts[i] as {
      scarId: string;
      expiresAtUtc: string;
      rawBlockBytes: number;
    };
    const isLast = i === expiredDrafts.length - 1;
    const allocated = isLast
      ? Math.max(0, remainingToAllocate)
      : Math.min(draft.rawBlockBytes, Math.max(0, remainingToAllocate));
    remainingToAllocate -= allocated;
    expiredItems.push({
      tier: "scar",
      id: draft.scarId,
      path: ".brain/scars.md",
      expired_at_utc: draft.expiresAtUtc,
      bytes_freed: allocated,
    });
  }

  return {
    expiredItems,
    remainingCount,
    rewritten: true,
    nextContent,
  };
}

function countScarsWithoutPruning(scarsPath: string, scarsSize: number): number {
  if (scarsSize > MAX_PRUNE_SCARS_INPUT_BYTES) {
    return 0;
  }
  try {
    const raw = readFileSync(scarsPath, "utf8");
    const stripped = stripHtmlCommentsPreservingLines(raw);
    return extractSchemaScarIds(stripped).length;
  } catch {
    return 0;
  }
}

export function formatPruneText(result: PruneResult): string {
  const lines: string[] = [];
  const envSuffix = result.env_filter !== null ? `, env=${result.env_filter}` : "";
  const modeLabel = result.dry_run ? "dry-run" : "apply";
  lines.push(
    truncateAscii(
      `VeriBrain Prune (tier=${result.tier}${envSuffix}, mode=${modeLabel})`,
      MAX_TEXT_COLS,
    ),
  );

  if (result.pruned_count === 0) {
    lines.push(
      truncateAscii(
        `No expired items found (remaining: obs=${result.remaining_counts.observed} hyp=${result.remaining_counts.hypothesis} scar=${result.remaining_counts.scar}).`,
        MAX_TEXT_COLS,
      ),
    );
    return `${lines.join("\n")}\n`;
  }

  const verb = result.dry_run ? "Would prune" : "Pruned";
  const noun = result.pruned_count === 1 ? "item" : "items";
  const bytesSuffix = result.dry_run ? `${result.bytes_freed} B` : `${result.bytes_freed} B freed`;
  lines.push(
    truncateAscii(
      `${verb} ${result.pruned_count} expired ${noun} (${result.pruned_by_tier.observed} obs, ${result.pruned_by_tier.hypothesis} hyp, ${result.pruned_by_tier.scar} scar; ${bytesSuffix}).`,
      MAX_TEXT_COLS,
    ),
  );

  for (const item of result.items) {
    const tag =
      item.tier === "observed" ? "[OBS]" : item.tier === "hypothesis" ? "[HYP]" : "[SCAR]";
    const envPart = item.env !== undefined ? `${item.env}, ` : "";
    const cleanId = toPlainAscii(item.id).replace(/\s+/g, " ").trim();
    const cleanExp = toPlainAscii(item.expired_at_utc).replace(/\s+/g, " ").trim();
    lines.push(
      truncateAscii(
        `${tag} ${cleanId} (${envPart}exp ${cleanExp}, ${item.bytes_freed} B)`,
        MAX_TEXT_COLS,
      ),
    );
  }

  lines.push(
    truncateAscii(
      `Remaining: obs=${result.remaining_counts.observed} hyp=${result.remaining_counts.hypothesis} scar=${result.remaining_counts.scar}`,
      MAX_TEXT_COLS,
    ),
  );

  if (result.mirrored_to.length > 0) {
    const mirrorCount = result.mirrored_to.length;
    const targetNoun = mirrorCount === 1 ? "target" : "targets";
    if (result.dry_run) {
      lines.push(
        truncateAscii(
          `Mirrors (dry-run): ${mirrorCount} ${targetNoun} for scars.md`,
          MAX_TEXT_COLS,
        ),
      );
    } else {
      lines.push(
        truncateAscii(`Mirrored scars.md to ${mirrorCount} ${targetNoun}.`, MAX_TEXT_COLS),
      );
    }
  }

  if (result.dry_run) {
    lines.push(
      truncateAscii(
        "Dry run: no files were modified. Re-run without --dry-run to apply.",
        MAX_TEXT_COLS,
      ),
    );
  }

  return `${lines.join("\n")}\n`;
}

export function pruneBrain(options: PruneOptions = {}): PruneResult {
  const envVars = options.envVars ?? process.env;

  // 1. Human-only gate FIRST (Exit 4 for programmatic callers in agent mode)
  assertHumanProvenance({
    claimId: "prune",
    envVars,
  });

  // 2. Quarantine-scan raw option strings BEFORE enum validation (Exit 2 beats Exit 1)
  if (options.tier !== undefined) {
    assertQuarantineClean(String(options.tier), {
      claimId: "prune",
      field: "tier",
      allowHashRefExemption: false,
    });
  }
  if (options.env !== undefined) {
    assertQuarantineClean(String(options.env), {
      claimId: "prune",
      field: "env",
      allowHashRefExemption: false,
    });
  }
  if (options.format !== undefined) {
    assertQuarantineClean(String(options.format), {
      claimId: "prune",
      field: "format",
      allowHashRefExemption: false,
    });
  }
  if (options.mirrorDirs !== undefined) {
    for (const rawMirrorDir of options.mirrorDirs) {
      assertPathOptionQuarantineClean(String(rawMirrorDir), {
        claimId: "prune",
        field: "mirror_dir",
        allowHashRefExemption: false,
      });
    }
  }

  const tierStr = String(options.tier ?? "all")
    .trim()
    .toLowerCase();
  if (!isValidPruneTier(tierStr)) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "prune",
      rule: "invalid_tier",
      detail: "--tier must be observed, hypothesis, scar, or all.",
      fix: "Pass --tier observed|hypothesis|scar|all.",
    });
  }
  const tier: PruneTier = tierStr;

  const formatStr = String(options.format ?? "text")
    .trim()
    .toLowerCase();
  if (!isValidPruneFormat(formatStr)) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "prune",
      rule: "invalid_format",
      detail: "--format must be text or json.",
      fix: "Pass --format text|json.",
    });
  }

  let envFilter: EnvName | null = null;
  if (options.env !== undefined) {
    const envStr = String(options.env).trim();
    if (!isValidEnv(envStr)) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "CLI_ERROR",
        claimId: "prune",
        rule: "invalid_env",
        detail: "--env must be local, pre-staging, staging, or prod.",
        fix: INVALID_ENV_FIX_HINT,
      });
    }
    envFilter = envStr;
  }

  const dryRun = Boolean(options.dryRun);
  const now = options.now ?? new Date();
  const nowMs = now.getTime();

  // 3. Validate raw & resolved repoRoot BEFORE resolveBrainPaths (Exit 4 confinement)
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
        claimId: "prune",
        rule: "path_confinement_violation",
        detail: "prune refuses UNC, device, system, or isolated workspace paths.",
        fix: "Run veribrain prune inside an authorized local repository directory.",
      });
    }
  }

  const resolvedRepoRoot = path.resolve(options.repoRoot ?? process.cwd());
  if (isUncOrDevicePath(resolvedRepoRoot) || isBlockedSystemOrIsolationPath(resolvedRepoRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Resolved repository root points to a forbidden system or isolated path.",
      fix: "Run veribrain prune inside an authorized local repository directory.",
    });
  }

  let repoStat: Stats;
  try {
    repoStat = lstatSync(resolvedRepoRoot);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR") {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "prune",
        rule: "path_confinement_violation",
        detail: "Repository root path traverses a non-directory component.",
        fix: "Pass a real local repository directory to --repo-root.",
      });
    }
    if (code === "ENOENT") {
      // Cross-platform parity: Windows libuv reports ENOENT (not ENOTDIR) when an ancestor is a regular file.
      // Check only the nearest existing ancestor so OS-level mounts (e.g., macOS /var -> /private/var) are never falsely rejected.
      let ancestor = path.dirname(resolvedRepoRoot);
      while (true) {
        const ancStat = lstatOrNull(ancestor);
        if (ancStat !== null) {
          if (ancStat.isSymbolicLink() || !ancStat.isDirectory()) {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "prune",
              rule: "path_confinement_violation",
              detail: "Repository root path traverses a symlinked or non-directory component.",
              fix: "Pass a real local repository directory to --repo-root.",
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
        claimId: "prune",
        rule: "repo_root_not_found",
        detail: "Repository root directory does not exist.",
        fix: "Pass an existing local repository directory to --repo-root.",
      });
    }
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "FS_ERROR",
      claimId: "prune",
      rule: "repo_root_unreadable",
      detail: "Unable to inspect repository root directory.",
      fix: "Verify filesystem permissions and pass a valid local directory to --repo-root.",
    });
  }

  if (repoStat.isSymbolicLink() || !repoStat.isDirectory()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Repository root must be a real non-symlink directory.",
      fix: "Pass a real local repository directory to --repo-root.",
    });
  }

  // CQE P2-PRG5-1: Align with doctor.ts (allow macOS /var -> /private/var & Windows 8.3 short paths)
  let realRepoRoot: string;
  try {
    realRepoRoot = realpathSync(resolvedRepoRoot);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "FS_ERROR",
      claimId: "prune",
      rule: "repo_root_unreadable",
      detail: "Unable to resolve canonical repository root path.",
      fix: "Pass an accessible local repository directory to --repo-root.",
    });
  }
  if (isUncOrDevicePath(realRepoRoot) || isBlockedSystemOrIsolationPath(realRepoRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Resolved repository root points to a forbidden system or isolated path.",
      fix: "Run veribrain prune inside an authorized local repository directory.",
    });
  }

  // 4. Resolve .brain/ without worktree fallback, check blocked paths BEFORE lstat, & rebase onto realRepoRoot
  const { brainDir: resolvedBrainDir } = resolveBrainPaths(options.brainDir, realRepoRoot, {
    allowWorktreeFallback: false,
  });
  if (isUncOrDevicePath(resolvedBrainDir) || isBlockedSystemOrIsolationPath(resolvedBrainDir)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Resolved .brain path points to a forbidden system or isolated path.",
      fix: "Run veribrain prune inside an authorized local repository directory.",
    });
  }
  const brainDir = isInsideOrEqualDir(resolvedBrainDir, resolvedRepoRoot)
    ? path.resolve(realRepoRoot, path.relative(resolvedRepoRoot, resolvedBrainDir))
    : resolvedBrainDir;
  if (isUncOrDevicePath(brainDir) || isBlockedSystemOrIsolationPath(brainDir)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "prune",
      rule: "path_confinement_violation",
      detail: "Resolved .brain path points to a forbidden system or isolated path.",
      fix: "Run veribrain prune inside an authorized local repository directory.",
    });
  }

  const validated = assertBrainConfinementBeforeRead(brainDir, realRepoRoot);

  // CQE P3-PRG5-1: Fail consistently in both --dry-run and apply when .brain/config.json is missing
  if (!validated.configExists) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "MISSING_BRAIN",
      claimId: "config.json",
      rule: "missing_config",
      detail: ".brain/config.json is missing.",
      fix: 'Run veribrain init --signed-by "<Your Name>" to scaffold .brain/config.json.',
    });
  }
  const config: BrainConfig = loadBrainConfig(validated.realBrainDir, true);
  const quarantineConfig: QuarantineConfig = config.quarantine ?? defaultQuarantineConfig();

  // Validate mirror directories upfront (fail-closed Exit 4 even on --dry-run)
  const mirrorDirs = resolveEffectiveMirrorDirs(
    config,
    options.mirrorDirs,
    validated.realBrainDir,
    realRepoRoot,
  );

  // 5. Plan expired deletions & scar pruning with exact eval.ts / compiler.ts expiry parity
  const pruneObserved = tier === "observed" || tier === "all";
  const pruneHypotheses = tier === "hypothesis" || tier === "all";
  const pruneScars = tier === "scar" || tier === "all";

  const items: PruneItem[] = [];
  const filesToDelete: ValidatedTierFile[] = [];
  const prunedByTier = { observed: 0, hypothesis: 0, scar: 0 };
  const remainingCounts = { observed: 0, hypothesis: 0, scar: 0 };

  if (pruneObserved) {
    for (const file of validated.observedFiles) {
      const obs = parseObservedFile(file.filePath, quarantineConfig, true);
      const observedMs = parseIsoTimestampMs(obs.observed_at_utc) ?? 0;
      const expiresMs = observedMs + obs.ttl_seconds * 1000;
      const isExpired = nowMs > expiresMs;
      const envMatches = envFilter === null || obs.env === envFilter;
      if (isExpired && envMatches) {
        filesToDelete.push(file);
        prunedByTier.observed += 1;
        items.push({
          tier: "observed",
          id: obs.claim_id,
          path: `.brain/observed/${file.fileName}`,
          env: obs.env,
          expired_at_utc: formatUtcTimestamp(expiresMs),
          bytes_freed: file.size,
        });
      } else {
        remainingCounts.observed += 1;
      }
    }
  } else {
    remainingCounts.observed = validated.observedFiles.length;
  }

  if (pruneHypotheses) {
    for (const file of validated.hypothesisFiles) {
      const hyp = parseHypothesisFile(file.filePath, quarantineConfig, {
        now,
        bypassReadCache: true,
      });
      const expiresMs = parseIsoTimestampMs(hyp.expires_at_utc) ?? 0;
      const isExpired = nowMs > expiresMs;
      if (isExpired) {
        filesToDelete.push(file);
        prunedByTier.hypothesis += 1;
        items.push({
          tier: "hypothesis",
          id: hyp.id,
          path: `.brain/hypotheses/${file.fileName}`,
          expired_at_utc: hyp.expires_at_utc,
          bytes_freed: file.size,
        });
      } else {
        remainingCounts.hypothesis += 1;
      }
    }
  } else {
    remainingCounts.hypothesis = validated.hypothesisFiles.length;
  }

  let scarsRewritten = false;
  let nextScarsContent: string | null = null;
  if (validated.scarsExists) {
    if (pruneScars) {
      const scarsPlan = planScarsPrune(
        validated.scarsPath,
        validated.scarsSize,
        quarantineConfig,
        nowMs,
      );
      remainingCounts.scar = scarsPlan.remainingCount;
      if (scarsPlan.rewritten && scarsPlan.nextContent !== null) {
        scarsRewritten = true;
        nextScarsContent = scarsPlan.nextContent;
        prunedByTier.scar = scarsPlan.expiredItems.length;
        for (const scarItem of scarsPlan.expiredItems) {
          items.push(scarItem);
        }
      }
    } else {
      remainingCounts.scar = countScarsWithoutPruning(validated.scarsPath, validated.scarsSize);
    }
  }

  const prunedCount = items.length;
  const bytesFreed = items.reduce((sum, item) => sum + item.bytes_freed, 0);

  // 6. Apply mutations with mirror pre-flight, pre-unlink re-verification, post-prune eval + full rollback
  let mirroredTo: string[] = [];
  if (dryRun) {
    mirroredTo = scarsRewritten
      ? syncMirrorFiles(validated.realBrainDir, mirrorDirs, ["scars.md"], true)
      : [];
  } else if (prunedCount > 0) {
    // Security P2-PRG5-1: Pre-flight mirror targets BEFORE mutating any .brain/ file
    if (scarsRewritten && mirrorDirs.length > 0) {
      syncMirrorFiles(validated.realBrainDir, mirrorDirs, ["scars.md"], true);
    }

    const rollbackSnapshots = new Map<string, Buffer>();
    for (const target of filesToDelete) {
      assertConfinedRegularFileBeforeUnlink(target.tierRealDir, target.filePath);
      rollbackSnapshots.set(target.filePath, readFileSync(target.filePath));
    }
    if (scarsRewritten) {
      assertConfinedRegularFileIfExists(validated.realBrainDir, "scars.md");
      rollbackSnapshots.set(validated.scarsPath, readFileSync(validated.scarsPath));
    }

    try {
      for (const target of filesToDelete) {
        assertConfinedRegularFileBeforeUnlink(target.tierRealDir, target.filePath);
        unlinkSync(target.filePath);
        invalidateFileReadCache(target.filePath);
      }

      if (scarsRewritten && nextScarsContent !== null) {
        assertConfinedRegularFileIfExists(validated.realBrainDir, "scars.md");
        atomicWriteUtf8(validated.scarsPath, nextScarsContent);
      }

      const evalRes = evaluateBrain({
        brainDir: validated.realBrainDir,
        repoRoot: realRepoRoot,
        strict: false,
        checkMirror: false,
        now,
        bypassReadCache: true,
      });

      const tolerateUnrelatedExpiredScars = tier !== "scar" && tier !== "all" && !scarsRewritten;
      const blockingIssues = tolerateUnrelatedExpiredScars
        ? evalRes.issues.filter((issue) => issue.rule !== "scar_expired")
        : evalRes.issues;

      if (blockingIssues.length > 0) {
        const first = blockingIssues[0];
        const blockingExitCode = blockingIssues.some(
          (issue) => issue.exitCode === EXIT_PROVENANCE_VIOLATION,
        )
          ? EXIT_PROVENANCE_VIOLATION
          : (first?.exitCode ?? EXIT_ERROR);
        throw new VeriBrainError({
          exitCode: blockingExitCode,
          code: "PRUNE_EVAL_FAILED",
          claimId: first?.claimId ?? "prune",
          rule: first?.rule ?? "eval_failed",
          detail: first?.detail ?? "Post-prune eval failed; all pruned files were rolled back.",
          fix: first?.fix ?? "Run veribrain eval --strict to inspect repository issues.",
        });
      }

      // Security P3-PRG5-1: Verify post-prune eval scar count matches planned remaining count
      if (scarsRewritten && evalRes.counts.scars !== remainingCounts.scar) {
        throw new VeriBrainError({
          exitCode: EXIT_ERROR,
          code: "PRUNE_EVAL_FAILED",
          claimId: "scars.md",
          rule: "scars_count_mismatch",
          detail: "Post-prune scars count did not match expected active scar count; rolled back.",
          fix: "Inspect .brain/scars.md formatting and re-run veribrain eval --strict.",
        });
      }

      // Security P2-PRG5-1: Sync mirrors INSIDE rollback try/catch so write-time mirror failure rolls back .brain/
      mirroredTo = scarsRewritten
        ? syncMirrorFiles(validated.realBrainDir, mirrorDirs, ["scars.md"], false)
        : [];
    } catch (err) {
      for (const [origPath, origBuf] of rollbackSnapshots) {
        try {
          atomicWriteBuffer(origPath, origBuf);
        } catch {
          // Best-effort rollback of remaining files.
        }
      }
      throw err;
    }
  }

  const result: PruneResult = {
    ok: true,
    dry_run: dryRun,
    tier,
    env_filter: envFilter,
    pruned_count: prunedCount,
    pruned_by_tier: prunedByTier,
    bytes_freed: bytesFreed,
    items,
    remaining_counts: remainingCounts,
    mirrored_to: mirroredTo,
  };

  // 7. Fail-closed quarantine check on BOTH text and JSON outputs
  assertQuarantineClean(formatPruneText(result), {
    claimId: "prune",
    config: quarantineConfig,
    allowHashRefExemption: false,
  });
  assertQuarantineClean(JSON.stringify(result), {
    claimId: "prune",
    config: quarantineConfig,
    allowHashRefExemption: false,
  });

  return result;
}
