# Comment ratchet

Run from the root with Node 22 and Git.

```sh
npm ci --prefix .github/comment-lint --ignore-scripts --no-audit --no-fund
npm test --prefix .github/comment-lint
node .github/comment-lint/check.cjs --stats
node .github/comment-lint/check.cjs --list
node .github/comment-lint/check.cjs "$(git merge-base origin/master HEAD)"
```

For stacked PRs replace origin/master with the actual base. No argument compares the working tree to HEAD. Stage new files first. The list gives whole lines, comment tokens and path, followed by totals. Counts exclude blank lines, and inline comments save characters but no whole lines. Treat whole lines as an upper bound. Required markers, licenses and pointers must stay.

An existing comment may remain or be removed. Per file, each exact match consumes one previous occurrence. Editing text, copying a comment twice or moving it to another file counts as an addition. Once a removal lands the next base no longer grants that allowance. No baseline file to refresh. The existing Linux pull request job enforces the rule.

Use `// ADR: docs/adr/name.md` on one line (lowercase slug, actual tracked file). No prose after the path. For other languages use their native comment markers. Existing notices and tool directives stay. Single SPDX identifiers and required Scheduler part headers have narrow exceptions. A new required directive needs a specific tested exception. Never weaken tests, strip annotations or rewrite a pinned file for this check.

Acorn parses JavaScript, CommonJS, ES modules and Apps Script, including the two split Scheduler core fragments. The scanner also recognizes CSS blocks, markup, script/style tags, C#, shell, Python, YAML, PowerShell, batch, VBScript and AutoHotkey comments. These secondary formats and templated scripts use lexical patterns, so review mixed-language results manually. Do not use the counts for automated deletion. The scope excludes third-party bundles, generated demos, private directories, vendored copies and dependency trees as listed in check.cjs.
