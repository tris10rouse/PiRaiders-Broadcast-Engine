'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8').replace(/\r/g, '');
const job = name => {
  const match = workflow.match(new RegExp('^  ' + name + ':\\n((?:    .*\\n|\\n)+)', 'm'));
  assert.ok(match, 'missing job ' + name);
  return match[1];
};

test('full checks start independently at the same revision on isolated runners', () => {
  for (const name of ['static-contracts', 'browser', 'windows-package']) {
    const body = job(name);
    assert.doesNotMatch(body, /^    (needs|if):|continue-on-error:/m);
    assert.ok(body.includes('ref: ${{ github.event.pull_request.head.sha || github.sha }}'));
    assert.match(body, /persist-credentials: false/);
    assert.match(body, /node-version: '22'/);
    if (name !== 'windows-package') assert.match(body, /os: \[ubuntu-latest, windows-latest\]/);
    if (name !== 'static-contracts') assert.match(body, /run: npm ci --ignore-scripts --no-audit --no-fund/);
  }
});

test('the full suites, containment helper, browser evidence and ZIP tests stay mandatory', () => {
  const baseline = job('static-contracts');
  assert.match(baseline, /run: npm run setup/);
  assert.match(baseline, /name: windows-job-host/);
  assert.doesNotMatch(baseline, /test:browser|package:windows/);
  const browser = job('browser');
  assert.match(browser, /run: npm run build:windows-host[\s\S]*playwright install[\s\S]*run: npm run test:browser/);
  assert.match(browser, /name: native-template-browser-/);
  assert.match(workflow, /run: npm run bench:rosstalk/);
  const pkg = job('windows-package');
  assert.match(pkg, /runs-on: windows-latest/);
  assert.match(pkg, /run: npm run package:windows[\s\S]*smoke:windows-package[\s\S]*smoke:windows-entries[\s\S]*smoke:windows-bench[\s\S]*name: piraiders-windows-development/);
  for (const cmd of ['setup', 'test:browser', 'package:windows', 'bench:rosstalk'])
    assert.equal(workflow.split('run: npm run ' + cmd + '\n').length, 2, cmd);
});

test('every validation command runs on its platform and its failure fails the job', () => {
  const windows = ["if: runner.os == 'Windows'"];
  const expected = {
    'static-contracts': { 'npm run setup': [], 'npm run bench:rosstalk': [] },
    browser: { 'npm run build:windows-host': windows, 'npm run test:browser': [] },
    'windows-package': { 'npm run package:windows': windows, 'npm run smoke:windows-package': windows,
      'npm run smoke:windows-entries': windows, 'npm run smoke:windows-bench': windows }
  };
  for (const [name, commands] of Object.entries(expected)) {
    const steps = job(name).split(/^      - /m).slice(1).map(s => s.split('\n').map(line => line.trim()));
    for (const [command, conditions] of Object.entries(commands)) {
      const step = steps.find(lines => lines.includes('run: ' + command));
      assert.ok(step, name + ' must run exactly ' + command);
      assert.deepEqual(step.filter(line => /^(if|continue-on-error|shell):/.test(line)), conditions, command);
    }
  }
});
