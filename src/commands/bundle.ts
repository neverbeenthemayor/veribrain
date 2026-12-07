import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareAscii, sha256Hex, toPlainAscii, truncateAscii } from "../normalize.js";
import {
  assertPathOptionQuarantineClean,
  assertQuarantineClean,
  scanTextForQuarantine,
} from "../quarantine.js";
import { hasControlOrBidiChars, stripControlAndBidiChars } from "../sanitize.js";
import {
  isAgentEnvironment,
  isBlockedSystemOrIsolationPath,
  isUncOrDevicePath,
} from "../schema.js";
import {
  type BundleClientTarget,
  type BundleFormat,
  type BundleManifest,
  type BundleManifestEntry,
  type BundleOptions,
  type BundleResult,
  EXIT_ERROR,
  EXIT_PROVENANCE_VIOLATION,
  VALID_BUNDLE_CLIENTS,
  VeriBrainError,
} from "../types.js";

export {
  type BundleClientTarget,
  type BundleFormat,
  type BundleManifest,
  type BundleManifestEntry,
  type BundleOptions,
  type BundleResult,
  VALID_BUNDLE_CLIENTS,
};

const MAX_TEXT_COLS = 80;
const MAX_EXISTING_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_PKG_JSON_BYTES = 256 * 1024;
const MAX_BUNDLE_FILES = 20_000;
const MAX_WALK_DEPTH = 32;
const FORBIDDEN_ROOT_DIRS = new Set([
  ".brain",
  ".git",
  "src",
  "tests",
  "benchmarks",
  "docs",
  ".github",
]);

function normalizePathCmp(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideOrEqualDir(candidate: string, parentDir: string): boolean {
  const c = normalizePathCmp(candidate);
  const p = normalizePathCmp(parentDir);
  return c === p || c.startsWith(`${p}${path.sep}`);
}

function toPosixPath(relPath: string): string {
  return relPath.split(path.sep).join("/");
}

function isValidBundleClient(value: string): value is BundleClientTarget {
  return (VALID_BUNDLE_CLIENTS as readonly string[]).includes(value);
}

function isValidBundleFormat(value: string): value is BundleFormat {
  return value === "text" || value === "json";
}

function hasForbiddenDotDirSegment(targetPath: string): boolean {
  for (const segment of path.resolve(targetPath).split(/[\\/]+/)) {
    const lower = segment.toLowerCase();
    if (lower === ".git" || lower === ".brain") {
      return true;
    }
  }
  return false;
}

function wrapBundleFsError(
  err: unknown,
  detail: string,
  fix = "Verify local filesystem permissions and output directory validity.",
): never {
  if (err instanceof VeriBrainError) {
    throw err;
  }
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOTDIR") {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Bundle path traverses a non-directory component.",
      fix: "Pass a valid local directory path without regular-file ancestors.",
    });
  }
  throw new VeriBrainError({
    exitCode: EXIT_ERROR,
    code: "FS_ERROR",
    claimId: "bundle",
    rule: "fs_operation_failed",
    detail,
    fix,
  });
}

function lstatOrNullSafe(targetPath: string): Stats | null {
  try {
    return lstatSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return null;
    }
    wrapBundleFsError(
      err,
      "Unable to inspect bundle path on local filesystem.",
      "Verify filesystem permissions and pass a writable local output directory to --out.",
    );
  }
}

const MACOS_ROOT_ALIASES = new Set(["/var", "/tmp", "/etc"]);

function isVerifiedMacOsRootAlias(cursor: string): boolean {
  if (process.platform !== "darwin") {
    return false;
  }
  if (path.dirname(cursor) !== "/" || !MACOS_ROOT_ALIASES.has(cursor)) {
    return false;
  }
  try {
    return realpathSync(cursor) === `/private${cursor}`;
  } catch {
    return false;
  }
}

function assertNoSymlinkAncestors(startDir: string): void {
  let cursor = path.resolve(startDir);
  while (true) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    const st = lstatOrNullSafe(cursor);
    if (st === null) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "bundle",
        rule: "path_confinement_violation",
        detail: "Bundle output ancestor does not exist as a valid local directory.",
        fix: "Pass a valid local output directory path to --out.",
      });
    }
    if (st.isSymbolicLink()) {
      if (!isVerifiedMacOsRootAlias(cursor)) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "bundle",
          rule: "path_confinement_violation",
          detail: "Bundle output path traverses a symlinked ancestor directory.",
          fix: "Pass a local output directory without symlinked ancestors to --out.",
        });
      }
    } else if (!st.isDirectory()) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "bundle",
        rule: "path_confinement_violation",
        detail: "Bundle output path traverses a non-directory ancestor.",
        fix: "Pass a local output directory without regular-file ancestors to --out.",
      });
    }
    cursor = parent;
  }
}

function resolveAndValidatePackageRoot(rawPackageRoot: string | undefined): string {
  const defaultPkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (rawPackageRoot === undefined) {
    let realDefault: string;
    try {
      realDefault = realpathSync(defaultPkgRoot);
    } catch (err) {
      wrapBundleFsError(
        err,
        "Unable to resolve VeriBrain package root.",
        "Run veribrain bundle from an installed VeriBrain package with dist/ built.",
      );
    }
    if (isUncOrDevicePath(realDefault) || isBlockedSystemOrIsolationPath(realDefault)) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "bundle",
        rule: "path_confinement_violation",
        detail: "VeriBrain package root resolved to a blocked system or isolated path.",
        fix: "Install VeriBrain outside blocked system or isolated paths before bundling.",
      });
    }
    return realDefault;
  }

  const trimmed = rawPackageRoot.trim();
  if (trimmed.length === 0) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "BUNDLE_SOURCE_MISSING",
      claimId: "bundle",
      rule: "bundle_source_missing",
      detail: "VeriBrain packageRoot cannot be empty.",
      fix: "Pass a valid local VeriBrain package directory to packageRoot.",
    });
  }

  if (
    trimmed.includes("\0") ||
    trimmed.includes("\n") ||
    trimmed.includes("\r") ||
    hasControlOrBidiChars(trimmed) ||
    isUncOrDevicePath(trimmed) ||
    isBlockedSystemOrIsolationPath(trimmed)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "bundle refuses UNC, device, system, control, or isolated packageRoot paths.",
      fix: "Pass a local non-system VeriBrain package directory to packageRoot.",
    });
  }

  const resolvedPkgRoot = path.resolve(trimmed);
  if (isUncOrDevicePath(resolvedPkgRoot) || isBlockedSystemOrIsolationPath(resolvedPkgRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "VeriBrain packageRoot cannot point to a blocked system or isolated path.",
      fix: "Pass a local non-system VeriBrain package directory to packageRoot.",
    });
  }

  let st: Stats;
  try {
    st = lstatSync(resolvedPkgRoot);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "BUNDLE_SOURCE_MISSING",
        claimId: "bundle",
        rule: "bundle_source_missing",
        detail: "VeriBrain packageRoot directory does not exist.",
        fix: "Pass an existing VeriBrain package directory with dist/ built.",
      });
    }
    wrapBundleFsError(
      err,
      "Unable to inspect VeriBrain packageRoot directory.",
      "Verify permissions and pass a valid local directory to packageRoot.",
    );
  }

  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "VeriBrain packageRoot must be a real non-symlink directory.",
      fix: "Pass a real non-symlink VeriBrain package directory to packageRoot.",
    });
  }

  let realPkgRoot: string;
  try {
    realPkgRoot = realpathSync(resolvedPkgRoot);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Unable to resolve canonical VeriBrain packageRoot directory.",
      fix: "Pass a valid local VeriBrain package directory to packageRoot.",
    });
  }

  if (isUncOrDevicePath(realPkgRoot) || isBlockedSystemOrIsolationPath(realPkgRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "VeriBrain packageRoot resolved to a blocked system or isolated path.",
      fix: "Pass a local non-system VeriBrain package directory to packageRoot.",
    });
  }

  return realPkgRoot;
}

function escapeTomlString(value: string): string {
  let out = "";
  for (const ch of value) {
    if (ch === "\\") {
      out += "\\\\";
    } else if (ch === '"') {
      out += '\\"';
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === "\r") {
      out += "\\r";
    } else if (ch === "\t") {
      out += "\\t";
    } else {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp < 0x20 || cp === 0x7f) {
        out += `\\u${cp.toString(16).padStart(4, "0")}`;
      } else {
        out += ch;
      }
    }
  }
  return out;
}

function sanitizeOutLabel(realOut: string): string {
  const rawBase = path.basename(realOut);
  const stripped = toPlainAscii(stripControlAndBidiChars(rawBase));
  if (
    scanTextForQuarantine(rawBase, {
      claimId: "bundle",
      field: "out_label",
      allowHashRefExemption: false,
    }) !== null ||
    scanTextForQuarantine(stripped, {
      claimId: "bundle",
      field: "out_label",
      allowHashRefExemption: false,
    }) !== null
  ) {
    return "bundle";
  }
  const cleaned = stripped
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const candidate =
    cleaned.length === 0 || cleaned === "." || cleaned === ".." ? "bundle" : cleaned;
  if (
    scanTextForQuarantine(candidate, {
      claimId: "bundle",
      field: "out_label",
      allowHashRefExemption: false,
    }) !== null
  ) {
    return "bundle";
  }
  return candidate;
}

function assertSafeConfigOption(value: string, field: string, flagName: string): string {
  if (
    value.includes("\0") ||
    value.includes("\n") ||
    value.includes("\r") ||
    hasControlOrBidiChars(value)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: `unsafe_${field}`,
      detail: `${flagName} cannot contain control, bidi, NUL, or newline characters.`,
      fix: `Pass a clean single-line value to ${flagName}.`,
    });
  }
  return value;
}

function resolveAndValidateOutDir(
  rawOut: string,
  realPkgRoot: string,
): { realOut: string; existed: boolean } {
  const trimmed = rawOut.trim();
  if (trimmed.length === 0) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "missing_out",
      detail: "Command bundle requires --out <dir>.",
      fix: "Pass a local output directory path via --out <dir>.",
    });
  }

  if (
    trimmed.includes("\0") ||
    trimmed.includes("\n") ||
    trimmed.includes("\r") ||
    hasControlOrBidiChars(trimmed) ||
    isUncOrDevicePath(trimmed) ||
    isBlockedSystemOrIsolationPath(trimmed)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "bundle refuses UNC, device, system, control, or isolated output paths.",
      fix: "Pass a local non-system output directory outside isolated workspaces to --out.",
    });
  }

  const resolvedOut = path.resolve(trimmed);
  if (
    isUncOrDevicePath(resolvedOut) ||
    isBlockedSystemOrIsolationPath(resolvedOut) ||
    hasForbiddenDotDirSegment(resolvedOut)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail:
        "Output directory cannot point to a forbidden system, isolated, .git, or .brain path.",
      fix: "Pass a dedicated local output directory outside .git/ and .brain/ to --out.",
    });
  }

  let existed = false;
  let realOut: string;
  let leafStat: Stats | null = null;
  try {
    leafStat = lstatSync(resolvedOut);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOTDIR") {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "bundle",
        rule: "path_confinement_violation",
        detail: "Bundle output path traverses a non-directory component.",
        fix: "Pass a valid local output directory path to --out.",
      });
    }
    if (code !== "ENOENT") {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "FS_ERROR",
        claimId: "bundle",
        rule: "fs_inspection_failed",
        detail: "Unable to inspect bundle output directory.",
        fix: "Verify filesystem permissions on the parent directory of --out.",
      });
    }
  }

  if (leafStat !== null) {
    if (leafStat.isSymbolicLink() || !leafStat.isDirectory()) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "bundle",
        rule: "path_confinement_violation",
        detail: "Bundle output target must be a real non-symlink directory.",
        fix: "Pass a non-symlink local directory path to --out.",
      });
    }
    assertNoSymlinkAncestors(resolvedOut);
    try {
      realOut = realpathSync(resolvedOut);
    } catch {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "bundle",
        rule: "path_confinement_violation",
        detail: "Unable to resolve canonical bundle output directory.",
        fix: "Pass a valid local directory path to --out.",
      });
    }
    existed = true;
  } else {
    const missingSegments: string[] = [path.basename(resolvedOut)];
    let cursor = path.dirname(resolvedOut);
    let realAncestor: string | null = null;
    while (true) {
      const ancStat = lstatOrNullSafe(cursor);
      if (ancStat !== null) {
        if (ancStat.isSymbolicLink() && !isVerifiedMacOsRootAlias(cursor)) {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "bundle",
            rule: "path_confinement_violation",
            detail: "Bundle output path traverses a symlinked ancestor directory.",
            fix: "Pass a local output directory without symlinked ancestors to --out.",
          });
        }
        if (!ancStat.isSymbolicLink() && !ancStat.isDirectory()) {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "bundle",
            rule: "path_confinement_violation",
            detail: "Bundle output path traverses a non-directory ancestor.",
            fix: "Pass a local output directory without regular-file ancestors to --out.",
          });
        }
        assertNoSymlinkAncestors(cursor);
        try {
          realAncestor = realpathSync(cursor);
        } catch {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "bundle",
            rule: "path_confinement_violation",
            detail: "Unable to resolve canonical ancestor for bundle output directory.",
            fix: "Pass a valid local output directory path to --out.",
          });
        }
        if (
          isUncOrDevicePath(realAncestor) ||
          isBlockedSystemOrIsolationPath(realAncestor) ||
          hasForbiddenDotDirSegment(realAncestor)
        ) {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "bundle",
            rule: "path_confinement_violation",
            detail:
              "Bundle output ancestor resolves to a forbidden system, isolated, .git, or .brain path.",
            fix: "Pass a dedicated local output directory outside forbidden paths to --out.",
          });
        }
        break;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        break;
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }

    if (realAncestor === null) {
      throw new VeriBrainError({
        exitCode: EXIT_PROVENANCE_VIOLATION,
        code: "PROVENANCE_VIOLATION",
        claimId: "bundle",
        rule: "path_confinement_violation",
        detail: "No valid local ancestor directory exists for --out.",
        fix: "Pass a local directory path on an existing filesystem root to --out.",
      });
    }
    realOut = path.join(realAncestor, ...missingSegments.reverse());
  }

  if (
    isUncOrDevicePath(realOut) ||
    isBlockedSystemOrIsolationPath(realOut) ||
    hasForbiddenDotDirSegment(realOut) ||
    isInsideOrEqualDir(realOut, realPkgRoot) ||
    isInsideOrEqualDir(realPkgRoot, realOut)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail:
        "Bundle output directory cannot equal, contain, or be inside the package root, .git/, .brain/, system, or isolated paths.",
      fix: "Pass a dedicated local directory outside the VeriBrain repository to --out.",
    });
  }

  return { realOut, existed };
}

function validateForceOverwriteTarget(realOut: string, force: boolean): boolean {
  let entries: string[];
  try {
    entries = readdirSync(realOut);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "FS_ERROR",
      claimId: "bundle",
      rule: "fs_inspection_failed",
      detail: "Unable to read existing bundle output directory.",
      fix: "Verify permissions on the --out directory.",
    });
  }
  if (entries.length === 0) {
    return false;
  }

  if (!force) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "bundle_out_not_empty",
      detail: "Output directory already exists and is not empty.",
      fix: "Choose an empty/new directory or pass --force to overwrite an existing VeriBrain bundle.",
    });
  }

  const manifestPath = path.join(realOut, "manifest.sha256.json");
  const st = lstatOrNullSafe(manifestPath);
  if (st === null) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "bundle_force_denied",
      detail: "Refusing --force overwrite: directory lacks a VeriBrain manifest.sha256.json.",
      fix: "Only existing VeriBrain bundle directories can be overwritten with --force.",
    });
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Existing manifest.sha256.json cannot be a symbolic link or non-regular file.",
      fix: "Point --out to a clean local directory.",
    });
  }
  let realManifest: string;
  try {
    realManifest = realpathSync(manifestPath);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Unable to resolve canonical path for existing manifest.sha256.json.",
      fix: "Point --out to a clean local directory.",
    });
  }
  if (
    normalizePathCmp(realManifest) !== normalizePathCmp(manifestPath) ||
    normalizePathCmp(path.dirname(realManifest)) !== normalizePathCmp(realOut)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Existing manifest.sha256.json resolved outside output directory confinement.",
      fix: "Point --out to a clean local directory.",
    });
  }
  if (st.size > MAX_EXISTING_MANIFEST_BYTES) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "bundle_force_denied",
      detail: "Existing manifest.sha256.json exceeds safe size limit for --force verification.",
      fix: "Point --out to a new empty directory.",
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(realManifest, "utf8"));
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "bundle_force_denied",
      detail: "Existing manifest.sha256.json is not valid JSON (refusing --force overwrite).",
      fix: "Point --out to a new empty directory.",
    });
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof (parsed as Record<string, unknown>).veribrain_version !== "string" ||
    ((parsed as Record<string, unknown>).veribrain_version as string).trim().length === 0
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "bundle_force_denied",
      detail:
        "Existing manifest.sha256.json lacks veribrain_version (refusing --force overwrite of non-VeriBrain folder).",
      fix: "Point --out to a new empty directory.",
    });
  }

  return true;
}

function readConfinedRegularFile(
  rootDir: string,
  relPosixPath: string,
  required: boolean,
): Buffer | null {
  const fullPath = path.join(rootDir, ...relPosixPath.split("/"));
  const st = lstatOrNullSafe(fullPath);
  if (st === null) {
    if (required) {
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "BUNDLE_SOURCE_MISSING",
        claimId: "bundle",
        rule: "bundle_source_missing",
        detail: `Required VeriBrain package asset missing: ${relPosixPath}.`,
        fix: "Run `npm run build` in the VeriBrain package root before running veribrain bundle.",
      });
    }
    return null;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: `Package asset ${relPosixPath} must be a regular non-symlink file.`,
      fix: "Reinstall or rebuild VeriBrain cleanly before bundling.",
    });
  }
  let realFile: string;
  try {
    realFile = realpathSync(fullPath);
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: `Unable to resolve canonical path for package asset ${relPosixPath}.`,
      fix: "Reinstall or rebuild VeriBrain cleanly before bundling.",
    });
  }
  if (!isInsideOrEqualDir(realFile, rootDir)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: `Package asset ${relPosixPath} escaped package root confinement.`,
      fix: "Reinstall or rebuild VeriBrain cleanly before bundling.",
    });
  }
  try {
    return readFileSync(realFile);
  } catch (err) {
    wrapBundleFsError(
      err,
      `Unable to read package asset ${relPosixPath}.`,
      "Verify read permissions in the VeriBrain package root before bundling.",
    );
  }
}

function collectDirectoryRegularFiles(
  baseRealDir: string,
  destRelPrefix: string,
  plannedFiles: Map<string, Buffer>,
  skipDirNames: ReadonlySet<string>,
  depth = 0,
): void {
  if (depth > MAX_WALK_DEPTH) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "bundle_walk_depth_exceeded",
      detail: `Bundle directory walk exceeded maximum depth of ${MAX_WALK_DEPTH}.`,
      fix: "Inspect package files for cyclic or deeply nested directories.",
    });
  }

  let entries: string[];
  try {
    entries = readdirSync(baseRealDir).sort(compareAscii);
  } catch (err) {
    wrapBundleFsError(
      err,
      "Unable to list directory contents while collecting bundle payload files.",
      "Verify read permissions in dist/ and node_modules/ before bundling.",
    );
  }

  for (const name of entries) {
    if (
      name === ".env" ||
      name.startsWith(".env.") ||
      name.startsWith(".tmp-") ||
      skipDirNames.has(name)
    ) {
      continue;
    }
    const fullPath = path.join(baseRealDir, name);
    const st = lstatOrNullSafe(fullPath);
    if (st === null || st.isSymbolicLink()) {
      continue;
    }
    const nextRel = destRelPrefix.length > 0 ? `${destRelPrefix}/${name}` : name;
    if (st.isDirectory()) {
      let realChildDir: string;
      try {
        realChildDir = realpathSync(fullPath);
      } catch {
        continue;
      }
      if (!isInsideOrEqualDir(realChildDir, baseRealDir)) {
        continue;
      }
      collectDirectoryRegularFiles(realChildDir, nextRel, plannedFiles, skipDirNames, depth + 1);
    } else if (st.isFile()) {
      // baseRealDir is already canonical (realpathSync) and st.isSymbolicLink() is false,
      // so fullPath is guaranteed confined directly inside baseRealDir without redundant realpathSync.
      if (!isInsideOrEqualDir(fullPath, baseRealDir)) {
        continue;
      }
      if (plannedFiles.size >= MAX_BUNDLE_FILES) {
        throw new VeriBrainError({
          exitCode: EXIT_ERROR,
          code: "CLI_ERROR",
          claimId: "bundle",
          rule: "bundle_file_limit_exceeded",
          detail: `Bundle exceeded maximum limit of ${MAX_BUNDLE_FILES} files.`,
          fix: "Run with --no-deps or prune unnecessary files from node_modules.",
        });
      }
      let fileBuf: Buffer;
      try {
        fileBuf = readFileSync(fullPath);
      } catch (err) {
        wrapBundleFsError(
          err,
          "Unable to read file while collecting bundle payload.",
          "Verify read permissions in dist/ and node_modules/ before bundling.",
        );
      }
      plannedFiles.set(nextRel, fileBuf);
    }
  }
}

function computeDependencyClimbCeiling(realPkgRoot: string): string {
  let ceiling: string | null = null;
  let cursor = realPkgRoot;
  while (true) {
    const base = path.basename(cursor);
    const isNm =
      process.platform === "win32"
        ? base.toLowerCase() === "node_modules"
        : base === "node_modules";
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    if (isNm) {
      ceiling = parent;
    }
    cursor = parent;
  }
  return ceiling ?? realPkgRoot;
}

function resolveDependencyDir(
  pkgName: string,
  fromDir: string,
  fromDestRelPrefix: string,
  realPkgRoot: string,
  climbCeiling: string,
): { realDepDir: string; destRelPrefix: string } | null {
  if (
    pkgName.includes("\0") ||
    pkgName.includes("\n") ||
    pkgName.includes("\r") ||
    hasControlOrBidiChars(pkgName)
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Production dependency name contains unsafe control or bidi characters.",
      fix: "Inspect package.json dependencies before bundling.",
    });
  }
  const pkgSegments = pkgName.split("/");
  if (
    pkgSegments.length === 0 ||
    pkgSegments.length > 2 ||
    pkgSegments.some((s) => s.length === 0 || s === "." || s === ".." || s.includes("\\")) ||
    (pkgSegments.length === 2 && !pkgSegments[0]?.startsWith("@"))
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Production dependency name contains invalid path traversal segments.",
      fix: "Inspect package.json dependencies before bundling.",
    });
  }

  const rootNodeModules = path.join(realPkgRoot, "node_modules");
  let cursor = fromDir;
  while (isInsideOrEqualDir(cursor, climbCeiling)) {
    const nmDir = path.join(cursor, "node_modules");
    const nmStat = lstatOrNullSafe(nmDir);
    if (nmStat !== null) {
      if (nmStat.isSymbolicLink() || !nmStat.isDirectory()) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "bundle",
          rule: "path_confinement_violation",
          detail:
            "Production dependency node_modules directory cannot be a symlink or non-directory.",
          fix: "Reinstall dependencies with `npm ci` before bundling.",
        });
      }
      let realNmDir: string;
      try {
        realNmDir = realpathSync(nmDir);
      } catch {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "bundle",
          rule: "path_confinement_violation",
          detail: "Unable to resolve canonical node_modules directory.",
          fix: "Reinstall dependencies with `npm ci` before bundling.",
        });
      }
      if (
        !isInsideOrEqualDir(realNmDir, cursor) ||
        isUncOrDevicePath(realNmDir) ||
        isBlockedSystemOrIsolationPath(realNmDir)
      ) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "bundle",
          rule: "path_confinement_violation",
          detail: "Production dependency node_modules directory escaped confinement.",
          fix: "Reinstall dependencies with `npm ci` before bundling.",
        });
      }

      let scopePresent = true;
      if (pkgSegments.length === 2) {
        const scopeDir = path.join(realNmDir, pkgSegments[0] as string);
        const scopeStat = lstatOrNullSafe(scopeDir);
        if (scopeStat === null) {
          scopePresent = false;
        } else if (scopeStat.isSymbolicLink() || !scopeStat.isDirectory()) {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "bundle",
            rule: "path_confinement_violation",
            detail: "Scoped production dependency directory cannot be a symlink or non-directory.",
            fix: "Reinstall dependencies with `npm ci` before bundling.",
          });
        }
      }

      if (scopePresent) {
        const candidate = path.join(realNmDir, ...pkgSegments);
        const candStat = lstatOrNullSafe(candidate);
        if (candStat !== null) {
          let realDepDir: string;
          try {
            realDepDir = realpathSync(candidate);
          } catch {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "bundle",
              rule: "path_confinement_violation",
              detail: "Unable to resolve canonical path for production dependency.",
              fix: "Reinstall dependencies with `npm ci` without broken symlinks.",
            });
          }
          let realDepStat: Stats;
          try {
            realDepStat = lstatSync(realDepDir);
          } catch {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "bundle",
              rule: "path_confinement_violation",
              detail: "Unable to inspect resolved production dependency directory.",
              fix: "Reinstall dependencies with `npm ci` before bundling.",
            });
          }
          if (
            !realDepStat.isDirectory() ||
            !isInsideOrEqualDir(realDepDir, realNmDir) ||
            normalizePathCmp(realDepDir) === normalizePathCmp(realNmDir) ||
            isUncOrDevicePath(realDepDir) ||
            isBlockedSystemOrIsolationPath(realDepDir)
          ) {
            throw new VeriBrainError({
              exitCode: EXIT_PROVENANCE_VIOLATION,
              code: "PROVENANCE_VIOLATION",
              claimId: "bundle",
              rule: "path_confinement_violation",
              detail: "Production dependency resolved outside node_modules confinement.",
              fix: "Reinstall dependencies with `npm ci` without symlinks escaping node_modules.",
            });
          }

          const pkgJsonPath = path.join(realDepDir, "package.json");
          const pkgStat = lstatOrNullSafe(pkgJsonPath);
          if (pkgStat !== null) {
            if (pkgStat.isSymbolicLink() || !pkgStat.isFile()) {
              throw new VeriBrainError({
                exitCode: EXIT_PROVENANCE_VIOLATION,
                code: "PROVENANCE_VIOLATION",
                claimId: "bundle",
                rule: "path_confinement_violation",
                detail: "Production dependency package.json must be a regular non-symlink file.",
                fix: "Reinstall dependencies with `npm ci` before bundling.",
              });
            }

            let destRelPrefix: string;
            if (isInsideOrEqualDir(realDepDir, rootNodeModules)) {
              const relFromNm = toPosixPath(path.relative(rootNodeModules, realDepDir));
              destRelPrefix = `node_modules/${relFromNm}`;
            } else {
              let nestedUnderFrom = false;
              if (fromDir !== realPkgRoot && fromDestRelPrefix.length > 0) {
                const fromNmDir = path.join(fromDir, "node_modules");
                const fromNmStat = lstatOrNullSafe(fromNmDir);
                if (
                  fromNmStat !== null &&
                  !fromNmStat.isSymbolicLink() &&
                  fromNmStat.isDirectory()
                ) {
                  try {
                    const realFromNmDir = realpathSync(fromNmDir);
                    if (isInsideOrEqualDir(realDepDir, realFromNmDir)) {
                      nestedUnderFrom = true;
                    }
                  } catch {
                    // Fall through to hoisted placement.
                  }
                }
              }
              destRelPrefix = nestedUnderFrom
                ? `${fromDestRelPrefix}/node_modules/${pkgName}`
                : `node_modules/${pkgName}`;
            }
            return { realDepDir, destRelPrefix };
          }
        }
      }
    }

    if (normalizePathCmp(cursor) === normalizePathCmp(climbCeiling)) {
      break;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return null;
}

function collectProductionDependencies(
  realPkgRoot: string,
  rootPkgJson: Record<string, unknown>,
  plannedFiles: Map<string, Buffer>,
): void {
  interface QueueItem {
    pkgName: string;
    fromDir: string;
    fromDestRelPrefix: string;
    optional: boolean;
  }
  const queue: QueueItem[] = [];
  const enqueueDeps = (
    pkgObj: Record<string, unknown>,
    fromDir: string,
    fromDestRelPrefix: string,
  ): void => {
    const deps = pkgObj.dependencies;
    if (deps !== null && typeof deps === "object" && !Array.isArray(deps)) {
      for (const name of Object.keys(deps as Record<string, unknown>).sort(compareAscii)) {
        queue.push({ pkgName: name, fromDir, fromDestRelPrefix, optional: false });
      }
    }
    const optDeps = pkgObj.optionalDependencies;
    if (optDeps !== null && typeof optDeps === "object" && !Array.isArray(optDeps)) {
      for (const name of Object.keys(optDeps as Record<string, unknown>).sort(compareAscii)) {
        queue.push({ pkgName: name, fromDir, fromDestRelPrefix, optional: true });
      }
    }
  };

  const climbCeiling = computeDependencyClimbCeiling(realPkgRoot);
  enqueueDeps(rootPkgJson, realPkgRoot, "");

  const visitedRealDirs = new Set<string>();
  const destToRealDir = new Map<string, string>();
  const depSkipDirs = new Set([".bin", ".git", ".brain", "node_modules"]);

  while (queue.length > 0) {
    const item = queue.shift() as QueueItem;
    const resolved = resolveDependencyDir(
      item.pkgName,
      item.fromDir,
      item.fromDestRelPrefix,
      realPkgRoot,
      climbCeiling,
    );
    if (resolved === null) {
      if (item.optional) {
        continue;
      }
      const safePkgName = toPlainAscii(stripControlAndBidiChars(item.pkgName)).slice(0, 64);
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "BUNDLE_MISSING_DEPENDENCY",
        claimId: "bundle",
        rule: "bundle_missing_dependency",
        detail: `Required production dependency "${safePkgName}" not found in node_modules.`,
        fix: "Run `npm ci` in the VeriBrain package root or pass --no-deps.",
      });
    }

    const dirKey = normalizePathCmp(resolved.realDepDir);
    const destKey =
      process.platform === "win32" ? resolved.destRelPrefix.toLowerCase() : resolved.destRelPrefix;
    const existingRealDir = destToRealDir.get(destKey);
    if (existingRealDir !== undefined && existingRealDir !== dirKey) {
      const safePkgName = toPlainAscii(stripControlAndBidiChars(item.pkgName)).slice(0, 64);
      throw new VeriBrainError({
        exitCode: EXIT_ERROR,
        code: "BUNDLE_DEP_COLLISION",
        claimId: "bundle",
        rule: "bundle_dep_collision",
        detail: `Production dependency "${safePkgName}" resolved to conflicting versions for the same bundle destination.`,
        fix: "Reinstall with a clean lockfile (`npm ci`) or export with --no-deps.",
      });
    }
    destToRealDir.set(destKey, dirKey);

    if (visitedRealDirs.has(dirKey)) {
      continue;
    }
    visitedRealDirs.add(dirKey);

    collectDirectoryRegularFiles(
      resolved.realDepDir,
      resolved.destRelPrefix,
      plannedFiles,
      depSkipDirs,
      0,
    );

    const depPkgBuf = readConfinedRegularFile(resolved.realDepDir, "package.json", false);
    if (depPkgBuf !== null && depPkgBuf.byteLength <= MAX_PKG_JSON_BYTES) {
      try {
        const parsedDep = JSON.parse(depPkgBuf.toString("utf8")) as unknown;
        if (parsedDep !== null && typeof parsedDep === "object" && !Array.isArray(parsedDep)) {
          enqueueDeps(
            parsedDep as Record<string, unknown>,
            resolved.realDepDir,
            resolved.destRelPrefix,
          );
        }
      } catch {
        // Ignore malformed transitive package.json metadata after copying files.
      }
    }
  }
}

function generateClientConfigs(params: {
  client: BundleClientTarget;
  nodePath: string;
  targetDir: string;
  brainDir: string;
  repoRoot: string;
}): Array<{ relPath: string; content: string }> {
  const normalizedTarget =
    params.targetDir.replace(/\\/g, "/").replace(/\/+$/, "") || "<BUNDLE_DIR>";
  const cliEntry = `${normalizedTarget}/dist/cli.js`;
  const mcpArgs = [cliEntry, "mcp", "--brain-dir", params.brainDir, "--repo-root", params.repoRoot];

  const jsonPayload = `${JSON.stringify(
    {
      mcpServers: {
        veribrain: {
          command: params.nodePath,
          args: mcpArgs,
        },
      },
    },
    null,
    2,
  )}\n`;

  const tomlArgs = mcpArgs.map((arg) => `"${escapeTomlString(arg)}"`).join(", ");
  const tomlPayload = [
    "[mcp_servers.veribrain]",
    `command = "${escapeTomlString(params.nodePath)}"`,
    `args = [${tomlArgs}]`,
    "",
  ].join("\n");

  const targets: ReadonlyArray<"antigravity" | "claude-code" | "cursor" | "codex"> =
    params.client === "all" ? ["antigravity", "claude-code", "cursor", "codex"] : [params.client];

  const generated: Array<{ relPath: string; content: string }> = [];
  for (const target of targets) {
    if (target === "antigravity") {
      generated.push({ relPath: "configs/antigravity.mcp_config.json", content: jsonPayload });
    } else if (target === "claude-code") {
      generated.push({ relPath: "configs/claude-code.mcp.json", content: jsonPayload });
    } else if (target === "cursor") {
      generated.push({ relPath: "configs/cursor.mcp.json", content: jsonPayload });
    } else {
      generated.push({ relPath: "configs/codex.config.toml", content: tomlPayload });
    }
  }
  return generated;
}

function formatGuideLine(line: string, maxCols: number): string {
  const indentMatch = /^( *)/.exec(line);
  const indent = indentMatch?.[1] ?? "";
  const rest = line.slice(indent.length);
  const asciiRest = rest.length === 0 ? "" : toPlainAscii(rest);
  const combined = `${indent}${asciiRest}`.trimEnd();
  if (combined.length <= maxCols) {
    return combined;
  }
  if (maxCols <= 3) {
    return combined.slice(0, Math.max(0, maxCols));
  }
  return `${combined.slice(0, maxCols - 3)}...`;
}

function buildOfflineSetupGuide(params: {
  version: string;
  includesDeps: boolean;
  configs: readonly string[];
}): string {
  const depsNote = params.includesDeps
    ? "Production node_modules/ are bundled (zero npm or GitHub access required)."
    : "Exported with --no-deps (supply compatible node_modules/ on target host).";
  const configList = params.configs.map((c) => `  - ${c}`);
  const lines = [
    `VeriBrain v${params.version} - Offline Workstation Setup Guide`,
    "============================================================",
    "",
    depsNote,
    "",
    "1. Node.js 24 LTS (No Admin Rights Required)",
    "   Download the official Node.js 24 LTS Portable .zip on an authorized host",
    "   and extract it into a user-writable folder (e.g., C:/Tools/node-v24).",
    "",
    "2. Verify Bundle Checksums & CLI",
    "   Inspect manifest.sha256.json and run from this extracted bundle folder:",
    "     node dist/cli.js --version",
    `   Expected output: veribrain ${params.version}`,
    "",
    "3. Configure Your MCP Client (7 Read-Only/Tier-3 Tools)",
    "   Copy the matching config from configs/ into your client config file:",
    ...configList,
    "   Replace <BUNDLE_DIR> (if present) with this extracted folder path.",
    "",
    "4. Initialize & Check Any Local Repository",
    '   node <BUNDLE_DIR>/dist/cli.js init --signed-by "<Your Name>"',
    "   node <BUNDLE_DIR>/dist/cli.js doctor",
  ];
  return `${lines.map((line) => formatGuideLine(line, MAX_TEXT_COLS)).join("\n")}\n`;
}

function atomicWriteManifest(realOut: string, content: string, outLabel: string): void {
  const finalPath = path.join(realOut, "manifest.sha256.json");
  const tmpPath = path.join(
    realOut,
    `.tmp-vb-manifest-${process.pid}-${randomBytes(6).toString("hex")}`,
  );
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", flag: "wx" });
    renameSync(tmpPath, finalPath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup.
    }
    wrapBundleFsError(
      err,
      `Unable to write bundle manifest in "${outLabel}".`,
      "Verify write permissions and free disk space on the --out directory.",
    );
  }
}

export function formatBundleText(result: BundleResult): string {
  const mode = result.dry_run ? "dry-run" : "exported";
  const depsTag = result.includes_deps ? "with prod deps" : "no-deps";
  const configsLine =
    result.configs_generated.length === 1
      ? `Config: ${result.configs_generated[0]}`
      : `Configs: ${result.configs_generated.length} files in configs/ (${result.client === "all" ? "antigravity, claude-code, cursor, codex" : result.client})`;
  const lines: string[] = [
    truncateAscii(`VeriBrain Bundle v${result.veribrain_version} (${mode})`, MAX_TEXT_COLS),
    truncateAscii(
      `Target: ${result.out_label} | client=${result.client} | ${depsTag}`,
      MAX_TEXT_COLS,
    ),
    truncateAscii(
      `Files: ${result.file_count} (${result.total_bytes} B) | manifest=${result.manifest_sha256.slice(0, 12)}`,
      MAX_TEXT_COLS,
    ),
    truncateAscii(configsLine, MAX_TEXT_COLS),
  ];
  if (result.dry_run) {
    lines.push(
      truncateAscii(
        "Dry run: zero files written. Re-run without --dry-run to export.",
        MAX_TEXT_COLS,
      ),
    );
  } else {
    lines.push(
      truncateAscii(
        "Next: transfer folder + verify manifest.sha256.json & OFFLINE-SETUP.txt.",
        MAX_TEXT_COLS,
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}

export function bundleVeriBrain(options: BundleOptions): BundleResult {
  const envVars = options.envVars ?? process.env;

  // 1. Human-only gate FIRST (Exit 4 in agent mode)
  if (isAgentEnvironment(envVars)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "agent_bundle_denied",
      detail: "Agents cannot export offline workstation bundles via veribrain bundle.",
      fix: "Ask a human owner to run veribrain bundle outside agent mode.",
    });
  }

  // 2. Quarantine-scan ALL raw string inputs BEFORE missing-flag, enum, or confinement checks (Exit 2 wins!)
  const pathOptionFields: ReadonlyArray<[string | undefined, string]> = [
    [options.out, "out"],
    [options.nodePath, "node_path"],
    [options.targetDir, "target_dir"],
    [options.brainDir, "brain_dir"],
    [options.repoRoot, "repo_root"],
    [options.packageRoot, "package_root"],
  ];
  for (const [rawVal, field] of pathOptionFields) {
    if (rawVal !== undefined) {
      assertPathOptionQuarantineClean(String(rawVal), {
        claimId: "bundle",
        field,
        allowHashRefExemption: false,
      });
    }
  }
  const enumOptionFields: ReadonlyArray<[string | undefined, string]> = [
    [options.client, "client"],
    [options.format, "format"],
  ];
  for (const [rawVal, field] of enumOptionFields) {
    if (rawVal !== undefined) {
      assertQuarantineClean(String(rawVal), {
        claimId: "bundle",
        field,
        allowHashRefExemption: false,
      });
    }
  }

  // 3. Validate enums & clean option values
  const clientRaw = String(options.client ?? "all")
    .trim()
    .toLowerCase();
  if (!isValidBundleClient(clientRaw)) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "invalid_bundle_client",
      detail: "--client must be antigravity, claude-code, cursor, codex, or all.",
      fix: "Pass --client antigravity|claude-code|cursor|codex|all.",
    });
  }
  const client: BundleClientTarget = clientRaw;

  const formatRaw = String(options.format ?? "text")
    .trim()
    .toLowerCase();
  if (!isValidBundleFormat(formatRaw)) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "CLI_ERROR",
      claimId: "bundle",
      rule: "invalid_format",
      detail: "--format must be text or json.",
      fix: "Pass --format text|json.",
    });
  }

  const nodePath = assertSafeConfigOption(
    (options.nodePath ?? "node").trim() || "node",
    "node_path",
    "--node-path",
  );
  const targetDir = assertSafeConfigOption(
    (options.targetDir ?? "<BUNDLE_DIR>").trim() || "<BUNDLE_DIR>",
    "target_dir",
    "--target-dir",
  );
  const brainDirArg = assertSafeConfigOption(
    (options.brainDir ?? ".brain").trim() || ".brain",
    "brain_dir",
    "--brain-dir",
  );
  const repoRootArg = assertSafeConfigOption(
    (options.repoRoot ?? ".").trim() || ".",
    "repo_root",
    "--repo-root",
  );

  // 4. Locate & verify VeriBrain package root
  const realPkgRoot = resolveAndValidatePackageRoot(options.packageRoot);

  const pkgJsonBuf = readConfinedRegularFile(realPkgRoot, "package.json", true);
  readConfinedRegularFile(realPkgRoot, "dist/cli.js", true);
  if (pkgJsonBuf === null || pkgJsonBuf.byteLength > MAX_PKG_JSON_BYTES) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "BUNDLE_SOURCE_MISSING",
      claimId: "bundle",
      rule: "invalid_package_json",
      detail: "VeriBrain package.json is missing or exceeds safe size limit.",
      fix: "Reinstall VeriBrain cleanly before bundling.",
    });
  }

  let parsedPkg: unknown;
  try {
    parsedPkg = JSON.parse(pkgJsonBuf.toString("utf8"));
  } catch {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "BUNDLE_SOURCE_MISSING",
      claimId: "bundle",
      rule: "invalid_package_json",
      detail: "VeriBrain package.json is not valid JSON.",
      fix: "Reinstall VeriBrain cleanly before bundling.",
    });
  }
  if (
    parsedPkg === null ||
    typeof parsedPkg !== "object" ||
    Array.isArray(parsedPkg) ||
    typeof (parsedPkg as Record<string, unknown>).version !== "string"
  ) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "BUNDLE_SOURCE_MISSING",
      claimId: "bundle",
      rule: "invalid_package_json",
      detail: "VeriBrain package.json is missing a valid version field.",
      fix: "Reinstall VeriBrain cleanly before bundling.",
    });
  }
  const pkgObj = parsedPkg as Record<string, unknown>;
  const veribrainVersion = (pkgObj.version as string).trim();

  // 5. Strict --out confinement & safe --force validation
  const { realOut, existed } = resolveAndValidateOutDir(options.out ?? "", realPkgRoot);
  const needsCleanOverwrite = existed
    ? validateForceOverwriteTarget(realOut, Boolean(options.force))
    : false;
  const dryRun = Boolean(options.dryRun);
  const includesDeps = !options.noDeps;

  // 6. Collect payload files purely in memory (regular non-symlink files only; zero .brain/.git/src/tests)
  const plannedFiles = new Map<string, Buffer>();
  plannedFiles.set("package.json", pkgJsonBuf);

  const licenseBuf = readConfinedRegularFile(realPkgRoot, "LICENSE", true);
  if (licenseBuf !== null) plannedFiles.set("LICENSE", licenseBuf);

  const readmeBuf = readConfinedRegularFile(realPkgRoot, "README.md", true);
  if (readmeBuf !== null) plannedFiles.set("README.md", readmeBuf);

  const changelogBuf = readConfinedRegularFile(realPkgRoot, "CHANGELOG.md", false);
  if (changelogBuf !== null) plannedFiles.set("CHANGELOG.md", changelogBuf);

  const distDir = path.join(realPkgRoot, "dist");
  const distStat = lstatOrNullSafe(distDir);
  if (distStat === null || distStat.isSymbolicLink() || !distStat.isDirectory()) {
    throw new VeriBrainError({
      exitCode: EXIT_ERROR,
      code: "BUNDLE_SOURCE_MISSING",
      claimId: "bundle",
      rule: "bundle_source_missing",
      detail: "Built dist/ directory not found in VeriBrain package root.",
      fix: "Run `npm run build` before running veribrain bundle.",
    });
  }
  let realDistDir: string;
  try {
    realDistDir = realpathSync(distDir);
  } catch (err) {
    wrapBundleFsError(
      err,
      "Unable to resolve package dist/ directory.",
      "Run `npm run build` and verify permissions on dist/.",
    );
  }
  if (!isInsideOrEqualDir(realDistDir, realPkgRoot)) {
    throw new VeriBrainError({
      exitCode: EXIT_PROVENANCE_VIOLATION,
      code: "PROVENANCE_VIOLATION",
      claimId: "bundle",
      rule: "path_confinement_violation",
      detail: "Package dist/ directory resolved outside package root.",
      fix: "Rebuild VeriBrain cleanly before bundling.",
    });
  }
  collectDirectoryRegularFiles(realDistDir, "dist", plannedFiles, FORBIDDEN_ROOT_DIRS, 0);

  if (includesDeps) {
    collectProductionDependencies(realPkgRoot, pkgObj, plannedFiles);
  }

  // 7. Generate client configs & OFFLINE-SETUP.txt (quarantine-scrubbed fail-closed!)
  const normalizedTarget = targetDir.replace(/\\/g, "/").replace(/\/+$/, "") || "<BUNDLE_DIR>";
  const cliEntry = `${normalizedTarget}/dist/cli.js`;
  const validatedConfigValues = [nodePath, cliEntry, brainDirArg, repoRootArg];
  const allowedConfigPathTokens = new Set<string>();
  const entropyTokenRe = /[0-9A-Za-z+/=._:@&-]{32,}/g;
  for (const val of validatedConfigValues) {
    assertPathOptionQuarantineClean(val, {
      claimId: "bundle",
      field: "config",
      allowHashRefExemption: false,
    });
    for (const renderedForm of [val, JSON.stringify(val), escapeTomlString(val)]) {
      entropyTokenRe.lastIndex = 0;
      let match = entropyTokenRe.exec(renderedForm);
      while (match !== null) {
        const trimmedToken = match[0].replace(/^[.:@&-]+/, "").replace(/[.:@&-]+$/, "");
        if (trimmedToken.length >= 32) {
          allowedConfigPathTokens.add(trimmedToken.toLowerCase());
        }
        match = entropyTokenRe.exec(renderedForm);
      }
    }
  }

  const generatedConfigs = generateClientConfigs({
    client,
    nodePath,
    targetDir,
    brainDir: brainDirArg,
    repoRoot: repoRootArg,
  });
  const configsGeneratedPaths: string[] = [];
  for (const cfg of generatedConfigs) {
    assertQuarantineClean(cfg.content, {
      claimId: "bundle",
      field: "config",
      allowHashRefExemption: false,
      allowlistedHashTokens: allowedConfigPathTokens,
    });
    plannedFiles.set(cfg.relPath, Buffer.from(cfg.content, "utf8"));
    configsGeneratedPaths.push(cfg.relPath);
  }
  configsGeneratedPaths.sort(compareAscii);

  const setupGuide = buildOfflineSetupGuide({
    version: veribrainVersion,
    includesDeps,
    configs: configsGeneratedPaths,
  });
  assertQuarantineClean(setupGuide, {
    claimId: "bundle",
    field: "setup_guide",
    allowHashRefExemption: false,
  });
  plannedFiles.set("OFFLINE-SETUP.txt", Buffer.from(setupGuide, "utf8"));

  // 8. Build deterministic canonical manifest.sha256.json (zero timestamps, zero raw host paths)
  const sortedPaths = [...plannedFiles.keys()].sort(compareAscii);
  const manifestFiles: BundleManifestEntry[] = [];
  let totalBytes = 0;
  for (const relPath of sortedPaths) {
    const buf = plannedFiles.get(relPath) as Buffer;
    totalBytes += buf.byteLength;
    manifestFiles.push({
      path: relPath,
      bytes: buf.byteLength,
      sha256: sha256Hex(buf),
    });
  }

  const manifest: BundleManifest = {
    schema_version: "1.0",
    veribrain_version: veribrainVersion,
    includes_deps: includesDeps,
    file_count: manifestFiles.length,
    total_bytes: totalBytes,
    files: manifestFiles,
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestSha256 = sha256Hex(Buffer.from(manifestJson, "utf8"));

  const outLabel = sanitizeOutLabel(realOut);
  const result: BundleResult = {
    ok: true,
    dry_run: dryRun,
    out_label: outLabel,
    veribrain_version: veribrainVersion,
    client,
    includes_deps: includesDeps,
    file_count: manifest.file_count,
    total_bytes: manifest.total_bytes,
    configs_generated: configsGeneratedPaths,
    manifest_path: "manifest.sha256.json",
    manifest_sha256: manifestSha256,
    manifest,
  };

  // Quarantine-scrub text & JSON representations fail-closed (allowlisting only our computed SHA-256 digests)
  const textRendered = formatBundleText(result);
  assertQuarantineClean(textRendered, {
    claimId: "bundle",
    allowHashRefExemption: false,
  });
  const allowedDigests = new Set<string>([manifestSha256, ...manifestFiles.map((f) => f.sha256)]);
  assertQuarantineClean(
    JSON.stringify({
      ok: result.ok,
      dry_run: result.dry_run,
      out_label: result.out_label,
      veribrain_version: result.veribrain_version,
      client: result.client,
      includes_deps: result.includes_deps,
      file_count: result.file_count,
      total_bytes: result.total_bytes,
      configs_generated: result.configs_generated,
      manifest_path: result.manifest_path,
      manifest_sha256: result.manifest_sha256,
    }),
    {
      claimId: "bundle",
      allowHashRefExemption: false,
      allowlistedHashTokens: allowedDigests,
    },
  );

  // 9. Write bundle to disk (skipped completely on --dry-run)
  if (!dryRun) {
    try {
      if (existed && needsCleanOverwrite) {
        for (const child of readdirSync(realOut)) {
          const childPath = path.join(realOut, child);
          if (!isInsideOrEqualDir(childPath, realOut)) {
            continue;
          }
          const childStat = lstatOrNullSafe(childPath);
          if (childStat?.isSymbolicLink()) {
            unlinkSync(childPath);
          } else {
            rmSync(childPath, { recursive: true, force: true });
          }
        }
      } else if (!existed) {
        mkdirSync(realOut, { recursive: true });
      }

      const finalRealOut = realpathSync(realOut);
      if (
        isUncOrDevicePath(finalRealOut) ||
        isBlockedSystemOrIsolationPath(finalRealOut) ||
        hasForbiddenDotDirSegment(finalRealOut)
      ) {
        throw new VeriBrainError({
          exitCode: EXIT_PROVENANCE_VIOLATION,
          code: "PROVENANCE_VIOLATION",
          claimId: "bundle",
          rule: "path_confinement_violation",
          detail: "Bundle output directory failed post-creation confinement check.",
          fix: "Pass a dedicated local output directory to --out.",
        });
      }

      const createdDirs = new Set<string>([normalizePathCmp(finalRealOut)]);
      for (const relPath of sortedPaths) {
        const buf = plannedFiles.get(relPath) as Buffer;
        const destPath = path.join(finalRealOut, ...relPath.split("/"));
        if (!isInsideOrEqualDir(destPath, finalRealOut)) {
          throw new VeriBrainError({
            exitCode: EXIT_PROVENANCE_VIOLATION,
            code: "PROVENANCE_VIOLATION",
            claimId: "bundle",
            rule: "path_confinement_violation",
            detail: "Bundle payload file escaped output directory confinement.",
            fix: "Inspect package files before bundling.",
          });
        }
        const parentDir = path.dirname(destPath);
        const parentKey = normalizePathCmp(parentDir);
        if (!createdDirs.has(parentKey)) {
          mkdirSync(parentDir, { recursive: true });
          createdDirs.add(parentKey);
        }
        writeFileSync(destPath, buf);
      }

      // Write manifest.sha256.json atomically last so incomplete writes never look like a valid bundle
      atomicWriteManifest(finalRealOut, manifestJson, outLabel);
    } catch (err) {
      wrapBundleFsError(
        err,
        `Unable to write bundle output to "${outLabel}".`,
        "Verify write permissions and free disk space for the --out directory.",
      );
    }
  }

  return result;
}
