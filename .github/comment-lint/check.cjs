'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const acorn = require('acorn');

const script = /\.(?:[cm]?js|gs)$/i;
const excluded = /(?:^|\/)(?:node_modules|vendor|dist|private|build)\/|\.min\.|^ASSETS\/templates\/softpix\/|^static\/js\/lib\/|\/(?:socket\.io|vanilla-picker\.csp|vanilla-js-tooltip)\.|^fieldtrips\/Lib\/UIA\.ahk$|^src\/(?:vendor-qrcode|demo-real|demo-data)\.js$|^tests\/fixtures\/demo-sample\.js$/;
function supported(file) {
  return !excluded.test(file) && (script.test(file) || /\.(?:css|html?|handlebars|cs|cmd|ps1|py|sh|ya?ml|ahk|vbs)$/i.test(file));
}

function scan(file, text) {
  const found = [];
  function add(start, end) {
    const raw = text.slice(start, end);
    if (start || !raw.startsWith('#!')) found.push({ start, end, text: raw });
  }
  function matches(re) {
    for (const m of text.matchAll(re)) if (m[1]) add(m.index, m.index + m[0].length);
  }
  if (script.test(file)) {
    const prefix = file === 'src/core/35-api.js' ? '(function(){' : '';
    const suffix = file === 'src/core/00-base.js' ? '})();' : '';
    acorn.parse(prefix + text + suffix, {
      ecmaVersion: 'latest', sourceType: /\.mjs$/i.test(file) ? 'module' : 'script',
      allowHashBang: true, allowReturnOutsideFunction: true, allowImportExportEverywhere: true,
      onComment: (_, body, start, end) => add(start - prefix.length, end - prefix.length)
    });
  } else if (/\.(?:html?|handlebars)$/i.test(file)) {
    const tags = /<!--[\s\S]*?-->|\{\{!--[\s\S]*?--\}\}|\{\{![\s\S]*?\}\}|<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
    for (const m of text.matchAll(tags)) {
      if (!m[1]) { add(m.index, m.index + m[0].length); continue; }
      const offset = m.index + m[0].indexOf('>') + 1;
      const ext = m[1].toLowerCase() === 'style' ? 'css' : 'js';
      let embedded;
      try { embedded = scan('embedded.' + ext, m[2]); }
      catch (e) {
        if (!(e instanceof SyntaxError) || !m[2].includes('{{')) throw e;
        embedded = scan('template.cs', m[2]);
      }
      for (const c of embedded) add(offset + c.start, offset + c.end);
    }
  } else if (/\.css$/i.test(file)) {
    matches(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(\/\*[\s\S]*?\*\/)/g);
  } else if (/\.cs$/i.test(file)) {
    matches(/@"(?:""|[^"])*"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|(\/\/[^\n]*|\/\*[\s\S]*?\*\/)/g);
  } else if (/\.cmd$/i.test(file)) {
    matches(/^[ \t]*(@?rem\b.*|::.*)/gim);
  } else if (/\.ahk$/i.test(file)) {
    matches(/"(?:`.|[^"])*"|((?<!\S);.*|^[ \t]*\/\*[\s\S]*?\*\/)/gm);
  } else if (/\.vbs$/i.test(file)) {
    matches(/"(?:""|[^"])*"|('.*|^[ \t]*rem\b.*)/gim);
  } else {
    matches(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|(<#[\s\S]*?#>|(?<!\S)#.*)/g);
  }
  return found;
}

function summary(text, comments) {
  let masked = '', at = 0;
  for (const c of comments) {
    masked += text.slice(at, c.start) + c.text.replace(/[^\n]/g, ' ');
    at = c.end;
  }
  const lines = (masked + text.slice(at)).split('\n');
  const whole = text.split('\n').filter((line, i) => line.trim() && !lines[i].trim()).length;
  return { comments: comments.length, whole };
}

function violations(file, before, after, exists) {
  const protectedText = /^\/\*(?:END )?(?:SERVER-ONLY|LAZY-SEASON)\b|\b(?:SPDX-License-Identifier|copyright|PiRaiders Core, part \d\d)\b|@(?:license|preserve|OnlyCurrentDoc|customfunction|ts-)|\b(?:eslint|prettier-ignore|shellcheck|node:coverage|(?:istanbul|c8|v8) ignore)\b/i;
  const old = new Map(), problems = [];
  for (const c of scan(file, before)) old.set(c.text, (old.get(c.text) || 0) + 1);
  for (const c of scan(file, after)) {
    const raw = c.text.trim();
    const pointer = /^(?:\/\/|#|;|'|REM|\/\*|<!--|\{\{!) ADR: (docs\/(?:adr|decisions)\/[a-z0-9][a-z0-9-]*\.md)(?: \*\/| -->| \}\})?$/.exec(raw);
    const count = old.get(c.text) || 0;
    if (count) old.set(c.text, count - 1);
    if (pointer && exists(pointer[1])) continue;
    const reference = /^(?:\/\/|#|;|'|REM|\/\*|<!--|\{\{!)\s*ADR\s*:/i.test(raw);
    if (!reference && (count || !protectedText.test(raw))) continue;
    if (c.start === 0 && /^src\/core\/\d\d-.*\.js$/.test(file) && /^\/\* PiRaiders Core, part \d\d: .*\*\/$/.test(raw)) continue;
    if (/^\/\/ SPDX-License-Identifier: [a-zA-Z0-9.+-]+$/.test(raw)) continue;
    const line = after.slice(0, c.start).split('\n').length;
    problems.push(file + ':' + line + (pointer ? ' missing ADR' : reference ? ' invalid ADR' : ' new notice or directive'));
  }
  for (const [raw, count] of old) {
    if (count && protectedText.test(raw)) problems.push(file + ': removed or changed a notice or directive');
  }
  return problems;
}

function main(arg) {
  const root = path.resolve(__dirname, '../..');
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  const list = (...args) => git(...args, '-z').split('\0').filter(Boolean);
  const inventory = arg === '--stats' || arg === '--list';
  const files = new Set(list('ls-files', '--cached'));
  const base = inventory ? null : git('rev-parse', '--verify', '--end-of-options', (arg || 'HEAD') + '^{commit}').trim();
  const previous = base && new Set(list('ls-tree', '-r', '--name-only', base));
  const changed = base && new Set(list('diff', '--no-renames', '--name-only', base));
  const checkPointers = changed && [...changed].some(f => /^docs\/(adr|decisions)\//.test(f));
  const totals = {files: 0, comments: 0, whole: 0};
  const problems = [];
  const exists = name => files.has(name) && fs.existsSync(path.join(root, name)) && fs.lstatSync(path.join(root, name)).isFile();
  for (const file of files) {
    if (!supported(file) || !exists(file)) continue;
    if (!inventory && !changed.has(file) && !checkPointers) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
    if (!inventory && !changed.has(file) && !text.includes('ADR: docs/')) continue;
    try {
      if (inventory) {
        const result = summary(text, scan(file, text));
        if (arg === '--list' && result.comments) console.log(result.whole + '\t' + result.comments + '\t' + file);
        totals.files++;
        totals.comments += result.comments;
        totals.whole += result.whole;
      } else {
        const before = previous.has(file) ? git('show', base + ':' + file).replace(/\r\n/g, '\n') : '';
        problems.push(...violations(file, before, text, exists));
      }
    } catch (err) {
      problems.push(file + ': ' + err.message);
    }
  }
  if (inventory) console.log(JSON.stringify(totals));
  if (problems.length) {
    for (const message of problems.slice(0, 20)) console.error(message);
    console.error('Comment lint: ' + problems.length + ' problem(s). See .github/comment-lint/README.md.');
    process.exitCode = 1;
  } else if (!inventory) console.log('Comment lint: OK');
}
module.exports = { scan, summary, violations, supported };
if (require.main === module) main(process.argv[2]);
