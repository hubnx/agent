#!/usr/bin/env node
/**
 * Fails on any import cycle under the given source folders that isn't already listed as debt.
 *
 * Why: dependencies point one way, never in a circle, and nothing checked it. ESLint's import/no-cycle can take
 * minutes on a large codebase; this takes about a second.
 * Type-only imports (`import type`, `export type`) are skipped: they vanish at build time, so they can't make a
 * module load half-initialized. Dynamic `import()` is skipped too, since it loads after both modules are ready.
 *
 * Usage: node check.mjs <source folder>... [--baseline <file>] [--write-baseline]
 * The baseline is a JSON list of known cycles, each its files sorted and joined by " -> ". A known cycle that gains a
 * file counts as new. --write-baseline records today's cycles as the debt to remove.
 */
import {existsSync, readdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', '.git']);
const STATIC_IMPORT = /(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?(?:[\w$*{}\s,]+?\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/g;

/** Every source file under the folder, as an absolute path: the graph matches resolved imports against these. */
export function sourceFiles(folder) {
  const found = [];
  const absolute = path.resolve(folder);
  for (const name of readdirSync(absolute)) {
    if (SKIPPED_FOLDERS.has(name)) continue;
    const full = path.join(absolute, name);
    if (statSync(full).isDirectory()) found.push(...sourceFiles(full));
    else if (SOURCE.test(name) && !name.endsWith('.d.ts')) found.push(full);
  }
  return found;
}

/** A relative specifier's file: as written, with a source extension, as a folder's index, or `.js` written for `.ts`. */
export function resolveImport(fromFile, specifier, known) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const stem = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
  const candidates = [base, ...['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs'].flatMap((ext) => [stem + ext, path.join(base, 'index' + ext)])];
  return candidates.find((candidate) => known.has(candidate)) ?? null;
}

export function importGraph(files) {
  const known = new Set(files);
  const graph = new Map();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const edges = new Set();
    for (const match of text.matchAll(STATIC_IMPORT)) {
      if (match[1]) continue; // type-only
      const target = resolveImport(file, match[2], known);
      if (target) edges.add(target);
    }
    graph.set(file, edges);
  }
  return graph;
}

/** Tarjan's strongly connected components; each with more than one file, or a file importing itself, is a cycle. */
export function cycles(graph) {
  let index = 0;
  const indexOf = new Map(), lowOf = new Map(), onStack = new Set(), stack = [], found = [];
  const visit = (start) => {
    // Iterative, so a deep import chain can't overflow the call stack.
    const work = [[start, [...graph.get(start)], 0]];
    indexOf.set(start, index); lowOf.set(start, index); index++; stack.push(start); onStack.add(start);
    while (work.length) {
      const frame = work.at(-1);
      const [node, edges] = frame;
      if (frame[2] < edges.length) {
        const next = edges[frame[2]++];
        if (!indexOf.has(next)) {
          indexOf.set(next, index); lowOf.set(next, index); index++; stack.push(next); onStack.add(next);
          work.push([next, [...graph.get(next)], 0]);
        } else if (onStack.has(next)) lowOf.set(node, Math.min(lowOf.get(node), indexOf.get(next)));
        continue;
      }
      work.pop();
      if (work.length) lowOf.set(work.at(-1)[0], Math.min(lowOf.get(work.at(-1)[0]), lowOf.get(node)));
      if (lowOf.get(node) === indexOf.get(node)) {
        const component = [];
        let member;
        do { member = stack.pop(); onStack.delete(member); component.push(member); } while (member !== node);
        if (component.length > 1 || graph.get(node).has(node)) found.push(component);
      }
    }
  };
  for (const node of graph.keys()) if (!indexOf.has(node)) visit(node);
  return found;
}

export const cycleKey = (component, root) => component.map((file) => path.relative(root, file)).sort().join(' -> ');

function main(argv) {
  const folders = [];
  let baselineFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--baseline') baselineFile = path.resolve(argv[++i]);
    else if (!argv[i].startsWith('--')) folders.push(argv[i]);
  }
  if (folders.length === 0) {
    console.error('import-cycles: name at least one source folder');
    process.exit(2);
  }
  const root = process.cwd();
  const files = folders.flatMap((folder) => sourceFiles(path.resolve(folder)));
  const keys = cycles(importGraph(files)).map((component) => cycleKey(component, root)).sort();
  if (argv.includes('--write-baseline')) {
    if (!baselineFile) { console.error('import-cycles: --write-baseline needs --baseline <file>'); process.exit(2); }
    writeFileSync(baselineFile, JSON.stringify(keys, null, 2) + '\n');
    console.log(`import-cycles: ${keys.length} cycle(s) written to ${path.relative(root, baselineFile)} as debt`);
    return;
  }
  const known = new Set(baselineFile && existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : []);
  const fresh = keys.filter((key) => !known.has(key));
  const gone = [...known].filter((key) => !keys.includes(key));
  for (const key of gone) console.log(`import-cycles: a listed cycle is gone; remove it from the baseline: ${key}`);
  if (fresh.length) {
    for (const key of fresh) console.error(`IMPORT_CYCLE ${key}`);
    console.error(`import-cycles: ${fresh.length} new cycle(s) in ${files.length} files; dependencies must point one way`);
    process.exit(1);
  }
  console.log(`import-cycles: ${files.length} files, no new cycle (${known.size} listed as debt)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) main(process.argv.slice(2));
