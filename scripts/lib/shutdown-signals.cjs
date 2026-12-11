'use strict';
// Signals that ask an entry to close what it owns. On Windows, Node maps a
// console window close (CTRL_CLOSE_EVENT) to SIGHUP and Ctrl+Break to
// SIGBREAK; Windows ends the process a few seconds after a console close, so
// the shutdown must start at once. Without a listener SIGHUP ends Node with
// nothing closed.
const SHUTDOWN_SIGNALS = Object.freeze(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']);
function bindShutdownSignals(target, shutdown) {
  if (!target || typeof target.on !== 'function' || typeof shutdown !== 'function') throw Error('Invalid shutdown signal binding');
  for (const name of SHUTDOWN_SIGNALS) target.on(name, shutdown);
}
// Q-032: an entry started by a parent with an IPC channel (the bench test
// starts the app this way) closes what it owns when that channel ends: the
// parent disconnects it to close the app, or the parent itself ended (a hard
// kill of the parent: shown on Linux; on hosted Windows the entry ended
// without this shutdown, so there the JobHost's parent-loss containment is
// what closes the app's processes). The channel never keeps the entry alive. Launch-PiRaiders.cmd
// starts the app without a channel, so nothing changes there.
function bindParentDisconnect(target, shutdown) {
  if (!target || typeof target.on !== 'function' || typeof shutdown !== 'function') throw Error('Invalid shutdown signal binding');
  if (!target.channel || typeof target.disconnect !== 'function') return false;
  target.on('disconnect', shutdown);
  if (typeof target.channel.unref === 'function') target.channel.unref();
  return true;
}
// Q-134: the tray program (native/windows/Tray.cs) starts the app with no
// console window, so no signal reaches it; it holds the app's stdin pipe
// instead and closes it to close the app (Quit, Restart), and Windows closes
// it when the tray program itself ends. The app then closes what it owns, as
// on Ctrl+C. Bytes on the pipe are ignored. Bound only with --with-tray.
// The pipe never keeps the entry alive (#248 review): after the app closes
// itself (a fault) with the pipe still open, it must exit so the tray's
// watcher sees it end and starts it again.
function bindStdinEnd(target, shutdown) {
  if (!target || typeof target.on !== 'function' || typeof shutdown !== 'function') throw Error('Invalid shutdown signal binding');
  const stdin = target.stdin;
  if (!stdin || typeof stdin.on !== 'function' || typeof stdin.resume !== 'function') return false;
  let ended = false;
  const end = () => { if (!ended) { ended = true; shutdown(); } };
  stdin.on('data', () => {});
  for (const name of ['end', 'close', 'error']) stdin.on(name, end);
  stdin.resume();
  if (typeof stdin.unref === 'function') stdin.unref();
  return true;
}
module.exports = { SHUTDOWN_SIGNALS, bindShutdownSignals, bindParentDisconnect, bindStdinEnd };
