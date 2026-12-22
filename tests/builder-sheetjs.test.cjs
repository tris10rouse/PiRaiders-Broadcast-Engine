'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const hook = path.join(__dirname, '../.claude/hooks/sheetjs-access.js');
const url = 'https://cdn.sheetjs.com/xlsx-0.20.2/xlsx-0.20.2.tgz';

test('the project registers the access alert only on failed Bash calls', () => {
  const { hooks } = require('../.claude/settings.json');
  const matches = Object.entries(hooks).flatMap(([event, rules]) =>
    rules.filter(rule => rule.hooks.some(h => h.command.includes('sheetjs-access.js')))
      .map(rule => [event, rule.matcher]));
  assert.deepEqual(matches, [['PostToolUseFailure', 'Bash']]);
});

function failure(error) {
  const input = JSON.stringify({ tool_name: 'Bash', error });
  return execFileSync(process.execPath, [hook], { input, encoding: 'utf8' });
}

test('SheetJS access failures give a safe owner message and Claude instructions', () => {
  for (const error of ['403 Forbidden - GET ' + url, 'getaddrinfo ENOTFOUND cdn.sheetjs.com']) {
    const result = JSON.parse(failure(error + ' private-marker'));
    assert.match(result.systemMessage, /allow.*cdn\.sheetjs\.com/i);
    assert.equal(result.hookSpecificOutput.hookEventName, 'PostToolUseFailure');
    assert.match(result.hookSpecificOutput.additionalContext, /reports this to its parent/);
    assert.doesNotMatch(JSON.stringify(result), /private-marker/);
  }
});

test('no access request for unrelated hosts, checksums or other shell failures', () => {
  for (const error of ['403 https://registry.npmjs.org/', 'EINTEGRITY ' + url,
    '403 https://cdn.sheetjs.com.example/', 'exit 1']) assert.equal(failure(error), '');
});
