/**
 * Heuristic, regex-based symbol/import extraction — not a language server. Good enough
 * to tell a planner "what's in this file" without a per-language parser dependency.
 * Swap in a real parser (e.g. tree-sitter) here later without touching callers.
 */

export interface Symbol {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'const';
  line: number;
}

const JS_TS_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);
const PYTHON_EXTENSIONS = new Set(['.py']);

const JS_TS_SYMBOL_PATTERNS: Array<{ re: RegExp; kind: Symbol['kind'] }> = [
  { re: /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/, kind: 'function' },
  { re: /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
  { re: /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(?.*=>/, kind: 'const' },
];

const PY_SYMBOL_PATTERNS: Array<{ re: RegExp; kind: Symbol['kind'] }> = [
  { re: /^\s*def\s+([A-Za-z_]\w*)/, kind: 'function' },
  { re: /^\s*class\s+([A-Za-z_]\w*)/, kind: 'class' },
];

/** Top-level declarations only (matched against each line independently, not full scope tracking). */
export function getSymbols(content: string, ext: string): Symbol[] {
  const patterns = PYTHON_EXTENSIONS.has(ext) ? PY_SYMBOL_PATTERNS : JS_TS_EXTENSIONS.has(ext) ? JS_TS_SYMBOL_PATTERNS : [];
  if (patterns.length === 0) {
    return [];
  }
  const symbols: Symbol[] = [];
  content.split('\n').forEach((line, i) => {
    for (const { re, kind } of patterns) {
      const match = re.exec(line);
      if (match) {
        symbols.push({ name: match[1], kind, line: i + 1 });
        break;
      }
    }
  });
  return symbols;
}

export interface ImportStatement {
  source: string;
  line: number;
}

const JS_TS_IMPORT_PATTERNS = [/^\s*import\s+.*?from\s+['"]([^'"]+)['"]/, /require\(\s*['"]([^'"]+)['"]\s*\)/];
const PY_IMPORT_PATTERNS = [/^\s*import\s+([\w.]+)/, /^\s*from\s+([\w.]+)\s+import\s+/];

export function getImports(content: string, ext: string): ImportStatement[] {
  const patterns = PYTHON_EXTENSIONS.has(ext) ? PY_IMPORT_PATTERNS : JS_TS_EXTENSIONS.has(ext) ? JS_TS_IMPORT_PATTERNS : [];
  if (patterns.length === 0) {
    return [];
  }
  const imports: ImportStatement[] = [];
  content.split('\n').forEach((line, i) => {
    for (const re of patterns) {
      const match = re.exec(line);
      if (match) {
        imports.push({ source: match[1], line: i + 1 });
        break;
      }
    }
  });
  return imports;
}
