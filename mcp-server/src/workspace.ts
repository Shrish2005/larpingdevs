import * as fs from 'fs';
import * as path from 'path';

const EXCLUDE_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'build']);
const MAX_FILE_BYTES = 200_000;
const MAX_LAYOUT_ENTRIES = 2000;
const MAX_SEARCH_MATCHES = 40;

export interface LayoutEntry {
  path: string;
  type: 'file' | 'dir';
}

/** Resolves a workspace-relative path, guaranteeing the result stays under `root`. */
export function resolveInWorkspace(root: string, relativePath: string): string {
  const normalized = relativePath.replace(/^\.?\/+/, '');
  const resolved = path.resolve(root, normalized);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new Error(`Path "${relativePath}" escapes the workspace root.`);
  }
  return resolved;
}

/** Walks the workspace and returns a flat, capped list of files/dirs (excluding EXCLUDE_DIRS). */
export function getLayout(root: string): LayoutEntry[] {
  const entries: LayoutEntry[] = [];

  function walk(dir: string): void {
    if (entries.length >= MAX_LAYOUT_ENTRIES) {
      return;
    }
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const dirent of dirents) {
      if (entries.length >= MAX_LAYOUT_ENTRIES) {
        return;
      }
      if (dirent.isDirectory() && EXCLUDE_DIRS.has(dirent.name)) {
        continue;
      }
      const fullPath = path.join(dir, dirent.name);
      const relativePath = path.relative(root, fullPath).split(path.sep).join('/');
      if (dirent.isDirectory()) {
        entries.push({ path: relativePath, type: 'dir' });
        walk(fullPath);
      } else if (dirent.isFile()) {
        entries.push({ path: relativePath, type: 'file' });
      }
    }
  }

  walk(root);
  return entries;
}

/** Reads a file's contents, capped at MAX_FILE_BYTES. Throws if the file doesn't exist. */
export function readWorkspaceFile(root: string, relativePath: string): string {
  const fullPath = resolveInWorkspace(root, relativePath);
  const stat = fs.statSync(fullPath);
  if (!stat.isFile()) {
    throw new Error(`"${relativePath}" is not a file.`);
  }
  if (stat.size > MAX_FILE_BYTES) {
    return `File "${relativePath}" is ${stat.size} bytes, too large to read in full (limit ${MAX_FILE_BYTES}).`;
  }
  return fs.readFileSync(fullPath, 'utf8');
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

/** Literal/regex substring search across workspace text files, capped at MAX_SEARCH_MATCHES. */
export function searchWorkspace(root: string, query: string): SearchMatch[] {
  let regex: RegExp;
  try {
    regex = new RegExp(query, 'i');
  } catch {
    regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }

  const matches: SearchMatch[] = [];
  for (const entry of getLayout(root)) {
    if (matches.length >= MAX_SEARCH_MATCHES) {
      break;
    }
    if (entry.type !== 'file') {
      continue;
    }
    const fullPath = path.join(root, entry.path);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.size > MAX_FILE_BYTES) {
      continue;
    }
    let text: string;
    try {
      text = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length && matches.length < MAX_SEARCH_MATCHES; i++) {
      if (regex.test(lines[i])) {
        matches.push({ path: entry.path, line: i + 1, text: lines[i].trim().slice(0, 200) });
      }
    }
  }
  return matches;
}
