'use strict';

// Only inspect failed Bash results. Never echo a command, URL or log from the tool.
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  let event;
  try { event = JSON.parse(input); } catch { return; }
  if (event?.tool_name !== 'Bash') return;
  const error = String(event.error || '');
  if (!/(?:^|[\s/])cdn\.sheetjs\.com(?=[:/\s]|$)/i.test(error)) return;
  if (!/\b(?:E?403|forbidden|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|blocked)\b/i.test(error)) return;
  const message = 'SheetJS download failed. Please allow HTTPS to cdn.sheetjs.com in the Claude environment and check network access. The locked install needs this host.';
  process.stdout.write(JSON.stringify({
    systemMessage: message,
    hookSpecificOutput: {
      hookEventName: 'PostToolUseFailure',
      additionalContext: 'Follow AGENTS.md SheetJS instructions. For a builder subagent include Notify: ' + message
    }
  }));
});
