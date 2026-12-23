'use strict';
const os = require('os');
// This PC's first IPv4 address on a network, or the loopback address when it is on none.
function ownAddress(interfaces = os.networkInterfaces()) {
  const found = Object.values(interfaces).flat().find(entry => entry && !entry.internal && ['IPv4', 4].includes(entry.family));
  return found ? found.address : '127.0.0.1';
}
module.exports = { ownAddress };
