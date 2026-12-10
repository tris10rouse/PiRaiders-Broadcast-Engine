'use strict';
// Q-116: the "Publish release" decide step hands the version and the tag to
// the build job. The step's shell is read from the workflow file exactly as it
// stands and run under bash with a stand-in `node` that prints the decision's
// line; the GITHUB_OUTPUT file must then hold go, version, tag and sha.
// (On master 247c4b0 a second `=~` test reset BASH_REMATCH, so version and tag
// came out empty and the build job failed with RELEASE_VERSION_INVALID.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const WORKFLOW = fs.readFileSync(path.resolve(__dirname, '..', '.github', 'workflows', 'publish-release.yml'), 'utf8').replace(/\r\n/g, '\n');
const SHA = 'c'.repeat(40);
const VERSION = '1.4.1-build.419', TAG = 'engine-' + VERSION;
const SKIP = process.platform === 'win32' ? 'runs the step under bash with a stand-in node on PATH: Linux only' : false;

function decideScript() {
  const lines = WORKFLOW.split('\n');
  const id = lines.findIndex(line => /^ +id: decide$/.test(line));
  assert.ok(id > 0, 'the decide step is in the workflow');
  const run = lines.findIndex((line, i) => i > id && /^ +run: \|$/.test(line));
  assert.ok(run > id, 'the decide step has a run block');
  const indent = lines[run + 1].match(/^ */)[0].length;
  const body = [];
  for (let i = run + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() && line.match(/^ */)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n').trimEnd() + '\n';
}

function runDecide({ line, code = 0, sha = SHA }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q116-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(line)}\nexit ${code}\n`, { mode: 0o755 });
    const script = path.join(dir, 'decide.sh'), output = path.join(dir, 'output');
    fs.writeFileSync(script, decideScript());
    fs.writeFileSync(output, '');
    // GitHub runs `bash -e {0}` for a run step on ubuntu-latest.
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
      encoding: 'utf8',
      env: { PATH: bin + path.delimiter + process.env.PATH, GITHUB_OUTPUT: output, RUN_SHA: sha,
        RUN_EVENT: 'push', RUN_BRANCH: 'master', RUN_REPO: 'owner/engine', GH_TOKEN: 'unused' }
    });
    return { status: result.status, stdout: result.stdout, output: fs.readFileSync(output, 'utf8') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('a go answer writes go, the version, the tag and the sha for the build job', { skip: SKIP }, () => {
  const got = runDecide({ line: `PUBLISH_GO version=${VERSION} tag=${TAG}` });
  assert.equal(got.status, 0, got.stdout);
  assert.equal(got.output, `go=true\nversion=${VERSION}\ntag=${TAG}\nsha=${SHA}\n`);
});

test('"not this one" (exit 2) writes go=false and passes', { skip: SKIP }, () => {
  const got = runDecide({ line: 'PUBLISH_SKIP reason=not-latest', code: 2 });
  assert.equal(got.status, 0);
  assert.equal(got.output, 'go=false\n');
});

test('a malformed line, a bad sha or a failed decision fails the step and writes no go', { skip: SKIP }, () => {
  for (const change of [{ line: `PUBLISH_GO version=${VERSION}` }, { line: `PUBLISH_GO version=${VERSION} tag=${TAG}`, sha: 'nothex' },
    { line: `PUBLISH_GO version=${VERSION} tag=${TAG}`, sha: SHA.toUpperCase() }, { line: 'PUBLISH_FAIL', code: 1 }]) {
    const got = runDecide(change);
    assert.equal(got.status, 1, JSON.stringify(change));
    assert.doesNotMatch(got.output, /go=true/, JSON.stringify(change));
  }
});

test('the step refuses to write go=true with an empty version or tag', () => {
  const script = decideScript();
  assert.match(script, /-z "\$version"/);
  assert.match(script, /-z "\$tag"/);
});
