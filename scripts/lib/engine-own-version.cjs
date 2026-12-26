'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseExchangeJSON } = require('./exchange-json.cjs');
const packs = require('./release-pack.cjs');
const { INSTALLED_FILE, validInstalled } = require('./engine-update-unpack.cjs');

const REPORT_VERSION_MAX = 40;
const FILE_MAX = 16 * 1024 * 1024;

function readFile(file, max) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > max) throw Error();
  return fs.readFileSync(file);
}

/** The version reports carry: the installed release (with its build number) when this folder's record is of this build, else `plain`. */
function ownVersion(appRoot, plain) {
  try {
    const root = path.dirname(path.resolve(appRoot));
    const record = parseExchangeJSON(readFile(path.join(root, ...INSTALLED_FILE.split('/')), 4096));
    if (!validInstalled(record) || record.version.length > REPORT_VERSION_MAX) return plain;
    const build = packs.validBuildManifest(JSON.parse(readFile(path.join(root, packs.BUILD_MANIFEST), FILE_MAX).toString('utf8')));
    return build && build.commitSHA === record.commit ? record.version : plain;
  } catch { return plain; }
}

module.exports = { ownVersion };
