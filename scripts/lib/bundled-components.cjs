'use strict';
// Q-017 (part 1 of Q-016): the third-party runtime components the Windows ZIP
// is to carry (owner's decision, 2026-11-27: he accepts their licences; bundle,
// no proposal). One frozen list: what each one is, where it comes from, the
// SHA-256 its download must have, its licence and the ZIP folder it goes in.
// Q-026 adds Microsoft's VC++ runtime installer (owner's decision on Q-023).
// The CI proofs keep their own pins; tests/bundled-components.test.cjs fails
// if they ever disagree with this list. Design: docs/design/BUNDLED_RUNTIME.md.
// Nothing here downloads, installs or runs anything.

const NDI_TRADEMARK = 'NDI® is a registered trademark of Vizrt NDI AB.';
const NDI_LINK = 'https://ndi.video';

const COMPONENTS = Object.freeze([
  Object.freeze({
    id: 'casparcg', name: 'CasparCG Server', version: '2.5.1-stable',
    url: 'https://github.com/CasparCG/server/releases/download/v2.5.1-stable/casparcg-server-v2.5.1-windows.zip',
    sha256: 'c0756f53f49908fba94f17a43b83d45fd275201e24ab1676530d7bb26832efc6',
    licence: 'GPL-3.0-or-later', folder: 'runtime/caspar',
    source: 'https://github.com/CasparCG/server/tree/v2.5.1-stable',
    files: Object.freeze(['the files of the official Windows release archive, extracted unchanged']),
    note: 'Its licence text is in licenses/CasparCG-LICENSE.txt. Its exact corresponding source is the upstream tag v2.5.1-stable at the Source link.'
  }),
  Object.freeze({
    id: 'mesa', name: 'Mesa 3D for Windows (MinGW build)', version: '26.2.6',
    url: 'https://github.com/pal1000/mesa-dist-win/releases/download/26.2.6/mesa3d-26.2.6-release-mingw.7z',
    sha256: 'da0f71d9181b672c1918f3c342f11118c687f6059a46b16502845160733cc388',
    licence: 'MIT (with the further notices in licenses/Mesa/)', folder: 'runtime/mesa',
    source: 'https://github.com/pal1000/mesa-dist-win/tree/26.2.6',
    files: Object.freeze(['the x64 OpenGL files only']),
    note: 'The software renderer, used only when this PC\'s graphics driver does not give OpenGL 4.5. It is kept in its own folder, never beside the Caspar executable that uses the graphics card.'
  }),
  Object.freeze({
    id: 'ndi-runtime', name: 'NDI® 6 Runtime', version: '6.4.0.2',
    url: 'https://downloads.ndi.tv/SDK/NDI_SDK/NDI%206%20Runtime.exe',
    sha256: '5972cca54649039318ff5f167fd9940270cafc09678b01e0c35695382270a144',
    licence: 'NDI SDK License Agreement (proprietary)', folder: 'runtime/ndi',
    source: null,
    files: Object.freeze(['Processing.NDI.Lib.x64.dll']),
    note: 'The SHA-256 is that of the vendor\'s runtime installer the DLL is taken from at build time. NDI Tools are not included. ' +
      'The licence terms are in licenses/NDI/. ' + NDI_TRADEMARK + ' More about NDI: ' + NDI_LINK
  }),
  // Q-026 (part 1 of Q-023), owner's decision 2026-11-27 (option C, "C anyway"):
  // Microsoft's own installer of the x64 VC++ runtime Caspar imports, carried
  // unchanged. Its licence says it may not be shared or transferred; no Visual
  // Studio licence is claimed (CLAUDE_HANDOFF.md › Open risks).
  Object.freeze({
    id: 'vc-redist', name: 'Microsoft Visual C++ 2015-2022 Redistributable (x64)', version: '14.44.35211',
    url: 'https://download.visualstudio.microsoft.com/download/pr/e9604e21-4b79-4096-a4b3-1b63d4b55b4d/CC0FF0EB1DC3F5188AE6300FAEF32BF5BEEBA4BDD6E8E445A9184072096B713B/VC_redist.x64.exe',
    sha256: 'cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b',
    licence: 'Microsoft Visual C++ 2015 - 2022 Runtime licence terms (proprietary, shown by the installer)', folder: 'runtime/vcredist',
    source: null,
    files: Object.freeze(['VC_redist.x64.exe (Microsoft\'s installer, unchanged)']),
    note: 'It installs the Microsoft runtime files CasparCG needs (MSVCP140.dll, VCRUNTIME140.dll, VCRUNTIME140_1.dll) into Windows. ' +
      'Nothing in this ZIP runs it without the operator\'s consent, and Windows asks for an administrator when it runs. ' +
      'No Visual Studio licence is claimed for passing it on: Microsoft\'s runtime licence terms, which the installer shows, govern it.'
  })
]);

// Q-114: the components a build carries. A published build (the publishing
// job's `--without-vc-redist`, owner's mark on Q-105, Dec 4, 2026) leaves
// Microsoft's VC++ installer out; the development build CI makes keeps it.
function componentsFor({ withVcRedist = true } = {}) {
  if (typeof withVcRedist !== 'boolean') throw Error('BUILD_OPTIONS_INVALID');
  return withVcRedist ? COMPONENTS : Object.freeze(COMPONENTS.filter(item => item.id !== 'vc-redist'));
}

const SAFE_FOLDER = /^runtime\/[a-z][a-z0-9-]*$/;
// One line of printable text, no leading or trailing space: nothing that could
// add a line or a heading to the notices.
const line = value => typeof value === 'string' && value.length > 0 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
function validComponent(item) {
  return item && typeof item === 'object' && typeof item.id === 'string' && /^[a-z][a-z0-9-]*$/.test(item.id) &&
    line(item.name) && line(item.version) && line(item.licence) && line(item.note) &&
    typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256) &&
    line(item.url) && item.url.startsWith('https://') && typeof item.folder === 'string' && SAFE_FOLDER.test(item.folder) &&
    Array.isArray(item.files) && item.files.length > 0 && item.files.every(line) &&
    (item.source === null || (line(item.source) && item.source.startsWith('https://')));
}

// THIRD-PARTY-NOTICES.md for the ZIP's root. Same text for the same list.
// NDI carries ® on its first use only; the trademark sentence follows it.
// The text speaks of the ZIP and its licenses/ files: only the ZIP build
// (Q-018) writes it, after it has placed and checked those files.
function renderNotices(list = COMPONENTS) {
  if (!Array.isArray(list) || !list.length) throw Error('COMPONENTS_EMPTY');
  if (!list.every(validComponent)) throw Error('COMPONENT_INVALID');
  for (const key of ['id', 'folder']) {
    if (new Set(list.map(item => item[key])).size !== list.length) throw Error('COMPONENT_INVALID');
  }
  const lines = ['# Third-party notices', '',
    'This development ZIP carries the third-party runtime components below, each at a pinned version whose download was checked against the SHA-256 shown before it was used. Nothing is downloaded when the app runs. Licence texts are in the licenses/ folder. The Node.js runtime, SPX and the image decoders keep their own licence files there too.', ''];
  for (const item of list) {
    lines.push('## ' + item.name + ' ' + item.version, '',
      '- Folder: `' + item.folder + '/`',
      '- Files: ' + item.files.join(', '),
      '- Licence: ' + item.licence,
      '- Download: ' + item.url,
      '- SHA-256: `' + item.sha256 + '`');
    if (item.source) lines.push('- Source: ' + item.source);
    lines.push('', item.note, '');
  }
  return lines.join('\n');
}

// Bundle-relative paths under runtime/ (forward slashes). Returns fixed codes,
// empty when the layout is right. Windows loads opengl32.dll from the
// executable's own folder before the system's, so Mesa's copy there would
// replace the graphics driver for Caspar: refused (Q-016 criterion 3).
// Microsoft's VC++ runtime installer must be in runtime/vcredist/ (Q-026);
// in a build without it (Q-114) no runtime/vcredist/ file and no vc_redist*.exe
// or vcredist*.exe (any letter case) may be anywhere under runtime/.
// Only plain spellings are judged: an empty, "." or ".." part, a part ending in
// a dot or a space (Windows drops those), a backslash or a control character
// is LAYOUT_INVALID, so no other spelling of a folder can slip past the rule.
const VC_REDIST_NAME = /^vc_?redist[^/]*\.exe$/i;
// Q-114: which kind a build is, from its file list alone (no manifest field:
// format 1 is agreed). A build with any runtime/vcredist/ entry carries the
// installer; one without is a build without it (every published release).
// docs/design/RELEASE_PARTS.md › Which kind a build is.
function carriesVcRedist(paths) {
  if (!Array.isArray(paths) || !paths.every(p => typeof p === 'string')) throw Error('LAYOUT_INVALID');
  return paths.some(p => p.toLowerCase().startsWith('runtime/vcredist/'));
}
const plainPart = part => part.length > 0 && part !== '.' && part !== '..' && !/[. ]$/.test(part) &&
  !/[\\:\x00-\x1f\x7f]/.test(part);
function checkRuntimeLayout(paths, { withVcRedist = true } = {}) {
  if (typeof withVcRedist !== 'boolean') throw Error('LAYOUT_INVALID');
  if (!Array.isArray(paths) || !paths.every(p => typeof p === 'string' && p.split('/').every(plainPart))) throw Error('LAYOUT_INVALID');
  const lower = paths.map(p => p.toLowerCase());
  const dir = p => p.slice(0, p.lastIndexOf('/') + 1);
  const name = p => p.slice(p.lastIndexOf('/') + 1);
  const problems = [];
  const caspar = lower.filter(p => p.startsWith('runtime/caspar/') && name(p) === 'casparcg.exe');
  if (!caspar.length) problems.push('CASPAR_MISSING');
  else if (caspar.length > 1) problems.push('CASPAR_NOT_UNIQUE');
  const casparDirs = new Set(caspar.map(dir));
  if (lower.some(p => name(p) === 'opengl32.dll' && casparDirs.has(dir(p)))) problems.push('MESA_BESIDE_CASPAR');
  if (!lower.includes('runtime/mesa/opengl32.dll')) problems.push('MESA_MISSING');
  if (!lower.includes('runtime/ndi/processing.ndi.lib.x64.dll')) problems.push('NDI_RUNTIME_MISSING');
  if (withVcRedist && !lower.includes('runtime/vcredist/vc_redist.x64.exe')) problems.push('VC_REDIST_MISSING');
  if (!withVcRedist && lower.some(p => p.startsWith('runtime/vcredist/') || VC_REDIST_NAME.test(name(p)))) problems.push('VC_REDIST_PRESENT');
  return problems;
}

module.exports = { COMPONENTS, componentsFor, carriesVcRedist, NDI_TRADEMARK, NDI_LINK, renderNotices, checkRuntimeLayout };
