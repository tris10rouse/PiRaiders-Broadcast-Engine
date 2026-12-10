'use strict';
// Q-042: Game Day from one other computer on the school network (the owner's
// work PC). The machine file may list numeric addresses; an empty or absent
// list keeps Game Day on the stadium PC only. No host names, no ranges and no
// "anyone on the network": the district network is shared with students.
const { canonicalAddress } = require('./rosstalk-protocol.cjs');
const MAX_ADDRESSES = 16;
const LOOPBACK = Object.freeze(['127.0.0.1', '::1']);
function invalid() { throw Error('invalid'); }
// Addresses that never name one computer: the unspecified address, IPv4
// broadcast and multicast. Everything else is a single numeric address.
function single(address) {
  if (address === '0.0.0.0' || address === '::' || address === '255.255.255.255') return false;
  if (/^(22[4-9]|23[0-9])\./.test(address) || /^ff[0-9a-f]{2}:/i.test(address)) return false;
  return true;
}
/** Validates the machine file's optional `remoteGameDay`; returns a frozen, canonical, de-duplicated list. */
function normalizeRemoteGameDay(raw) {
  if (raw === undefined) return Object.freeze({ allowedAddresses: Object.freeze([]) });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) invalid();
  const keys = Reflect.ownKeys(raw);
  if (keys.length !== 1 || keys[0] !== 'allowedAddresses') invalid();
  const descriptor = Object.getOwnPropertyDescriptor(raw, 'allowedAddresses');
  if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) invalid();
  const list = descriptor.value;
  if (!Array.isArray(list) || list.length > MAX_ADDRESSES) invalid();
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    if (!Object.hasOwn(list, i) || typeof list[i] !== 'string' || list[i].length > 64) invalid();
    const address = canonicalAddress(list[i]);
    if (!single(address)) invalid();
    seen.add(address);
  }
  return Object.freeze({ allowedAddresses: Object.freeze([...seen]) });
}
function peerAddress(socket) { try { return canonicalAddress(socket?.remoteAddress); } catch { return null; } }
function isLoopbackPeer(address) { return LOOPBACK.includes(address); }
/** The Host a remote browser must send: the address its connection arrived on, and the SPX port. */
function hostOnArrival(socket, port) {
  let local; try { local = canonicalAddress(socket?.localAddress); } catch { return null; }
  if (!single(local)) return null;
  return (local.includes(':') ? '[' + local + ']' : local) + ':' + port;
}
/** Q-043: the stadium PC itself through a network address (SPX's template server uses one): the peer is the address it connected to. */
function isSamePc(socket) {
  const peer = peerAddress(socket);
  let local; try { local = canonicalAddress(socket?.localAddress); } catch { return false; }
  return !!peer && peer === local && single(local);
}
// Q-043: the line the launcher prints. Only this PC's own routable addresses
// (never a listed one): IPv4 always, IPv6 only when the list names an IPv6
// computer. Loopback, link-local (169.254/16, fe80::/10) and internal are left out.
function ownAddresses(interfaces, ipv6) {
  const found = [];
  for (const entries of Object.values(interfaces || {})) for (const entry of entries || []) {
    if (!entry || entry.internal) continue;
    let address; try { address = canonicalAddress(entry.address); } catch { continue; }
    if (!single(address) || isLoopbackPeer(address) || /^127\./.test(address) || /^169\.254\./.test(address) || /^fe[89ab][0-9a-f]:/i.test(address)) continue;
    if (address.includes(':') && !ipv6) continue;
    if (!found.includes(address)) found.push(address);
  }
  return found.sort((a, b) => a.includes(':') - b.includes(':'));
}
// Q-121: the same decision as fixed words for the app's own log (no address):
// on (with how many of this PC's addresses), or off and why.
function remoteGameDayState({ allowedAddresses, loginSet, interfaces }) {
  if (!Array.isArray(allowedAddresses) || allowedAddresses.length === 0) return Object.freeze({ on: false, reason: 'no-list', own: [] });
  if (loginSet !== true) return Object.freeze({ on: false, reason: 'no-login', own: [] });
  const own = ownAddresses(interfaces, allowedAddresses.some(address => address.includes(':')));
  return own.length ? Object.freeze({ on: true, reason: null, own }) : Object.freeze({ on: false, reason: 'no-address', own: [] });
}
function remoteGameDayLine({ allowedAddresses, loginSet, port, interfaces }) {
  const state = remoteGameDayState({ allowedAddresses, loginSet, interfaces });
  if (state.reason === 'no-list') return 'Remote Game Day is off: the machine file lists no other computer (remoteGameDay.allowedAddresses).';
  if (state.reason === 'no-login') return 'Remote Game Day is off: the SPX login is not set. Choose a username and password in SPX on this PC.';
  if (state.reason === 'no-address') return 'Remote Game Day is off: this PC has no network address another computer can open.';
  const urls = state.own.map(address => 'http://' + (address.includes(':') ? '[' + address + ']' : address) + ':' + port + '/game-day');
  return 'Remote Game Day: on a listed computer, open ' + urls.join(' or ') + ' and sign in with the SPX login.';
}
/** The log entry for the line above: REMOTE_GAME_DAY_ON addresses=n, or REMOTE_GAME_DAY_OFF reason=<word>. */
function remoteGameDayLogEntry(options) {
  const state = remoteGameDayState(options || {});
  return state.on ? ['REMOTE_GAME_DAY_ON', { addresses: state.own.length }] : ['REMOTE_GAME_DAY_OFF', { reason: state.reason }];
}
// Q-044: the Windows firewall rule, printed for the owner to review and run
// as an administrator; the package never runs it (network changes are his).
// Inbound, TCP, the SPX port only, remote address = the list. No list, no
// command. Every address is checked again here, so nothing but a canonical
// numeric address and a port number can reach the printed line.
const FIREWALL_RULE_NAME = 'PiRaiders remote Game Day';
function firewallCommands({ allowedAddresses, port } = {}) {
  if (!Array.isArray(allowedAddresses) || allowedAddresses.length === 0) return null;
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  let list; try { list = normalizeRemoteGameDay({ allowedAddresses: [...allowedAddresses] }).allowedAddresses; } catch { return null; }
  if (!list.length || list.some(address => !/^[0-9a-f.:]+$/.test(address))) return null;
  const name = 'name="' + FIREWALL_RULE_NAME + '"';
  return Object.freeze({
    add: 'netsh advfirewall firewall add rule ' + name + ' dir=in action=allow protocol=TCP localport=' + port + ' remoteip=' + list.join(',') + ' enable=yes',
    remove: 'netsh advfirewall firewall delete rule ' + name });
}
/** The lines Setup prints for remote Game Day: none when the list is empty. */
function firewallNotice({ allowedAddresses, port } = {}) {
  if (!Array.isArray(allowedAddresses) || allowedAddresses.length === 0) return [];
  const commands = firewallCommands({ allowedAddresses, port });
  if (!commands) return ['Remote Game Day: no firewall command printed: the SPX port in the SPX configuration file could not be read.'];
  return ['Remote Game Day: to let the listed computer reach the SPX port through Windows Firewall, run this one command in a Command Prompt opened as administrator. Setup never runs it.',
    commands.add,
    'To remove that rule (also before adding it again after the list changes): ' + commands.remove];
}
module.exports = { normalizeRemoteGameDay, peerAddress, isLoopbackPeer, isSamePc, hostOnArrival, remoteGameDayLine, remoteGameDayLogEntry, firewallCommands, firewallNotice, FIREWALL_RULE_NAME, MAX_ADDRESSES };
