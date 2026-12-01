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
function remoteGameDayLine({ allowedAddresses, loginSet, port, interfaces }) {
  if (!Array.isArray(allowedAddresses) || allowedAddresses.length === 0) return 'Remote Game Day is off: the machine file lists no other computer (remoteGameDay.allowedAddresses).';
  if (loginSet !== true) return 'Remote Game Day is off: the SPX login is not set. Choose a username and password in SPX on this PC.';
  const own = ownAddresses(interfaces, allowedAddresses.some(address => address.includes(':')));
  if (!own.length) return 'Remote Game Day is off: this PC has no network address another computer can open.';
  const urls = own.map(address => 'http://' + (address.includes(':') ? '[' + address + ']' : address) + ':' + port + '/game-day');
  return 'Remote Game Day: on a listed computer, open ' + urls.join(' or ') + ' and sign in with the SPX login.';
}
module.exports = { normalizeRemoteGameDay, peerAddress, isLoopbackPeer, isSamePc, hostOnArrival, remoteGameDayLine, MAX_ADDRESSES };
