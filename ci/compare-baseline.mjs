#!/usr/bin/env node
/**
 * Compares a check's results with the known-failing baseline, so a pull request is red only for NEW failures.
 *
 *   node ci/compare-baseline.mjs <kind> <results-file> <baseline-file> [options]
 *
 *   kind          jest | vitest | tsc
 *                   jest, vitest : the JSON written by "jest --json --outputFile=..." / "vitest run --reporter=json --outputFile=..."
 *                   tsc          : the text printed by "tsc --noEmit" (one error per line, saved with  > file)
 *   results-file  the file above
 *   baseline-file ci/baselines/<name>.json
 *
 * Options
 *   --rerun-cmd "<command with {files}>"   jest/vitest only. When there are new failures, the test FILES that hold them are run
 *   --rerun-out <file>                      once more with this command (it must write the same JSON to --rerun-out); only
 *                                           tests that fail in BOTH runs count as new. This absorbs the random timeouts some
 *                                           specs show under load (see eddva_backend CLAUDE.md).
 *   --write-baseline "<measured on>"        write the baseline from these results instead of comparing (used once, by a person).
 *
 * Exit code: 0 = no new failures; 1 = new failures; 2 = bad input.
 *
 * A failure is identified without line numbers, so editing a file does not change its identity:
 *   jest/vitest : "<repo-relative file> :: <full test name>"  (a suite that cannot run: "<file> :: <suite failed to run>")
 *   tsc         : "<file> | TSxxxx | <message>"
 * No dependencies: plain Node 18+.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { relative, sep, isAbsolute, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const SUITE_FAILED = '<suite failed to run>';

function rel(file) {
  const f = isAbsolute(file) ? relative(process.cwd(), file) : file;
  return f.split(sep).join('/');
}

/** Failing entries of a jest/vitest JSON result, as { id, file }. */
export function failuresFromJson(json) {
  const out = [];
  for (const suite of json.testResults ?? []) {
    const file = rel(suite.name ?? suite.testFilePath ?? '');
    const assertions = suite.assertionResults ?? suite.tests ?? [];
    const failedAssertions = assertions.filter((a) => a.status === 'failed');
    for (const a of failedAssertions) out.push({ id: `${file} :: ${a.fullName ?? a.title}`, file });
    if (suite.status === 'failed' && failedAssertions.length === 0) out.push({ id: `${file} :: ${SUITE_FAILED}`, file });
  }
  return out;
}

/** Errors of a "tsc --noEmit" text output, as { id, file }. Continuation lines (indented) are ignored. */
export function failuresFromTsc(text) {
  const out = [];
  const re = /^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/;
  for (const raw of text.split(/\r?\n/)) {
    const m = re.exec(raw);
    if (!m) continue;
    const file = rel(m[1].trim());
    out.push({ id: `${file} | ${m[2]} | ${m[3].trim()}`, file });
  }
  return out;
}

/** Lines that mention a TypeScript error but do not have the "file(line,col): error TSxxxx:" shape (a crashed or misconfigured tsc). */
export function unparsedTsc(text) {
  const re = /^(.+?)\(\d+,\d+\): error (TS\d+): (.*)$/;
  return text.split(/\r?\n/).filter((l) => /error TS\d+/.test(l) && !re.test(l));
}

export function compare(current, baselineEntries) {
  const known = new Set(baselineEntries);
  const seen = new Set();
  const added = [];
  const knownNow = [];
  for (const { id, file } of current) {
    if (seen.has(id)) continue;
    seen.add(id);
    (known.has(id) ? knownNow : added).push({ id, file });
  }
  const fixed = baselineEntries.filter((id) => !seen.has(id));
  return { newFailures: added, stillKnown: knownNow, fixed };
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`Cannot read ${path}: ${e.message}`);
    process.exit(2);
  }
}

function load(kind, path) {
  if (kind === 'tsc') return failuresFromTsc(readFileSync(path, 'utf8'));
  return failuresFromJson(readJson(path));
}

function summary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) writeFileSync(file, lines.join('\n') + '\n', { flag: 'a' });
}

function main(argv) {
  const [kind, resultsFile, baselineFile, ...rest] = argv;
  if (!['jest', 'vitest', 'tsc'].includes(kind) || !resultsFile || !baselineFile) {
    console.error('usage: compare-baseline.mjs <jest|vitest|tsc> <results-file> <baseline-file> [--rerun-cmd "..." --rerun-out file] [--write-baseline "<measured on>"]');
    process.exit(2);
  }
  const opt = (name) => {
    const i = rest.indexOf(name);
    return i === -1 ? undefined : rest[i + 1];
  };
  if (!existsSync(resultsFile)) {
    console.error(`No results file at ${resultsFile}: the check did not produce output, so it cannot be compared.`);
    process.exit(2);
  }
  if (kind === 'tsc') {
    const odd = unparsedTsc(readFileSync(resultsFile, 'utf8'));
    if (odd.length) {
      console.error(`tsc printed ${odd.length} line(s) this script cannot read; treating the check as failed rather than guessing:\n${odd.slice(0, 5).join('\n')}`);
      process.exit(2);
    }
  }
  let current = load(kind, resultsFile);

  const writeFor = opt('--write-baseline');
  if (writeFor !== undefined) {
    const entries = [...new Set(current.map((c) => c.id))].sort();
    writeFileSync(baselineFile, JSON.stringify({ version: 1, kind, measuredOn: writeFor, entries }, null, 2) + '\n');
    console.log(`Wrote ${entries.length} known failure(s) to ${baselineFile}`);
    return 0;
  }

  const baseline = existsSync(baselineFile) ? readJson(baselineFile) : { entries: [] };
  let result = compare(current, baseline.entries ?? []);

  const rerunCmd = opt('--rerun-cmd');
  const rerunOut = opt('--rerun-out');
  if (result.newFailures.length && rerunCmd && rerunOut && kind !== 'tsc') {
    const files = [...new Set(result.newFailures.map((f) => f.file).filter((f) => f && !f.startsWith('<')))];
    if (files.length) {
      console.log(`New failure(s) in ${files.length} test file(s); re-running those files once to rule out a random timeout...`);
      spawnSync(rerunCmd.replace('{files}', files.map((f) => JSON.stringify(f)).join(' ')), { shell: true, stdio: 'inherit' });
      if (existsSync(resolve(rerunOut))) {
        const again = new Set(load(kind, rerunOut).map((c) => c.id));
        const flaky = result.newFailures.filter((f) => !again.has(f.id));
        const confirmed = result.newFailures.filter((f) => again.has(f.id));
        if (flaky.length) console.log(`${flaky.length} failure(s) passed on the second run and are treated as flaky:\n${flaky.map((f) => `  ~ ${f.id}`).join('\n')}`);
        result = { ...result, newFailures: confirmed };
      }
    }
  }

  const { newFailures, stillKnown, fixed } = result;
  const lines = [
    `### ${kind}: ${newFailures.length} new failure(s), ${stillKnown.length} known, ${fixed.length} fixed since the baseline`,
  ];
  console.log(`${kind}: ${newFailures.length} new failure(s), ${stillKnown.length} known (in ${baselineFile}), ${fixed.length} no longer failing`);
  if (fixed.length) {
    const msg = `${fixed.length} known failure(s) now pass. Remove them from ${baselineFile}:`;
    console.log(`::notice title=Baseline can shrink::${msg} ${fixed.join(' ; ')}`.slice(0, 4000));
    lines.push(msg, ...fixed.map((f) => `- ${f}`));
  }
  if (newFailures.length) {
    for (const f of newFailures) console.log(`::error title=New ${kind} failure::${f.id}`);
    console.log(`\nNEW failures (not in ${baselineFile}):\n${newFailures.map((f) => `  - ${f.id}`).join('\n')}`);
    lines.push('**New failures:**', ...newFailures.map((f) => `- ${f.id}`));
    summary(lines);
    return 1;
  }
  summary(lines);
  return 0;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('compare-baseline.mjs')) {
  process.exit(main(process.argv.slice(2)));
}
