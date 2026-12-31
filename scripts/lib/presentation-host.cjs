'use strict';
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Server } = require('socket.io');
const { SlideshowController, GRAPHIC_CODES } = require('./slideshow-controller.cjs');
const { createPresentationMedia, snapshotPaths } = require('./lineup-media.cjs');
const { noTable } = require('./graphics-media.cjs');
const ACTIONS = new Set(['launch', 'next', 'previous', 'auto', 'manual', 'toggle-auto', 'pattern', 'delay', 'stop']);
const ERROR_CODES = new Set(['INVALID_SOURCE', 'INVALID_TRANSITION', 'INVALID_SIGNAL', 'LOAD_FAILED', 'LOAD_TIMEOUT',
  'INVALID_PAYLOAD', 'CANCELED', 'DISPOSED', 'TRANSITION_FAILED', 'BUSY', 'PROTOCOL_ERROR', ...GRAPHIC_CODES]);
const SESSION_CODES = new Set(['DISCONNECTED','SESSION_TIMEOUT','PROTOCOL_ERROR','BLACK_UNVERIFIED','FEEDBACK_UNVERIFIED','CANCELED','CLOSED','LISTEN_FAILED']);
// Issue #353: how long the page may be silent. What it shows stays on meanwhile, so a page that hangs for some seconds, also
// under a picture while three outputs start, is no reason to drop the output; a Stop is waited for less long. On a page that slow every step of a graphic ends
// late, so its answer gets GRAPHIC_MORE_MS more than a picture's. ADR: docs/adr/graphics.md
const VIDEO_END_MS = 500;   // Caspar itself goes black after the last picture; the rest follows once it surely has
const PAGE_SHOWS_MS = 150;  // from asked for or painted to seen on the output: what was on stays until then
const PING_MS = 1000, SILENCE_MS = 10000, STOP_SILENCE_MS = 1500, GRAPHIC_STOP_SILENCE_MS = 3000, GRAPHIC_MORE_MS = 8000;
const LOGO=/^\/piraiders-logos\/([A-Z0-9]{1,12})\.png(?:\?.*)?$/;
// Issue #333: one picture for each output, which names it. ADR: docs/adr/game-outputs.md
const PATTERN_ROOT = '/piraiders/media/test-pattern/', patternFile = output => 'output-' + output + '.png';
// The weather delay notice: what it says now, and its picture by a name that is never used twice. ADR: docs/adr/weather-delay.md
const DELAY_ROOT = '/piraiders/media/weather-delay/';
const TEMPLATE_ROOT = '/templates/piraiders/slideshow/';
const ASSETS = new Map([['SLIDESHOW.html','text/html; charset=utf-8'], ['slideshow-renderer.js','text/javascript; charset=utf-8'],
  ['slideshow.css','text/css; charset=utf-8'], ['template-interface.js','text/javascript; charset=utf-8'], ['presentation-client.js','text/javascript; charset=utf-8'], ['graphic-layer.js','text/javascript; charset=utf-8'], ['delay-layer.js','text/javascript; charset=utf-8']]);
function record(value) { return !!value && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value)); }
function exact(value, keys) { return record(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
function known(value, keys) { return record(value) && Reflect.ownKeys(value).every(key => keys.includes(key)); }
function fail(code) { const error = new Error('Presentation ' + code); error.code = code; return error; }
function invalid() { throw fail('INVALID_OPTIONS'); }
function loopback(address) { return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address); }
function result(action, code) { return Object.freeze({ action: ACTIONS.has(action) ? action : null, ok:false, code }); }
function sameSecret(actual, expected) {
  if (typeof actual !== 'string') return false;
  const value = Buffer.from(actual), reference = Buffer.from(expected);
  return value.length === reference.length && crypto.timingSafeEqual(value, reference);
}
/** Trusted Node API only. No browser-originated control, filesystem scan or sender. */
async function createPresentationHost(raw = {}) {
  if (!known(raw, ['snapshotDir','port','commandTimeoutMs','prepareTimeoutMs','controllerOptions','readLogo','readNotice','onLost','onPage','player'])) invalid();
  const { snapshotDir, port = 0, commandTimeoutMs = 12000, prepareTimeoutMs = 30000, controllerOptions = {}, readLogo, readNotice, onLost, onPage, player } = raw;
  if ((readLogo !== undefined && typeof readLogo !== 'function') || (readNotice !== undefined && typeof readNotice !== 'function') || (onLost !== undefined && typeof onLost !== 'function') || (onPage !== undefined && typeof onPage !== 'function') ||
      (player !== undefined && (typeof player?.play !== 'function' || typeof player.clear !== 'function'))) invalid();
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535 || !Number.isSafeInteger(commandTimeoutMs) || commandTimeoutMs < 100 || commandTimeoutMs > 59000 ||
      !Number.isSafeInteger(prepareTimeoutMs) || prepareTimeoutMs < 100 || prepareTimeoutMs > 120000 ||
      !known(controllerOptions, ['mode','intervalMs','transition','maxQueue'])) invalid();
  // Normalize/copy settings before any network bind, without accepting injected
  // renderer/scheduler/deck objects through the public configuration boundary.
  let settings;
  try {
    const probe = new SlideshowController({ ...controllerOptions, deck:{ id:'validation', slides:[{id:'validation',src:'validation'}] },
      renderer:{ show() {}, black() {} }, handlerTimeoutMs:commandTimeoutMs + 500 });
    settings = { mode:probe.mode, intervalMs:probe.intervalMs, transition:probe.transition, maxQueue:probe.maxQueue };
    await probe.close();
  } catch { invalid(); }
  const graphicTimeoutMs = Math.min(59000, commandTimeoutMs + GRAPHIC_MORE_MS);
  const token = crypto.randomBytes(32).toString('base64url'), cookieValue = crypto.randomBytes(32).toString('base64url');
  const cookieName = 'piraidersPresentation_' + crypto.randomBytes(6).toString('hex');
  let origin = '', closed = false, closePromise, socket = null, epoch = null, ready = false, initTimer;
  let silence, graphicOn = false;
  // What the app's log gets of a page: that it was slow or lost, and that its picture is back. Fixed words and numbers only.
  let lastAnswer = 0, stops = 0, delays = 0, again = null;
  const note = (code, fields) => { try { onPage?.(code, fields); } catch { /* The output plays on. */ } };
  const silentMs = () => Math.round(performance.now() - lastAnswer);
  const doing = () => { const operation = pending.values().next().value, now = controller.snapshot().state; return operation?.type || (/^[a-z]+$/.test(now) ? now : 'unknown'); };
  let presentation = 'unverified', lastError = null, serial = 0, controller, invalidating = false;
  const pending = new Map(), connections = new Set(), assets = new Map(), patterns = new Map();
  function trusted(req, requireOrigin = false) {
    const site = req.headers['sec-fetch-site'];
    return loopback(req.socket?.remoteAddress) && req.headers.host === origin.slice('http://'.length) &&
      (!requireOrigin || req.headers.origin === origin) && (req.headers.origin === undefined || req.headers.origin === origin) &&
      (site === undefined || site === 'same-origin' || site === 'none');
  }
  // Caspar's CEF disables web security and omits Origin on same-origin fetch.
  // This POST-only alternate proof requires browser-controlled Fetch Metadata,
  // a non-safelisted marker and the private bearer; wrong Origins never fall back.
  // WebSocket admission continues to require trusted(req, true).
  function bootstrapTrusted(req) {
    return trusted(req,true) || (trusted(req) && req.headers.origin === undefined &&
      req.headers['x-piraiders-bootstrap'] === '1' && req.headers['sec-fetch-site'] === 'same-origin' &&
      req.headers['sec-fetch-mode'] === 'cors' && req.headers['sec-fetch-dest'] === 'empty');
  }
  function cookie(req) {
    const entries = typeof req.headers.cookie === 'string' ? req.headers.cookie.split(';').map(value => value.trim()).filter(value => value.startsWith(cookieName + '=')) : [];
    return entries.length === 1 && sameSecret(entries[0].slice(cookieName.length + 1), cookieValue);
  }
  const authorize = req => !closed && trusted(req) && cookie(req);
  const initial = await createPresentationMedia({ snapshotDir, authorize });
  let activeMedia = {handler:initial,refs:0,retiring:false};
  const registry = new Map([[initial.deck.id,activeMedia]]);
  // Every graphic this output was given, by its address; the page may ask for its files as long as it is open.
  const graphics = new Map(), videos = new Map();
  const addGraphics = handler => { for (const graphic of handler.graphics || []) graphics.set(graphic.deck.id,graphic); for (const video of handler.videos || []) videos.set(video.deck.id,video.spec); };
  addGraphics(initial);
  // What each graphic's fields hold now, by its item: the page gets them with every Play.
  const graphicValues = new Map(), typedAt = new Map();
  let typedCount = 0;
  // A reload brings each graphic's newest values, except where someone updated it since that reload was asked for.
  // Returns the way back, for a reload that is then refused.
  function takeValues(handler, since) {
    const was = new Map();
    for (const { spec } of handler.graphics || []) if (!(typedAt.get(spec.item) > since)) { was.set(spec, graphicValues.get(spec.item)); graphicValues.set(spec.item, spec.data); }
    return () => { for (const [spec, values] of was) if (graphicValues.get(spec.item) === spec.data) { if (values) graphicValues.set(spec.item, values); else graphicValues.delete(spec.item); } };
  }
  takeValues(initial, 0);
  let reloadGeneration = 0, reloadJob = null, reloadState = 'idle', reloadLastError = null;
  let feedbackIntent = null, feedbackFlight = null, feedbackScheduled = false;
  const reloadResult = (ok,code) => Object.freeze({action:'reload',ok,...(code?{code}:{})});
  function progress() {
    if (feedbackScheduled) return;
    feedbackScheduled = true;
    queueMicrotask(() => { feedbackScheduled = false; flushFeedback(); });
  }
  function currentIntent(intent) { return !closed && intent.owner === controller && intent.epoch === epoch && intent.generation === reloadGeneration; }
  function flushFeedback() {
    if (feedbackFlight) {
      if (!feedbackFlight.done || (feedbackFlight.owner === controller && controller.snapshot().outstandingRenders)) return;
      feedbackFlight = null;
    }
    const intent = feedbackIntent;
    if (!intent) return;
    if (!currentIntent(intent) || !ready || controller.snapshot().state !== 'playing' || presentation !== 'frame') { feedbackIntent = null; return; }
    // No polling or retry loop: progress events wake an admission blocked by the
    // controller's bounded normal queue. Only the latest intent is retained.
    if (controller.snapshot().queued >= controller.maxQueue) return;
    feedbackIntent = null;
    const flight = {...intent,abort:new AbortController(),done:false}; feedbackFlight = flight;
    Promise.resolve(controller.setReloadState(intent.state,{signal:flight.abort.signal})).then(value => {
      flight.done = true;
      if (value.code === 'BUSY' && currentIntent(intent) && !feedbackIntent) feedbackIntent = intent;
      if (value.code !== 'BUSY') progress();
    }, () => { flight.done = true; if (currentIntent(intent)) invalidate('PROTOCOL_ERROR'); });
  }
  function feedback(state) {
    feedbackIntent = {state,owner:controller,epoch,generation:reloadGeneration}; progress();
  }
  function clearFeedback() {
    feedbackIntent = null;
    feedbackFlight?.abort.abort();
    progress();
  }
  function collect(entry) {
    if (entry?.retiring && !entry.refs) {
      if (registry.get(entry.handler.deck.id) === entry) registry.delete(entry.handler.deck.id);
      entry.handler.close();
    }
    const job = reloadJob;
    if (job && job.finished && job.verificationSettled && job.activationSettled &&
        ![...registry.values()].some(value => value.retiring && value.refs)) {
      reloadJob = null; reloadState = 'idle';
    } else if (job && job.finished && job.verificationSettled && job.activationSettled) reloadState = 'retiring';
  }
  function finishReload(job,ok,code) {
    if (job.finished) return;
    job.finished = true; clearTimeout(job.timer);
    reloadLastError = ok ? null : code;
    job.resolve(reloadResult(ok,code));
    collect();
  }
  function cancelReload(code = 'CANCELLED') {
    reloadGeneration++; clearFeedback();
    const job = reloadJob;
    if (job && !job.finished) {
      reloadState = 'cancelling'; job.abort.abort();
      finishReload(job,false,code);
    }
  }
  function jobCurrent(job) { return !closed && !job.finished && job.generation === reloadGeneration && job.owner === controller && job.epoch === epoch; }
  function reloadSnapshot(candidateDir,options={}) {
    if(!known(options,['canCommit'])||(options.canCommit!==undefined&&typeof options.canCommit!=='function'))return Promise.resolve(reloadResult(false,'INVALID_SNAPSHOT'));
    const canCommit=options.canCommit;
    function admitted(){if(canCommit===undefined)return true;try{const value=canCommit();if(value&&typeof value.then==='function')Promise.resolve(value).catch(()=>{});return value===true;}catch{return false;}}
    if (closed) return Promise.resolve(reloadResult(false,'CLOSED'));
    if (!snapshotPaths(candidateDir)) return Promise.resolve(reloadResult(false,'INVALID_SNAPSHOT'));
    if (reloadJob) return Promise.resolve(reloadResult(false,'BUSY'));
    const job = {typedCount,generation:++reloadGeneration,owner:controller,epoch,abort:new AbortController(),finished:false,
      verificationSettled:false,activationSettled:true,candidate:null};
    const promise = new Promise(resolve => { job.resolve = resolve; });
    reloadJob = job; reloadState = 'verifying'; reloadLastError = null;
    job.timer = setTimeout(() => { if (reloadJob === job && !job.finished) { cancelReload('PREPARE_TIMEOUT'); feedback('failed'); } },prepareTimeoutMs);
    feedback('loading');
    void (async () => {
      let handler;
      try {
        try { handler = await createPresentationMedia({snapshotDir:candidateDir,authorize,signal:job.abort.signal}); }
        finally { job.verificationSettled = true; clearTimeout(job.timer); }
        if (!jobCurrent(job)) { handler.close(); return; }
        // UUIDs name immutable versions. Never overwrite a route owner even if
        // a caller mutates a cache manifest consistently and keeps its UUID.
        if (handler.deck.id === activeMedia.handler.deck.id) {
          const identical = JSON.stringify(handler.deck) === JSON.stringify(activeMedia.handler.deck);
          if (identical && handler.graphics?.some(({ spec }) => JSON.stringify(valuesOf(spec)) !== JSON.stringify(spec.data))) {
            if (!admitted()) { handler.close(); feedback('failed'); finishReload(job,false,'ADMISSION_DENIED'); return; }
            takeValues(handler,job.typedCount); await tellGraphic(() => true);
          }
          handler.close(); if (!jobCurrent(job)) return; feedback(identical?'complete':'failed');
          finishReload(job,identical,identical?undefined:'SNAPSHOT_CONFLICT'); return;
        }
        if(!admitted()){handler.close();feedback('failed');finishReload(job,false,'ADMISSION_DENIED');return;}
        if (registry.size >= 2 || registry.has(handler.deck.id)) { handler.close(); feedback('failed'); finishReload(job,false,'BUSY'); return; }
        const entry = {handler,refs:0,retiring:false}; job.candidate = entry;
        registry.set(handler.deck.id,entry); addGraphics(handler); reloadState = 'activating';
        job.activationSettled = false;
        // The new values count from the moment the deck does, so a press before that still shows the old ones.
        let outcome, undo = null;
        const commit = () => { if (!admitted()) return false; undo ||= takeValues(handler,job.typedCount); return true; };
        try { outcome = await job.owner.replaceDeck(handler.deck,{signal:job.abort.signal,canCommit:commit}); }
        finally { job.activationSettled = true; }
        if (outcome.ok && jobCurrent(job)) {
          const previous = activeMedia; activeMedia = entry; previous.retiring = true; collect(previous);
          feedback('complete'); finishReload(job,true);
        } else {
          undo?.(); entry.retiring = true; collect(entry);
          if (jobCurrent(job)) { feedback('failed'); finishReload(job,false,outcome.code || 'RENDER_FAILED'); }
        }
      } catch {
        if (handler && (!job.candidate || job.candidate !== activeMedia)) {
          if (job.candidate) { job.candidate.retiring = true; collect(job.candidate); } else handler.close();
        }
        if (jobCurrent(job)) { feedback('failed'); finishReload(job,false,'PREPARE_FAILED'); }
      } finally {
        job.verificationSettled = true;
        if (job.candidate && job.candidate !== activeMedia) { job.candidate.retiring = true; collect(job.candidate); }
        collect();
      }
    })();
    return promise;
  }
  function settle(id, error) {
    const operation = pending.get(id); if (!operation) return;
    pending.delete(id); clearTimeout(operation.timer); operation.signal?.removeEventListener('abort', operation.abort);
    if (operation.media) { operation.media.refs--; collect(operation.media); }
    if (error) operation.reject(error); else operation.resolve();
    progress();
  }
  function graphicAt(src) { return graphics.get(src.split('/')[3])?.spec ?? null; }
  function valuesOf(spec) { return graphicValues.get(spec.item) ?? spec.data; }
  // A standings graphic whose table was taken back since the game was built: its press fails and what is on stays.
  const tableGone = spec => spec.table() && noTable(valuesOf(spec));
  const refuses = slide => { const spec = graphicAt(slide.src); return spec && tableGone(spec) ? 'GRAPHIC_NO_STANDINGS' : null; };
  // The output's CasparCG plays a video above this page. What was on stays until the video is there, and the video until the
  // next thing is. ADR: docs/adr/videos.md
  let videoOn = null, videoStarts = null, videoEnd = null;
  async function showVideo(spec, signal) {
    if (!player) throw fail('VIDEO_NOT_PLAYED');
    await player.play(spec, signal);
    // A Stop meanwhile must not find a patient Engine: what was on would come back from under the video for as long.
    const own = videoStarts = { signal }; heard(); signal.addEventListener('abort', heard, { once: true });
    // Until the page under it is black nothing else may count on it, and a press that is taken back shows the page again.
    const startedAt = performance.now();
    try {
      // Over a picture: that one stays until the video's first is seen, or black comes between them.
      if (videoOn === null) await new Promise(resolve => setTimeout(resolve, PAGE_SHOWS_MS));
      if (signal.aborted) throw fail('CANCELED');
      await rpc('clear', {}, signal);
    } catch (error) { await clearVideo(); throw error; } finally { signal.removeEventListener('abort', heard); if (videoStarts === own) videoStarts = null; }
    clearTimeout(videoEnd); videoOn = own; heard();
    if (spec.atEnd !== 'black') return;
    const over = () => { videoEnd = null; void controller.endSlide(() => videoOn === own).then(value => { if (value.code === 'BUSY' && videoOn === own) videoEnd = setTimeout(over, 100); }); };
    videoEnd = setTimeout(over, Math.max(0, spec.durationMs + VIDEO_END_MS - (performance.now() - startedAt)));
  }
  function clearVideo() { clearTimeout(videoEnd); videoEnd = null; videoOn = null; return player ? player.clear() : Promise.resolve(); }
  // Anything of the page's own takes the video off once it is there.
  const overVideo = async (work, signal) => {
    await work; if (!videoOn) return clearVideo();
    await new Promise(resolve => setTimeout(resolve, PAGE_SHOWS_MS));
    // Taken back meanwhile, so what came instead has the say over the video.
    if (signal.aborted) throw fail('CANCELED');
    await clearVideo(); heard();
  };
  function showSlide({ slide, transition, kept, signal }) {
    const video = videos.get(slide.src.split('/')[3]);
    if (video) return kept ? Promise.resolve() : showVideo(video, signal);
    return overVideo(showOnPage({ slide, transition, kept, signal }), signal);
  }
  function showOnPage({ slide, transition, kept, signal }) {
    const spec = graphicAt(slide.src);
    // A graphic that stays on through a reload is not played again.
    // Taken back while its press waited its turn, or while it stays on through a reload.
    const why = refuses(slide); if (why) { if (kept) return Promise.resolve(); throw Object.assign(Error(why), { code: why }); }
    if (spec && kept) return rpc('update', {data:valuesOf(spec)}, signal);
    return spec ? rpc('graphic', {src:slide.src,tag:spec.tag,data:valuesOf(spec)}, signal) : rpc('show', {src:slide.src,transition}, signal);
  }
  /** New values for one graphic: kept for its next Play, and on the output now when it is showing. */
  function updateGraphic(item, data) {
    if (typeof item !== 'string' || !record(data)) return Promise.resolve(result(null,'INVALID_COMMAND'));
    if (closed) return Promise.resolve(result(null,'CLOSED'));
    graphicValues.set(item,Object.freeze({...data})); typedAt.set(item,++typedCount);
    // Told in turn behind a press that is still going, so a graphic that is just playing in gets it too.
    return tellGraphic(spec => spec.item === item);
  }
  function tellGraphic(wanted) {
    if (!ready) return Promise.resolve(Object.freeze({action:'update',ok:true}));
    let why = null;
    return controller.updateSlide(slide => { const spec = graphicAt(slide.src); if (!spec || !wanted(spec)) return null; why = refuses(slide); return why ? null : valuesOf(spec); })
      .then(value => why ? Object.freeze({ ...value, ok: false, code: why }) : value);
  }
  function newController(deck = activeMedia.handler.deck, mode = settings.mode) {
    const instance = new SlideshowController({ ...settings, mode, deck, handlerTimeoutMs:graphicTimeoutMs + 500,
      renderer:{ show:showSlide, refuses, pattern:({ output, transition, signal }) => overVideo(rpc('show', {src:PATTERN_ROOT + patternFile(output),transition}, signal), signal), ...(readNotice ? { delay:({ signal }) => overVideo(rpc('delay', {}, signal), signal) } : {}), update:({ data, signal }) => rpc('update', {data}, signal), black:({signal}) => Promise.all([rpc('black', {}, signal), clearVideo()]),
        // The page is black under a video already. A Stop may come over this, which it may not over another black.
        end:({signal}) => Promise.all([rpc('clear', {}, signal, { ending:true }), clearVideo()]), feedback:({signal,...value}) => rpc('feedback',value,signal) } });
    instance.on('change', () => { if (controller === instance) progress(); });
    instance.on('fault', () => { if (controller === instance && !closed) invalidate('SESSION_TIMEOUT'); });
    return instance;
  }
  // A graphic counts from its press until something else is on.
  const graphicNear = () => graphicOn || [...pending.values()].some(operation => operation.type === 'graphic');
  // Under a video the page is black anyway: one that is slow to answer is no reason to take the video off.
  // That holds once CasparCG plays it, before the page has said that it is black.
  const patient = () => videoOn !== null || (videoStarts !== null && !videoStarts.signal.aborted) || graphicNear();
  function answered() { if (silentMs() > PING_MS + STOP_SILENCE_MS) note('OUTPUT_PAGE_SLOW',{silentMs:silentMs(),during:doing()}); lastAnswer = performance.now(); heard(); }
  // Any answer of the page starts the wait again, and so does a press.
  function heard() {
    clearTimeout(silence); const heardFrom = socket; if (!heardFrom) return;
    const stopping = stops > 0 || [...pending.values()].some(operation => operation.type === 'black');
    const ms = PING_MS + (!stopping ? SILENCE_MS : patient() ? GRAPHIC_STOP_SILENCE_MS : STOP_SILENCE_MS), due = performance.now() + ms;
    // This timer coming late means that the Engine itself was held up, and the log says so.
    silence = setTimeout(() => { if (socket === heardFrom) invalidate('DISCONNECTED',performance.now() - due > 1000 ? 'engine-busy' : 'silent'); }, ms);
  }
  // A lost page takes its picture or weather delay with it, not what the crew asked for: the page opened in its place shows it
  // again, unless a Stop was pressed. A delay that was on its way goes before the picture it was to cover. A graphic or a video may be what held the page, and a test pattern never starts by itself.
  function whatWasOn() {
    if (stops > 0) return null;
    const { state, slide } = controller.snapshot();
    if (state === 'delay' || delays > 0) return { delay:true };
    if (state !== 'playing') return again;   // lost once more before its picture was back
    return !graphicAt(slide.src) && !videos.has(slide.src.split('/')[3]) ? { id:slide.id } : null;
  }
  function showAgain() {
    const what = again; if (!what || closed) return;
    void (what.delay ? controller.dispatch('delay') : controller.showAgain(what.id)).then(value => {
      if (again !== what) return;
      if (value.ok || ready) { again = null; note('OUTPUT_PICTURE_BACK',{ok:value.ok}); }
    });
  }
  function invalidate(code = 'DISCONNECTED', why = null) {
    if (invalidating) return;
    const lost = ready && !closed; clearTimeout(silence);
    if (lost) { again = onLost ? whatWasOn() : null; note('OUTPUT_PAGE_LOST',{why:why || String(code).toLowerCase().replaceAll('_','-'),silentMs:silentMs(),during:doing()}); } graphicOn = false; clearTimeout(videoEnd); videoEnd = null; videoOn = null;
    invalidating = true; cancelReload('CANCELLED'); lastError = SESSION_CODES.has(code) ? code : 'PROTOCOL_ERROR';
    const previous = socket; socket = null; epoch = null; ready = false; presentation = 'unverified'; clearTimeout(initTimer);
    for (const id of [...pending.keys()]) settle(id, fail(code));
    if (controller) {
      const deck = activeMedia.handler.deck, mode = controller.snapshot().mode;
      void controller.close();
      if (!closed) controller = newController(deck, mode);
    }
    if (previous) { previous.disconnect(true); if (previous.conn.readyState !== 'closed') previous.conn.close(); }
    invalidating = false;
    if (player) void player.clear().catch(() => {});   // the page starts black, so nothing may stand over it
    if (lost) onLost?.();
  }
  function rpc(type, frame, signal, { ending = false } = {}) {
    if (closed || !ready || !socket) return Promise.reject(fail(closed ? 'CLOSED' : 'NOT_READY'));
    if (signal.aborted) return Promise.reject(fail('CANCELED'));
    if (pending.size >= 2 || serial === Number.MAX_SAFE_INTEGER) { invalidate('PROTOCOL_ERROR'); return Promise.reject(fail('PROTOCOL_ERROR')); }
    const id = ++serial, current = socket, currentEpoch = epoch;
    const mediaEntry = type === 'show' ? registry.get(frame.src.split('/')[3]) : null;
    if (type === 'show' && !mediaEntry && !patterns.has(frame.src)) return Promise.reject(fail('INVALID_SOURCE'));
    return new Promise((resolve, reject) => {
      const operation = { type, ending, signal, resolve, reject, aborted:false, media:mediaEntry };
      if (mediaEntry) mediaEntry.refs++;
      operation.abort = () => {
        if (!pending.has(id) || operation.aborted) return;
        operation.aborted = true;
        if (type !== 'black') current.emit('cancel', {epoch:currentEpoch,id});
        else invalidate('CANCELED');
      };
      operation.timer = setTimeout(() => { if (socket === current && epoch === currentEpoch) invalidate('SESSION_TIMEOUT'); }, type === 'graphic' ? graphicTimeoutMs : commandTimeoutMs);
      pending.set(id, operation); signal.addEventListener('abort', operation.abort, {once:true});
      current.emit('command', {epoch:currentEpoch,id,type,...frame});
      heard();
    });
  }
  controller = newController();
  function headers(res) {
    res.setHeader('Cache-Control','private, no-store'); res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin'); res.setHeader('Referrer-Policy','no-referrer');
  }
  function empty(res, status) {
    if (res.destroyed || res.writableEnded) return;
    headers(res); res.statusCode = status; res.setHeader('Content-Length','0'); res.end();
  }
  const httpHandler = (req, res) => {
    // Catch all async work: HTTP clients never receive exception paths/tokens.
    void handle(req, res).catch(() => { if (res.headersSent) res.destroy(); else empty(res,503); });
  };
  const server = http.createServer({ maxHeaderSize:16384 }, httpHandler);
  server.maxConnections = 32; server.maxRequestsPerSocket = 64;
  server.headersTimeout = 5000; server.requestTimeout = 5000; server.keepAliveTimeout = 1000;
  server.setTimeout(15000, connection => connection.destroy());
  server.on('connection', connection => { connections.add(connection); connection.on('error', () => {}); connection.once('close', () => connections.delete(connection)); });
  server.on('clientError', (_error, connection) => connection.destroy());
  async function handle(req, res) {
    headers(res);
    if (closed) { empty(res,503); return; }
    if (!trusted(req)) { empty(res,403); return; }
    if (req.url === '/piraiders/session') {
      if (req.method !== 'POST') { res.setHeader('Allow','POST'); empty(res,405); return; }
      if (!bootstrapTrusted(req) || !sameSecret(req.headers.authorization, 'Bearer ' + token)) { empty(res,403); return; }
      if (req.headers['transfer-encoding'] !== undefined || (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) {
        res.setHeader('Connection','close'); empty(res,400); return;
      }
      res.setHeader('Set-Cookie', cookieName + '=' + cookieValue + '; Path=/piraiders/; HttpOnly; SameSite=Strict'); empty(res,204); return;
    }
    if (req.url.startsWith(PATTERN_ROOT)) {
      const bytes = patterns.get(req.url);
      if (!authorize(req)) { empty(res,403); return; }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow','GET, HEAD'); empty(res,405); return; }
      if (!bytes) { empty(res,404); return; }
      res.setHeader('Content-Type','image/png'); res.setHeader('Content-Length',String(bytes.length));
      res.end(req.method === 'HEAD' ? undefined : bytes); return;
    }
    if (req.url.startsWith(DELAY_ROOT)) {
      if (!authorize(req)) { empty(res,403); return; }
      if (req.method !== 'GET') { res.setHeader('Allow','GET'); empty(res,405); return; }
      let notice = null; try { notice = readNotice?.() ?? null; } catch { /* Covered: the page says so by itself. */ }
      const name = req.url.slice(DELAY_ROOT.length);
      if (!notice || (name !== 'now' && (!notice.picture || name !== notice.picture + '.png'))) { empty(res,404); return; }
      const bytes = name === 'now' ? Buffer.from(JSON.stringify({title:notice.title,message:notice.message,covered:notice.covered,picture:notice.picture})) : notice.bytes;
      res.setHeader('Content-Type',name === 'now' ? 'application/json; charset=utf-8' : 'image/png'); res.setHeader('Content-Length',String(bytes.length));
      res.end(bytes); return;
    }
    if (req.url.startsWith('/piraiders/media/')) {
      const id = req.url.split('/')[3], handler = graphics.get(id) || registry.get(id)?.handler;
      if (handler) await handler.handle(req,res); else empty(res,404);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow','GET, HEAD'); empty(res,405); return; }
    const logo = LOGO.exec(req.url);
    if (logo) {
      const picture = readLogo ? await Promise.resolve().then(() => readLogo(logo[1])).catch(() => null) : null;
      if (!picture) { empty(res,404); return; }
      if (res.destroyed) return;
      res.setHeader('Content-Type','image/png'); res.setHeader('Content-Length',String(picture.bytes.length));
      res.end(req.method === 'HEAD' ? undefined : picture.bytes); return;
    }
    const asset = assets.get(req.url);
    if (!asset) { empty(res,404); return; }
    res.setHeader('Content-Type',asset.type); res.setHeader('Content-Length',String(asset.bytes.length));
    res.end(req.method === 'HEAD' ? undefined : asset.bytes);
  }
  const io = new Server(server, { path:'/piraiders/socket.io', serveClient:false, transports:['websocket'], allowUpgrades:false,
    maxHttpBufferSize:16384, perMessageDeflate:false, pingInterval:PING_MS, pingTimeout:SILENCE_MS + PING_MS, connectTimeout:commandTimeoutMs,
    allowRequest:(req, done) => done(null, !closed && trusted(req,true) && cookie(req)) });
  // Engine.IO normally wraps HTTP requests for polling. This host supports
  // websocket upgrades only; restore our single guarded HTTP owner so even
  // the explicitly served client library obeys exact-path/Host/Origin policy.
  server.removeAllListeners('request'); server.on('request',httpHandler);
  io.use((candidate, next) => {
    if (closed || !trusted(candidate.request,true) || !cookie(candidate.request) || !exact(candidate.handshake.auth,['token']) ||
        !sameSecret(candidate.handshake.auth.token,token)) { next(fail('UNAUTHORIZED')); return; }
    if (socket) { next(fail('RENDERER_IN_USE')); return; }
    // Reserve synchronously in middleware so simultaneous authenticated sockets
    // cannot both pass admission before the connection callback executes.
    socket = candidate;
    // Socket.IO defers namespace connection to nextTick. Engine close can occur
    // after reservation but before its connection callback/listeners exist.
    candidate.conn.once('close', () => { if (socket === candidate) invalidate('DISCONNECTED'); });
    initTimer = setTimeout(() => { if (socket === candidate && !ready) invalidate('SESSION_TIMEOUT'); }, commandTimeoutMs);
    next();
  });
  io.on('connection', current => {
    if (closed || socket !== current) { current.disconnect(true); return; }
    cancelReload('CANCELLED');
    epoch = crypto.randomUUID(); ready = false; presentation = 'unverified'; clearTimeout(initTimer);
    const currentEpoch = epoch;
    initTimer = setTimeout(() => { if (socket === current && !ready) invalidate('SESSION_TIMEOUT'); }, commandTimeoutMs);
    current.conn.on('heartbeat', () => { if (socket === current) answered(); }); lastAnswer = performance.now(); heard();
    current.on('ready', value => {
      if (socket !== current) return;
      if (!exact(value,['epoch']) || typeof value.epoch !== 'string') { invalidate('PROTOCOL_ERROR'); return; }
      if (value.epoch !== currentEpoch || ready) return;
      clearTimeout(initTimer); ready = true; presentation = 'black'; lastError = null; showAgain();
    });
    current.on('ack', value => {
      if (socket !== current) return;
      if ((!exact(value,['epoch','id','ok']) || value.ok !== true) &&
          (!exact(value,['epoch','id','ok','code']) || value.ok !== false || !ERROR_CODES.has(value.code))) { invalidate('PROTOCOL_ERROR'); return; }
      if (typeof value.epoch !== 'string' || !Number.isSafeInteger(value.id) || value.id < 1) { invalidate('PROTOCOL_ERROR'); return; }
      if (value.epoch !== currentEpoch) return;
      const operation = pending.get(value.id);
      if (!operation) { if (value.id > serial) invalidate('PROTOCOL_ERROR'); return; }
      if (!ready) { invalidate('PROTOCOL_ERROR'); return; }
      if (value.ok && !['feedback','update'].includes(operation.type)) graphicOn = operation.type === 'graphic';
      if (operation.aborted) { settle(value.id,fail('CANCELED')); answered(); return; }
      if (value.ok) { if (!['feedback','update'].includes(operation.type)) presentation = operation.type === 'black' || operation.ending ? 'black' : 'frame'; settle(value.id); }
      else if (operation.type === 'black' || operation.ending || operation.type === 'feedback') invalidate(operation.type !== 'feedback' ? 'BLACK_UNVERIFIED' : 'FEEDBACK_UNVERIFIED');
      else settle(value.id,fail(value.code));
      answered();
    });
    current.on('disconnect', () => { if (socket === current) invalidate('DISCONNECTED'); });
    current.on('error', () => { if (socket === current) invalidate('PROTOCOL_ERROR'); });
    // Only ready/ack are input capabilities; other messages cannot control play.
    current.onAny(event => { if (!['ready','ack'].includes(event) && socket === current) invalidate('PROTOCOL_ERROR'); });
    current.emit('init',{epoch:currentEpoch});
  });
  try {
    const folder = path.resolve(__dirname,'../../ASSETS/templates/piraiders/slideshow');
    for (const [name,type] of ASSETS) {
      const bytes = await fs.readFile(path.join(folder,name));
      if (bytes.length > 128 * 1024) throw fail('ASSET_LIMIT');
      assets.set(TEMPLATE_ROOT + name,{type,bytes});
    }
    // A game never fails to start over a missing test pattern: showing it is refused then.
    for (const output of [1,2,3]) {
      const bytes = await fs.readFile(path.join(folder,'../test-pattern',patternFile(output))).catch(() => null);
      if (bytes) patterns.set(PATTERN_ROOT + patternFile(output),bytes);
    }
    const clientPath = path.resolve(path.dirname(require.resolve('socket.io')), '../client-dist/socket.io.min.js');
    const clientBytes = await fs.readFile(clientPath);
    if (clientBytes.length > 256 * 1024) throw fail('ASSET_LIMIT');
    assets.set('/piraiders/socket.io/socket.io.js', {type:'text/javascript; charset=utf-8',bytes:clientBytes});
    await new Promise((resolve,reject) => {
      const failed = () => { server.off('listening',listening); reject(fail('LISTEN_FAILED')); };
      const listening = () => { server.off('error',failed); resolve(); };
      server.once('error',failed); server.once('listening',listening); server.listen(port,'127.0.0.1');
    });
    origin = new URL('http://127.0.0.1:' + server.address().port).origin;
  } catch {
    closed = true; invalidate('CLOSED'); for (const entry of registry.values()) entry.handler.close(); registry.clear(); io.close();
    for (const connection of connections) connection.destroy();
    throw fail('START_FAILED');
  }
  server.on('error', () => { if (!closed) invalidate('LISTEN_FAILED'); });
  function snapshot() { return Object.freeze({ controller:controller.snapshot(), renderer:Object.freeze({connected:!!socket,ready,presentation,epoch,pending:pending.size,lastError}),reload:Object.freeze({state:reloadState,lastError:reloadLastError}),media:Object.freeze({registered:registry.size,retained:[...registry.values()].filter(value=>value.retiring).length}),closed }); }
  function dispatch(action,part) {
    if (typeof action !== 'string' || !ACTIONS.has(action)) return Promise.resolve(result(null,'INVALID_COMMAND'));
    if (closed) return Promise.resolve(result(action,'CLOSED'));
    if (action === 'stop') { cancelReload('CANCELLED'); again = null; }
    if (!ready) return Promise.resolve(result(action,'NOT_READY'));
    if (['launch','delay','pattern'].includes(action)) again = null;
    if (action === 'delay') { delays++; const press = controller.dispatch('delay'); void press.then(() => { delays--; }); return press; }
    if (action !== 'stop') return controller.dispatch(part===undefined?action:{action,part});
    // Counted until it is done, so a page lost on the way there never brings the picture back.
    stops++; const stop = controller.dispatch('stop'); void stop.then(() => { stops--; }); return stop;
  }
  function close() {
    if (closePromise) return closePromise;
    closed = true; socket?.emit('shutdown'); invalidate('CLOSED'); for (const entry of registry.values()) entry.handler.close(); registry.clear();
    for (const connection of connections) connection.destroy();
    closePromise = new Promise(resolve => {
      const timer = setTimeout(resolve,1000); timer.unref();
      io.close(() => { clearTimeout(timer); resolve(); });
    });
    return closePromise;
  }
  return Object.freeze({origin,getProgramURL() { if (closed) throw fail('CLOSED'); return origin + TEMPLATE_ROOT + 'SLIDESHOW.html#piraiders=' + token; },dispatch,reloadSnapshot,updateGraphic,snapshot,close});
}
module.exports = { createPresentationHost };
