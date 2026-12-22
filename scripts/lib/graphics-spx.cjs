'use strict';
// The SPX project of a school year and the rundown of each game with graphics, kept by the Engine so he never makes one.
// Only files this PC wrote are changed or taken away, and nothing he typed for a game is in them. ADR: docs/adr/graphics.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { graphicData } = require('./graphics-lineup.cjs');

const MOUNT = '/piraiders-graphics/', FILE = /^\/templates\/piraiders-graphics\/([a-f0-9]{64})\/(.+)$/;
const KEPT = 'PiRaiders keeps this file. It is written again when the game’s graphics change.';
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
// A name SPX and Windows both take.
const fileName = text => text.normalize('NFC').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 90).trim();

// As SPX itself reads an OGraf's fields (addOgrafTemplateToProfile in routes/routes-application.js).
function spxField(field, value) {
  const ftype = field.kind !== 'textfield' ? field.kind : field.type === 'boolean' ? 'checkbox' : field.type === 'string' ? 'textfield' : 'number';
  return { field: field.name, ftype, title: field.label, value: field.type === 'boolean' ? (value ? '1' : '0') : String(value ?? ''), ...(field.choices ? { items: field.choices.map(choice => ({ text: choice.label, value: choice.value })) } : {}) };
}
function spxItem(row) {
  const graphic = row.graphic, data = graphicData(graphic, row.item), base = MOUNT + graphic.sha256 + '/';
  const fields = graphic.fields.map(field => spxField(field, data[field.name]));
  return { description: row.name, playserver: 'OVERLAY', playchannel: '1', playlayer: '1', webplayout: '1', out: 'manual', uicolor: '0', dataformat: 'json', steps: 1, onair: 'false',
    DataFields: fields.length ? fields : [{ ftype: 'instruction', value: 'No editable fields' }], relpath: base + graphic.manifest,
    ografProps: { id: graphic.id, version: graphic.version, graphicPath: base + graphic.main } };
}
async function readOwn(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error?.code === 'ENOENT') return null; return { unreadable: true }; } }
async function writeWhole(file, value) {
  const temp = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try { await fs.writeFile(temp, JSON.stringify(value, null, 2), { flag: 'wx' }); await fs.rename(temp, file); } catch (error) { await fs.rm(temp, { force: true }).catch(() => {}); throw error; }
}

/** games: [{ game, year, date, name, rows }], rows: its graphics that are ready, as the graphics exchange's `games` answers them. */
async function keepSpxProjects({ folder, games, stopped = () => false }) {
  const years = new Map();
  for (const game of games) if (game.rows.length) { if (!years.has(game.year)) years.set(game.year, []); years.get(game.year).push(game); }
  let known = []; try { known = (await fs.readdir(folder)).filter(name => /^PiRaiders \d{4}-\d{4}$/.test(name)); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  for (const year of new Set([...years.keys(), ...known.map(name => name.slice(10))])) {
    const project = path.join(folder, 'PiRaiders ' + year), data = path.join(project, 'data'), profileFile = path.join(project, 'profile.json'), profile = await readOwn(profileFile);
    // A project of that name he made himself stays his.
    if (profile && !profile.piraiders) continue;
    if (!profile) {
      // An empty folder is one this PC began and could not finish; the profile comes first, so it is known as its own.
      const inside = await fs.readdir(project).catch(error => { if (error?.code === 'ENOENT') return []; throw error; });
      if (inside.some(name => !/^profile\.json\.[a-f0-9]{12}\.tmp$/.test(name))) continue;
      await fs.mkdir(project, { recursive: true });
      await writeWhole(profileFile, { warning: KEPT, projectFormat: 'OGRAF', templates: [], piraiders: { source: null } });
    }
    await fs.mkdir(data, { recursive: true });
    const own = new Map();
    for (const name of (await fs.readdir(data)).filter(value => value.endsWith('.json'))) own.set(name, await readOwn(path.join(data, name)));
    const keep = new Set(), all = [];
    for (const game of years.get(year) || []) {
      if (stopped()) return;
      const templates = game.rows.map(row => ({ ...spxItem(row), itemID: String(parseInt(digest([game.game, row.id]).slice(0, 12), 16)) })), source = digest(templates), title = fileName(game.date + ' ' + game.name) || 'Game';
      all.push(...templates);
      let name; for (let n = 1; ; n++) { name = title + (n > 1 ? ' ' + n : '') + '.json'; if (!keep.has(name) && (!own.has(name) || own.get(name)?.piraiders?.game === game.game)) break; }
      keep.add(name);
      if (own.get(name)?.piraiders?.source !== source) await writeWhole(path.join(data, name), { warning: KEPT, updated: new Date().toISOString(), projectFormat: 'OGRAF', templates, project: 'PiRaiders ' + year, rundown: name.slice(0, -5), piraiders: { game: game.game, source } });
    }
    for (const [name, value] of own) if (!keep.has(name) && value?.piraiders?.game) await fs.rm(path.join(data, name), { force: true });
    const templates = [...new Map(all.map(({ itemID, ...template }) => [template.relpath, template])).values()], source = digest(templates);
    if (profile?.piraiders?.source !== source) await writeWhole(profileFile, { warning: KEPT, projectFormat: 'OGRAF', templates, piraiders: { source } });
  }
}

/** The packages' files for SPX's own pages and renderer, beside its other templates. `graphic(sha)`: the store's record. */
function createSpxGraphicFiles(graphic) {
  return async (req, res, next) => {
    let found; try { found = FILE.exec(decodeURIComponent(req.path)); } catch { found = null; }
    if (!found || !['GET', 'HEAD'].includes(req.method)) return next();
    const record = await graphic(found[1]), file = record?.files.find(value => value.path === found[2]);
    if (!file) return res.sendStatus(404);
    res.sendFile(path.join(record.folder, ...file.path.split('/')), { dotfiles: 'allow', cacheControl: false }, error => { if (error && !res.headersSent) res.sendStatus(404); });
  };
}
module.exports = { keepSpxProjects, createSpxGraphicFiles, SPX_GRAPHICS: MOUNT };
