/**
 * Custom component files on disk (Node): build a manifest's `assets` section from a folder, and read a file of
 * that folder safely for `GET /sonara/v1/assets/<path>`.
 */

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import { ASSET_BASE_URL, ASSET_PATH, ASSET_TYPES, MAX_ASSETS_TOTAL, MAX_ASSET_BYTES, MAX_ASSET_FILES, assetType, type Assets } from "./manifest.js";

const MB = 1024 * 1024;
const inside = (root: string, target: string): boolean => target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);

/** Every file under `folder` as `[relative posix path, absolute path]`; symbolic links to folders aren't followed. */
function walk(root: string, folder = ""): [string, string][] {
  const out: [string, string][] = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    const relative = folder ? `${folder}/${entry.name}` : entry.name;
    const absolute = join(root, folder, entry.name);
    if (entry.isDirectory()) out.push(...walk(root, relative));
    else if (entry.isFile() || (entry.isSymbolicLink() && statSync(absolute, { throwIfNoEntry: false })?.isFile())) out.push([relative, absolute]);
  }
  return out;
}

/**
 * The manifest's `assets` section for every file in `folder`: `{ base_url?, files: [{ path, sha256 }] }`.
 *
 * Without `baseUrl`, Sonara downloads the files from the module (`new Module(id, { assetsDir: folder })` serves
 * them). Throws for files Sonara would refuse: other types, names it doesn't accept, files outside the folder
 * (links), more than 30 files, files over 2 MB or more than 5 MB together.
 */
export function assetsFromFolder(folder: string, options: { baseUrl?: string } = {}): Assets {
  let root: string;
  try {
    root = realpathSync(resolve(folder));
    if (!statSync(root).isDirectory()) throw new Error("not a folder");
  } catch {
    throw new Error(`${folder}: not a folder`);
  }
  const found = walk(root).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const problems: string[] = [];
  const files: Assets["files"] = [];
  let total = 0;
  for (const [path, file] of found) {
    const size = statSync(file).size;
    if (!inside(root, realpathSync(file))) problems.push(`${path}: points outside the folder`);
    else if (!ASSET_PATH.test(path)) problems.push(`${path}: use letters, digits, _ . - and up to four folders`);
    else if (!assetType(path)) problems.push(`${path}: file type not allowed (one of ${Object.keys(ASSET_TYPES).join(" ")})`);
    else if (size > MAX_ASSET_BYTES) problems.push(`${path}: larger than ${MAX_ASSET_BYTES / MB} MB`);
    else {
      total += size;
      files.push({ path, sha256: createHash("sha256").update(readFileSync(file)).digest("hex") });
    }
  }
  if (files.length > MAX_ASSET_FILES) problems.push(`more than ${MAX_ASSET_FILES} files`);
  if (total > MAX_ASSETS_TOTAL) problems.push(`larger than ${MAX_ASSETS_TOTAL / MB} MB together`);
  if (!found.length) problems.push(`${folder}: no files`);
  let baseUrl = options.baseUrl;
  if (baseUrl !== undefined) {
    baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    if (!ASSET_BASE_URL.test(baseUrl)) problems.push("base_url: an https:// address");
  }
  if (problems.length) throw new Error(problems.join("; "));
  return baseUrl ? { base_url: baseUrl, files } : { files };
}

/**
 * A file of `folder` and its content type, or null: for names Sonara never asks for (other types, `..`,
 * backslashes, absolute paths), missing files, and links that lead out of the folder.
 */
export async function readAsset(folder: string, path: string): Promise<{ body: Uint8Array; contentType: string } | null> {
  const contentType = assetType(path);
  if (!contentType || !ASSET_PATH.test(path)) return null;
  try {
    const root = await realpath(resolve(folder));
    const target = await realpath(join(root, path)); // follows links: one out of the folder ends up outside root
    if (!inside(root, target) || !(await stat(target)).isFile()) return null;
    return { body: new Uint8Array(await readFile(target)), contentType };
  } catch {
    return null;
  }
}
