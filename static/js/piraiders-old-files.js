'use strict';
// Clear out old files (Library), and the line on Game Day that last season's files are still here. The PC lists them;
// nothing is deleted before he ticked it here and confirmed. ADR: docs/adr/clear-out.md
(() => {
  const P = window.PiRaidersPage, words = window.PiRaidersWords, $ = id => document.getElementById(id);
  const whole = value => Number.isSafeInteger(value) && value >= 0;
  const KIND = { pictures: 'Pictures', video: 'Video', graphic: 'Graphic' };
  const GROUP = { season: 'Last season', unused: 'This season, not used by a coming game' };
  const valid = row => row && /^old-[a-f0-9]{40}$/.test(row.id) && Object.hasOwn(GROUP, row.group) && Object.hasOwn(KIND, row.kind) && whole(row.bytes) && (row.name === null || typeof row.name === 'string');
  const size = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : bytes >= 1e6 ? Math.round(bytes / 1e6) + ' MB' : Math.max(1, Math.round(bytes / 1e3)) + ' KB';
  const count = number => number === 1 ? '1 item' : number + ' items';
  const filesOf = value => Array.isArray(value?.files) ? value.files.filter(valid) : [];

  if ($('old-season')) {
    if (!P.sourceMode) return;
    const look = P.every(30 * 60000, async () => { const value = await P.api('clear-out').catch(() => null); if (value?.ok && value.clearOut.reading) setTimeout(() => void look(), 5000); else if (value?.ok) $('old-season').hidden = value.clearOut.here !== true || !filesOf(value.clearOut).some(row => row.group === 'season'); });
    return;
  }
  if (!$('old-files') || !P.sourceMode) return;

  let files = [], shown = null, here = true, asked = false, clearing = false, finishing = false, answer = '';
  const ticked = new Set();
  const chosen = () => files.filter(row => ticked.has(row.id));
  const total = rows => size(rows.reduce((sum, row) => sum + row.bytes, 0));
  function box(text, checked, change, about) {
    const label = document.createElement('label'), input = document.createElement('input'), name = document.createElement('span');
    label.className = 'choice'; input.type = 'checkbox'; input.checked = checked; input.disabled = !here || asked || clearing; input.addEventListener('change', () => change(input.checked)); name.textContent = text; label.append(input, name);
    if (about) { const more = document.createElement('span'); more.textContent = about; label.append(more); }
    return label;
  }
  function draw() {
    const key = JSON.stringify([files, here, asked, clearing]);
    if (key !== shown) {
      shown = key; const focused = document.activeElement?.dataset?.old;
      $('old-groups').replaceChildren(...Object.entries(GROUP).flatMap(([group, title]) => {
        const rows = files.filter(row => row.group === group); if (!rows.length) return [];
        const set = document.createElement('fieldset'), legend = document.createElement('legend'), list = document.createElement('ul');
        set.className = 'old-group'; list.className = 'library-list old-list'; legend.textContent = title + ' · ' + count(rows.length) + ', ' + total(rows);
        const all = box('Tick all of these', rows.every(row => ticked.has(row.id)), on => { for (const row of rows) { if (on) ticked.add(row.id); else ticked.delete(row.id); } sync(); }); all.firstChild.dataset.old = all.firstChild.dataset.group = group;
        list.append(...rows.map(row => {
          const item = document.createElement('li'), label = box(row.name || 'No name kept', ticked.has(row.id), on => { if (on) ticked.add(row.id); else ticked.delete(row.id); sync(); }, KIND[row.kind] + ' · ' + size(row.bytes));
          label.firstChild.dataset.old = row.id; item.append(label); return item;
        }));
        set.append(legend, all, list); return [set];
      }));
      if (focused) $('old-groups').querySelector('[data-old="' + focused + '"]')?.focus();
    }
    sync();
  }
  function sync() {
    const rows = chosen();
    for (const input of $('old-groups').querySelectorAll('input')) input.checked = input.dataset.group ? files.filter(row => row.group === input.dataset.group).every(row => ticked.has(row.id)) : ticked.has(input.dataset.old);
    $('old-actions').hidden = !files.length || !here || asked || clearing; $('old-delete').disabled = !rows.length;
    P.setText('old-delete', rows.length ? 'Delete ' + count(rows.length) + ', ' + total(rows) + '…' : 'Delete ticked files…');
    $('old-confirm').hidden = !asked;
  }
  function said(last) {
    if (!last) return '';
    const left = last.asked - last.cleared, done = last.cleared ? count(last.cleared) + ' deleted, ' + size(last.bytes) + ' freed.' : 'Nothing was deleted.';
    return done + (last.code ? ' ' + words.say(words.COMMAND, last.code) : left ? ' ' + (left === 1 ? '1 item stayed' : left + ' items stayed') + ', because a file is open or needed after all.' : '');
  }
  const again = P.every(15000, async () => {
    const value = await P.read('clear-out').catch(() => null), now = value?.ok ? value.clearOut : null;
    if (!now) { P.setText('old-note', words.say(words.COMMAND, value?.code, 'This list could not be read. PiRaiders tries again by itself.')); return; }
    here = now.here === true; finishing ||= clearing; clearing = now.clearing === true;
    if (clearing) { P.setText('old-note', 'Deleting…'); draw(); setTimeout(() => void again(), 2000); return; }
    if (now.reading) { P.setText('old-note', 'Checking the files on this PC…'); setTimeout(() => void again(), 2000); return; }
    // The question stands for the files he was asked about: one that is no longer offered takes the question back.
    files = filesOf(now); for (const id of [...ticked]) if (!files.some(row => row.id === id)) { ticked.delete(id); if (asked) { asked = false; $('old-heading').focus(); answer = 'The list changed, so nothing was deleted. Look at it again.'; } }
    if (finishing) { finishing = false; answer = said(now.last); }
    draw();
    P.setText('old-note', [answer, now.code ? words.say(words.COMMAND, now.code) : !files.length ? 'No old files are on this PC.' : !here ? words.COMMAND.CLEAR_OUT_LOCAL_ONLY : whole(now.more) && now.more ? 'The first ' + files.length + ' are listed. The rest follow once these are gone.' : ''].filter(Boolean).join(' '));
  });
  function ask(on) {
    asked = on; answer = '';
    if (on) P.setText('old-question', 'Delete ' + count(chosen().length) + ' (' + total(chosen()) + ') from this PC? The files in Google Drive stay as they are.');
    draw(); $(on ? 'old-question' : 'old-delete').focus();
  }
  $('old-delete').addEventListener('click', () => ask(true));
  $('old-no').addEventListener('click', () => ask(false));
  $('old-confirm').addEventListener('keydown', event => { if (event.key === 'Escape') ask(false); });
  $('old-yes').addEventListener('click', async () => {
    const ids = chosen().map(row => row.id); if (!ids.length || clearing) return;
    asked = false; clearing = true; draw(); P.setText('old-note', 'Deleting…'); $('old-heading').focus();
    const value = await P.read('clear-out', { files: ids }, true).catch(error => ({ ok: false, code: error.code }));
    if (value.ok) ticked.clear(); else { clearing = finishing = false; answer = words.say(words.COMMAND, value.code); draw(); P.setText('old-note', answer); }
    void again();
  });
})();
