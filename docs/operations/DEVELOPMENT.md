# Reproducible development setup

Use Node 22 (the CI runtime; `.nvmrc`) and its included npm. The cloud takeover also installed and validated with Node 24.22.1/npm 11.9.0 on Linux; this does not establish Windows Node 24 support. No extra global npm tools are required. Windows setup requires the installed .NET Framework v4 compiler under the Windows system directory and fails closed if it is unavailable.

From the repository root run `npm run setup`. This runs `npm ci --ignore-scripts --no-audit --no-fund`, builds the native containment host on Windows using the installed .NET Framework v4 compiler, runs syntax checks, and executes every `*.test.cjs`/`*.test.mjs` suite under `tests/`. Failed commands stop validation. Installation requires npm registry access and `cdn.sheetjs.com` for the locked upstream spreadsheet dependency. Do not disable TLS verification.

Use `npm run check` for syntax validation and `npm test` for the automated suite after installation. The test runner enumerates paths itself to work on Windows without shell glob expansion. Windows CI executes the real process-tree test; other platforms explicitly skip it. No CasparCG installation, NDI SDK, or stadium connectivity is needed for these tests. Mocked graphics/socket tests do not establish hardware compatibility.

For a Codex cloud environment, select this repository and Node 22, and configure the setup command as `npm run setup`. Permit the package registry, `cdn.sheetjs.com`, GitHub repository access and (if using a CLI token) `api.github.com`. Use the environment credential UI for any token; never place a token in chat, setup scripts or committed configuration. Reusable cloud settings must be saved/published through the environment settings UI if desired; the repository script does not alter those settings.

During takeover, GitHub connector login and repository admin/push permissions were verified, including successful atomic lease acquisition and PR publication/merge. The cloud shell's inherited GH_TOKEN failed `gh auth status`; do not use that failure as a reason to replace or disclose credentials. The connected GitHub tools support the exact locking protocol and remain the publishing route. CLI GitHub REST access is optional, not an initialization blocker. Git fetch works. The connector cannot read the legacy branch-protection endpoint (HTTP 403); rulesets returned an empty list. A later read of the master branch metadata confirmed `protected: false` and no required status checks configured (2026-11-13); the legacy administration endpoint remains inaccessible. Every merge still requires all workflow jobs passing at the exact final head, and the merge request pins that SHA.

Every session must read AGENTS.md and the locking protocol from master before writes. A builder run holds a per-row claim on the row it works on (`scripts/builder/claims.mjs`, AGENTS.md › Mandatory claim before any write); a write that belongs to no queue row takes the exclusive coordination lease (`scripts/builder/lease-git.mjs` over git, or `scripts/agent-lease.mjs` with an API token), which is refused while any claim is live. Without a shell, use the documented connector sequence, pinning reads to the observed commit and using sole-parent, non-force, expected-head ref updates. Do not introduce a competing lock implementation.

Recurring Codex continuation was configured in the ownership chat, hourly, replacing the paused ChatGPT task. Future runs must inspect current state and obey the lease. This is scheduled execution, not a continuously running engineering process. Pause it when the first honest user-testable Windows build is ready.

## Native template browser regressions

Playwright 1.62.1 is pinned as a development-only dependency; it is excluded from the portable Windows application's production dependencies. After `npm run setup`, install its exact Chromium and run the separate real-browser suite:

```text
npx --no-install playwright install --with-deps --only-shell chromium
npm run test:browser
```

CI runs this on Windows/Ubuntu and retains `native-template-browser-<OS>` screenshots/provenance. These tests are separate from `npm test` so baseline setup does not silently install/download a browser. A missing browser is a failure, not a skipped renderer test. No stadium component is needed.

A managed Linux development environment with existing Chromium can use `PIRAIDERS_BROWSER_EXECUTABLE=/usr/bin/chromium npm run test:browser`; the override must be absolute and its actual browser version is recorded. It is local alternate-browser evidence; CI still uses the Playwright-pinned build. The fixture server binds loopback and browser requests are restricted to that origin. The harness's no-sandbox flag serves controlled repository fixtures, not production browsing or a CasparCG launch policy. See NATIVE_SLIDESHOW.md for scope and remaining release gates.

The headless-only install omits the unused full Chrome GUI download. Tests still execute real Chromium rendering and retain its version/provenance.
