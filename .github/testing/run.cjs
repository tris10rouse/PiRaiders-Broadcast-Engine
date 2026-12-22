'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const policy = require('./policy.cjs');
const root = path.resolve(__dirname, '../..');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
    maxBuffer: 64 * 1024 * 1024
  }).trimEnd();
const list = (...args) =>
  git(...args, '-z')
    .split('\0')
    .filter(Boolean);
const docs =
  /^(?:README\.md|docs\/(?:notes|adr|agent\/runs)\/[a-zA-Z0-9._/-]+\.md|queue\/[a-zA-Z0-9._/-]+\.md)$/;
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
function commentsOnly(before, after) {
  try {
    if (before === after) return false;
    const acorn = require('../comment-lint/node_modules/acorn');
    const code = (text) => {
      const comments = [];
      const ast = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', onComment: comments });
      const directives = comments.filter((c) =>
        /@|copyright|SPDX|SERVER-ONLY|LAZY-SEASON|eslint|istanbul|sourceMappingURL|\(c\)/i.test(c.value)
      );
      if (directives.length) return null;
      return JSON.stringify(ast, (k, v) => (['start', 'end'].includes(k) ? undefined : v));
    };
    const a = code(before);
    return a !== null && a === code(after);
  } catch {
    return false;
  }
}
const full = (reason) => ({ level: 3, reason, groups: [] });
function choose(changes) {
  if (!changes.length) return full('no comparable changes');
  const files = changes.map(c => c.file);
  const guide = /^\.claude\/skills\/[a-z0-9-]+\/SKILL\.md$/;
  const builderOnly = files.some(f => guide.test(f) || f === 'tests/builder.test.cjs') &&
    files.every(f => guide.test(f) || f === 'tests/builder.test.cjs' || f === 'AGENTS.md' || docs.test(f));
  const groups = new Set();
  let level = 0;
  for (const { file, status, before, after } of changes) {
    if (!/^[a-zA-Z0-9_./-]+$/.test(file) || !['A', 'M', 'D'].includes(status))
      return full('unrecognized diff');
    if (file.includes('..')) return full('ambiguous path');
    if (docs.test(file) || policy.docs.includes(file)) continue;
    if (status === 'M' && (guide.test(file) || (builderOnly && file === 'AGENTS.md'))) {
      groups.add('builder');
      level = Math.max(level, 1);
      continue;
    }
    if (status !== 'M' && !file.startsWith('tests/')) return full('source added, removed or moved');
    if (status === 'D') return full('source removed or moved');
    const rule = policy.rules.find((r) => r.match.test(file));
    if (!rule) return full('critical or unmapped path');
    if (status === 'M' && rule.comments && commentsOnly(before, after)) continue;
    if (status === 'M' && rule.cosmetic && rule.cosmetic(before, after)) continue;
    level = Math.max(level, rule.level);
    groups.add(rule.byFile ? file : rule.name);
  }
  return {
    level,
    files,
    reason: level ? 'mapped changes' : 'documentation or verified non-code edits',
    groups: [...groups].sort()
  };
}

function diff(base) {
  const sha = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}');
  const ancestor = git('merge-base', sha, 'HEAD');
  const raw = list('diff', '--no-renames', '--name-status', ancestor);
  const changes = [];
  for (let i = 0; i < raw.length; i += 2) changes.push({ status: raw[i], file: raw[i + 1] });
  for (const file of list('ls-files', '--others', '--exclude-standard')) changes.push({ status: 'A', file });
  for (const c of changes) {
    const file = path.join(root, c.file);
    if (c.status === 'D') continue;
    const st = fs.lstatSync(file);
    if (!st.isFile()) throw Error('unsupported file type');
    if (c.status === 'M' && policy.rules.some((r) => (r.cosmetic || r.comments) && r.match.test(c.file))) {
      c.before = git('show', ancestor + ':' + c.file);
      c.after = read(c.file).trimEnd();
    }
  }
  return { ancestor, changes };
}

function plan(base, force) {
  if (force) return full('explicit full run');
  try {
    const { ancestor, changes } = diff(base);
    return { ...choose(changes), ancestor };
  } catch {
    return full('base or diff unavailable');
  }
}

function key(task, files, env) {
  const hash = createHash('sha256');
  hash.update(JSON.stringify([process.version, process.platform, process.arch, task, env]));
  for (const file of files.sort()) {
    const p = path.join(root, file);
    const st = fs.lstatSync(p);
    if (!st.isFile()) return null;
    hash.update(JSON.stringify([file, st.mode, st.size]));
    hash.update(fs.readFileSync(p));
  }
  return hash.digest('hex');
}

function fingerprint(task) {
  try {
    const files = list('ls-files', '--cached', '--others', '--exclude-standard').filter(
      (f) => !/^docs\/(notes|adr|agent\/runs)\//.test(f)
    );
    function addDeps(dir) {
      if (!fs.existsSync(path.join(root, dir))) return;
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        if (entry.name === '.bin') continue;
        const name = dir + '/' + entry.name;
        if (entry.isDirectory()) addDeps(name);
        else files.push(name);
      }
    }
    addDeps('node_modules');
    if (task.only) {
      const browser = process.env.CHROMIUM_PATH;
      if (!browser || !path.isAbsolute(browser)) return null;
      files.push(path.relative(root, browser));
    }
    for (const name of task.inputs || []) files.push(name);
    const env = Object.keys(process.env)
      .sort()
      .filter((k) => !['SHLVL', '_', 'OLDPWD'].includes(k))
      .map((k) => [k, process.env[k]]);
    return key(task, files, env);
  } catch {
    return null;
  }
}

function summary(log, failed) {
  const counts = log.match(/^# (?:tests|pass|fail|cancelled|skipped|todo) \d+$/gm) || [];
  const totals = counts.slice(-6).map(line => line.slice(2)).join(', ');
  if (!failed) return totals;
  const index = log.search(/^not ok /m);
  return totals + '\n' + (index < 0 ? log.slice(-1000) : log.slice(index, index + 1000)).trim();
}

function execute(task, allowCache, fresh, logFile) {
  const [cmd, ...args] = task.args;
  const env = { ...process.env };
  for (const name of ['ONLY', 'SKIP_UI', 'SKIP_DATA', 'NODE_TEST_ONLY', 'NODE_TEST_CONTEXT']) delete env[name];
  if (task.only) env.ONLY = task.only;
  const sig =
    allowCache &&
    task.cache &&
    !process.env.PRIVATE_ROSTER &&
    !process.env.PRIVATE_SKYWARD &&
    fingerprint(task);
  const receipt = sig && git('rev-parse', '--path-format=absolute', '--git-path', 'targeted-' + sig);
  if (
    receipt &&
    !fresh &&
    fs.existsSync(receipt) &&
    fs.readFileSync(receipt, 'utf8') === 'pass\n' &&
    Date.now() - fs.statSync(receipt).mtimeMs < 86400000
  ) {
    console.log('REUSED ' + task.name);
    return;
  }
  if (receipt) fs.rmSync(receipt, { force: true });
  const start = Date.now();
  const exe = cmd === 'node' ? process.execPath : cmd;
  const fd = logFile && fs.openSync(logFile, 'wx', 0o600);
  let result;
  try {
    result = spawnSync(exe, args, {
      cwd: root, env,
      stdio: logFile ? ['ignore', fd, fd] : 'inherit',
      shell: cmd === 'npm' && process.platform === 'win32'
    });
  } finally {
    if (logFile) fs.closeSync(fd);
  }
  const failed = result.error || result.status !== 0;
  const details = logFile ? summary(fs.readFileSync(logFile, 'utf8'), failed) : '';
  if (details) console.log(details);
  if (failed) throw result.error || Error(task.name + ' failed');
  if (receipt && fingerprint(task) === sig) fs.writeFileSync(receipt, 'pass\n', { mode: 0o600 });
  console.log('PASS ' + (logFile ? '' : task.name + ' ') + '(' + ((Date.now() - start) / 1000).toFixed(2) + 's)');
}

function runTasks(tasks, argv, cache) {
  const compact = !process.env.CI && !process.env.GITHUB_ACTIONS && !argv.includes('--verbose');
  const dir = compact && fs.mkdtempSync(git('rev-parse', '--path-format=absolute', '--git-path', 'checks-'));
  if (dir) console.log('Logs ' + dir);
  for (const [i, task] of tasks.entries()) {
    const file = dir && path.join(dir, (i + 1) + '.log');
    console.log('RUN ' + (i + 1) + ' ' + task.name);
    execute(task, cache && !process.env.CI && !process.env.GITHUB_ACTIONS, argv.includes('--fresh'), file);
  }
}

function main(argv) {
  const options = new Set(['--plan', '--full', '--fresh', '--scope', '--verbose', '--focus', '--update-ci']);
  if (
    argv.some((x) => x.startsWith('-') && !options.has(x)) ||
    argv.filter((x) => !x.startsWith('-')).length > 1
  )
    throw Error('Invalid testing arguments');
  const base = argv.find((x) => !x.startsWith('-')) || policy.base;
  const focus = argv.includes('--focus');
  if (focus || argv.includes('--update-ci')) {
    if (argv.filter(x => x.startsWith('-') && x !== '--verbose').length !== 1)
      throw Error('Focused runs cannot be combined with other modes');
    let suites;
    if (focus) {
      if (process.env.GITHUB_ACTIONS) throw Error('Local feedback only');
      const files = diff(base).changes.filter(c => c.status !== 'D').map(c => c.file);
      suites = policy.focusTests(files);
    } else {
      const p = plan(base);
      if (!p.groups.includes('update')) throw Error('Expected a scoped update review');
      suites = policy.updateTests(p.files);
    }
    if (!suites.length) throw Error('No matching suites. Run node .github/testing/run.cjs without a focus flag.');
    const label = focus ? 'Local feedback only, final checks still required' : 'Windows update review';
    runTasks([{ name: label + ' • ' + suites.join(', '), args: ['node', '--test', '--test-concurrency=1', ...suites] }], argv, false);
    return;
  }
  const p = plan(base, argv.includes('--full'));
  const tasks = policy.tasks(p);
  const code = !p.files || p.files.some(f => !f.endsWith('.md') || /^docs\/(adr|decisions)\//.test(f));
  if (!process.env.GITHUB_ACTIONS && code)
    tasks.unshift({ name: 'comment lint', args: ['bash', '.github/comment-lint/early.sh', base] });
  if (!tasks.length) throw Error('Empty test plan');
  console.log('Level ' + p.level + ' • ' + p.reason + ' • ' + tasks.map((t) => t.name).join(', '));
  if (argv.includes('--plan')) return;
  if (argv.includes('--scope')) {
    if (!process.env.GITHUB_OUTPUT) throw Error('Scope output requires GitHub Actions');
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'level=' + p.level + '\nupdate=' + p.groups.includes('update') + '\n');
    return;
  }
  runTasks(tasks, argv, p.level < 3);
  console.log('Selected checks passed (level ' + p.level + ')');
}
module.exports = { choose, plan, key, execute, commentsOnly, summary };
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
