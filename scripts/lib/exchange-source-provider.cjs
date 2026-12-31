'use strict';
// Trusted backend bridge only. No automatic journal setup, source writes or arming.

const fs = require('node:fs/promises');
const {createHash, randomBytes} = require('node:crypto');
const {createExchangeCatalogView} = require('./exchange-catalog-view.cjs');
const {catalogScope, keepsSelection, servesEvent} = require('./game-day-listing.cjs');

const path = require('node:path');

const {
    performance
} = require('node:perf_hooks');

const {
    createExchangeSourceCoordinator
} = require('./exchange-source-coordinator.cjs');

const {
    createExchangeJournal
} = require('./exchange-journal.cjs');

const {
    loadExchangeSnapshot
} = require('./exchange-snapshot.cjs');

const {
    canonicalExchangeJSON,
    selectionId
} = require('./exchange-fingerprints.cjs');

const {
    normalizePreparedEventProfile
} = require('./prepared-event-profile.cjs');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const drivers = new WeakMap(), tokens = new WeakMap(), owners = new Map(), issued = new WeakMap();

const EXCHANGE_SOURCE_BUDGETS = Object.freeze({
    operationTimeoutMs: 11e4,
    resolverTimeoutMs: 12e4,
    prepareTimeoutMs: 6e4
});

function fail(code) {
    throw Object.assign(Error(code), {
        code: code
    });
}

function fields(v, allowed, required = allowed) {
    if (!v || ![ Object.prototype, null ].includes(Object.getPrototypeOf(v))) fail('PROVIDER_OPTIONS_INVALID');
    const descriptors = Object.getOwnPropertyDescriptors(v);
    if (required.some(k => !Object.hasOwn(descriptors, k)) || Reflect.ownKeys(descriptors).some(k => typeof k !== 'string' || !allowed.includes(k) || !descriptors[k].enumerable || !Object.hasOwn(descriptors[k], 'value'))) fail('PROVIDER_OPTIONS_INVALID');
}

function freeze(v) {
    if (v && typeof v === 'object') {
        Object.values(v).forEach(freeze);
        Object.freeze(v);
    }
    return v;
}

function comparable(v) {
    return process.platform === 'win32' ? v.toLowerCase() : v;
}

function contains(a, b) {
    const rel = path.relative(comparable(a), comparable(b));
    return rel === '' || !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

function overlap(a, b) {
    return contains(a, b) || contains(b, a);
}

function absolute(v) {
    return typeof v === 'string' && v.length <= 4096 && !/[\x00-\x1f\x7f]/.test(v) && path.isAbsolute(v) && path.resolve(v) === v;
}

function ownTuple(v) {
    const owned = JSON.parse(canonicalExchangeJSON(v));
    if (!Array.isArray(owned) || owned.length !== 5 || owned.some((x, i) => typeof x !== 'string' || Array.from(x).length > [ 9, 64, 64, 6, 200 ][i] || /[\x00-\x1f\x7f]/.test(x)) || !/^\d{4}-\d{4}$/.test(owned[0]) || !owned[1] || ![ 'event', 'season' ].includes(owned[3]) || !owned[4] || owned[3] === 'season' && !owned[2]) fail('PROVIDER_OPTIONS_INVALID');
    return freeze(owned);
}

function keyOf(profile) {
    return canonicalExchangeJSON(normalizePreparedEventProfile(profile));
}

function permitted(fn, arg) {
    try {
        const value = fn(arg);
        if (value && typeof value.then === 'function') Promise.resolve(value).catch(() => {});
        return value === true;
    } catch {
        return false;
    }
}

async function canonical(file) {
    let cursor = file;
    const tail = [];
    for (;;) {
        try {
            return path.join(await fs.realpath(cursor), ...tail.reverse());
        } catch (e) {
            if (e.code !== 'ENOENT') throw e;
            const parent = path.dirname(cursor);
            if (parent === cursor) throw e;
            tail.push(path.basename(cursor));
            cursor = parent;
        }
    }
}

async function noLinksFuture(file) {
    let cursor = path.parse(file).root;
    for (const part of path.relative(cursor, file).split(path.sep).filter(Boolean)) {
        cursor = path.join(cursor, part);
        let stat;
        try {
            stat = await fs.lstat(cursor);
        } catch (e) {
            if (e.code === 'ENOENT') return;
            throw e;
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) fail('PROVIDER_ROOTS_OVERLAP');
    }
}

function isExchangePreparedMedia(driver, profile) {
    try {
        const value = drivers.get(driver);
        return !!value && !value.closed && value.key === keyOf(profile);
    } catch {
        return false;
    }
}

function admitExchangeCandidate(token, expectedProfile) {
    try {
        const value = tokens.get(token);
        return !!value && (expectedProfile === undefined || value.key === keyOf(expectedProfile)) && value.check() === true;
    } catch {
        return false;
    }
}

function createExchangeSourceProvider(raw, trusted = {}) {
    fields(raw, [ 'providerId', 'sourceRoot', 'cacheDir', 'journalDir', 'storeId', 'binding', 'timeoutMs', 'installationId' ], [ 'providerId', 'sourceRoot', 'cacheDir', 'journalDir', 'storeId', 'binding' ]);
    fields(raw.binding, [ 'feedId', 'epoch' ]);
    fields(trusted, [ 'createCoordinator', 'journal', 'load', 'now', 'reports', 'hasGraphics' ], []);
    // Q-055: the Scheduler's report observer, handed to the coordinator (it prepares).
    const reports = trusted.reports ?? null;
    if (reports !== null && typeof reports !== 'function') fail('PROVIDER_OPTIONS_INVALID');
    const c = {
        ...raw,
        binding: {
            ...raw.binding
        },
        timeoutMs: raw.timeoutMs ?? 6e4,
        // Q-109: this machine's installation id (its report folder's name), or
        // null; a version 2 catalog's systems say which entries it keeps.
        installationId: raw.installationId ?? null
    };
    if (c.installationId !== null && (typeof c.installationId !== 'string' || !UUID.test(c.installationId))) fail('PROVIDER_OPTIONS_INVALID');
    if (typeof c.providerId !== 'string' || c.providerId.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(c.providerId) || ![ 'sourceRoot', 'cacheDir', 'journalDir' ].every(k => absolute(c[k])) || typeof c.storeId !== 'string' || !UUID.test(c.storeId) || typeof c.binding.feedId !== 'string' || !UUID.test(c.binding.feedId) || !Number.isSafeInteger(c.binding.epoch) || c.binding.epoch < 1 || c.binding.epoch > 999999 || !Number.isSafeInteger(c.timeoutMs) || c.timeoutMs < 10 || c.timeoutMs > 6e4) fail('PROVIDER_OPTIONS_INVALID');
    freeze(c);
    if (overlap(c.sourceRoot, c.cacheDir) || overlap(c.sourceRoot, c.journalDir) || overlap(c.cacheDir, c.journalDir)) fail('PROVIDER_ROOTS_OVERLAP');
    // One owner per configured private boundary; do not reopen around an orphan.
    const ownerKeys = [ c.sourceRoot, c.journalDir, c.cacheDir ].map(comparable);
    if (ownerKeys.some(key => [ ...owners.keys() ].some(old => overlap(key, old)))) fail('PROVIDER_ALREADY_OPEN');
    const owner = {};
    ownerKeys.forEach(key => owners.set(key, owner));
    const journal = trusted.journal ?? createExchangeJournal(), load = trusted.load ?? loadExchangeSnapshot, now = trusted.now ?? (() => performance.now());
    const factory = trusted.createCoordinator ?? createExchangeSourceCoordinator;
    let coordinator = null, closed = false, slot = null, bindingValid = true, version = 0, catalogView = null, catalogAttempt = 0;
    const observations = new Map(), registeredSelections = new Set();
    // The event of each selection above, by selection id.
    const selectionEvents = new Map();
    // #326: what the newest readable catalog keeps for this PC: each event's
    // live selection ids, or null for an event set aside with nothing known of it.
    // It outlives a failed refresh and is null before the first one.
    let listed = null;
    // The events that catalog's receipt set aside for a problem.
    let aside = new Set();
    // Q-096: the playback drivers not closed yet (prepared or playing). While
    // any is open, no background load runs: a load would hold the provider's
    // one slot (a Reload or Stop's admission would answer BUSY) and replace
    // the selection's observation its admission is checked against.
    // Q-133 (Q-111 part 3): except a Send now load (`beside`), and only of a
    // selection no open driver plays or has cued: that one waits
    // (MEDIA_ON_OUTPUT). A playback's own work goes first: its operation stops
    // a background load and waits for it (the load answers LOAD_PREEMPTED),
    // and its admission and Reload commit are not held up by one.
    const openDrivers = new Set();
    const foreground = () => slot !== null && !slot.background;
    function release() {
        if (closed && !slot) for (const key of ownerKeys) if (owners.get(key) === owner) owners.delete(key);
    }
    async function claimCanonicalPrivateRoots(active) {
        // Local roots can be resolved even for offline construction. This also
        // prevents a second configured alias from running around a live owner.
        const roots=await Promise.all([c.cacheDir,c.journalDir].map(canonical));active();
        for(const root of roots)for(const [key,value]of owners)if(value!==owner&&overlap(root,key))fail('PROVIDER_ALREADY_OPEN');
        for(const root of roots){const key=comparable(root);owners.set(key,owner);if(!ownerKeys.includes(key))ownerKeys.push(key);}
    }
    function coor() {
        if (!coordinator) coordinator = factory({
            sourceRoot: c.sourceRoot,
            cacheDir: c.cacheDir,
            journalDir: c.journalDir,
            storeId: c.storeId,
            binding: c.binding,
            timeoutMs: c.timeoutMs,
            ...c.installationId === null ? {} : {
                installationId: c.installationId
            }
        }, ...reports ? [ {
            reports: reports
        } ] : []);
        return coordinator;
    }
    async function drain() {
        while (coordinator?.snapshot().busy) await new Promise(resolve => setTimeout(resolve, 5));
    }
    function record(tuple, pin, healthy) {
        if (!observations.has(selectionId(tuple)) && observations.size >= 2048) fail('PROVIDER_CAPACITY_EXCEEDED');
        const observation = freeze({
            version: ++version,
            healthy: healthy,
            eligible: healthy && pin.manifest.event.eligibility.eligible === true,
            pin: healthy ? pin : null
        });
        observations.set(selectionId(tuple), observation);
        selectionEvents.set(selectionId(tuple), tuple[1]);
        return observation;
    }
    // Q-173: whether what is known of a selection lets its approved pinned
    // snapshot start offline: a healthy eligible read that is not a removal, or
    // a read version (`superseded`, its pin) the catalog lists a newer one of
    // (not read yet) or set aside with its event: nothing says the pinned one
    // must stop. Nothing observed: unless the catalog withdrew it (#326).
    function offlineAllowed(current, tuple) {
        if (!current) {
            if (listed === null) return true;
            const live = listed.get(tuple[1]);
            return live === null || live !== undefined && live.has(selectionId(tuple));
        }
        if (current.superseded) return true;
        return current.healthy && current.eligible && current.pin.manifest.manifestState !== 'removed';
    }
    // A set-aside event admits no online start; its offline pin keeps its last answer.
    function recordAside(id) {
        const old = observations.get(id);
        if (old) observations.set(id, freeze({
            version: ++version,
            healthy: false,
            eligible: false,
            superseded: offlineAllowed(old) ? old.pin ?? old.superseded : null,
            pin: null
        }));
    }
    // A read that finds the selection absent refuses it until the next catalog,
    // which says whether it is gone or only its event was set aside. `absent`
    // keeps what was known before for that.
    function recordAbsent(tuple) {
        const id = selectionId(tuple), old = observations.get(id);
        record(tuple, null, false);
        observations.set(id, freeze({
            version: ++version,
            healthy: false,
            eligible: false,
            superseded: null,
            absent: old?.absent ?? {known: !!old, pin: old && offlineAllowed(old) ? old.pin ?? old.superseded : null},
            pin: null
        }));
    }
    function settleAbsent(id) {
        const absent = observations.get(id)?.absent;
        if (absent && !absent.known) observations.delete(id);
        else if (absent) observations.set(id, freeze({
            version: ++version,
            healthy: false,
            eligible: false,
            superseded: absent.pin,
            pin: null
        }));
    }
    async function checkJournal(active) {
        const head = await journal.open(c.journalDir, c.storeId);
        active();
        if (!head.ok) {
            bindingValid = false;
            fail(head.code);
        }
        if (!head.state.binding || head.state.binding.feedId !== c.binding.feedId || head.state.binding.epoch !== c.binding.epoch) {
            bindingValid = false;
            fail('JOURNAL_BINDING_MISMATCH');
        }
        bindingValid = true;
    }
    function operation(owner, signal, work, background = false) {
        if (signal !== undefined && !(signal instanceof AbortSignal)) fail('PROVIDER_OPTIONS_INVALID');
        if (closed || owner?.closed) return Promise.reject(Object.assign(Error('PROVIDER_CLOSED'), {
            code: 'PROVIDER_CLOSED'
        }));
        // Q-133: a playback driver's work goes before a background load.
        if (owner && slot?.background) {
            const load = slot;
            load.preempted = true;
            load.abort.abort();
            return load.done.then(() => operation(owner, signal, work, background));
        }
        if (slot) return Promise.reject(Object.assign(Error('BUSY'), {
            code: 'BUSY'
        }));
        if (signal?.aborted) return Promise.reject(Object.assign(Error('PROVIDER_ABORTED'), {
            code: 'PROVIDER_ABORTED'
        }));
        const run = {
            owner: owner,
            abort: new AbortController(),
            deadline: now() + EXCHANGE_SOURCE_BUDGETS.operationTimeoutMs,
            timedOut: false,
            // Q-096: a background load; browsing the catalog view goes on beside it.
            background: background === true
        };
        slot = run;
        let finished;
        run.done = new Promise(resolve => { finished = resolve; });
        const onAbort = () => run.abort.abort();
        signal?.addEventListener('abort', onAbort, {
            once: true
        });
        const timer = setTimeout(() => {
            run.timedOut = true;
            run.abort.abort();
        }, EXCHANGE_SOURCE_BUDGETS.operationTimeoutMs);
        function active() {
            if (now() >= run.deadline) {
                run.timedOut = true;
                run.abort.abort();
            }
            if (run.abort.signal.aborted || closed || owner?.closed) fail(run.timedOut ? 'PROVIDER_TIMEOUT' : closed || owner?.closed ? 'PROVIDER_CLOSED' : 'PROVIDER_ABORTED');
        }
        return (async () => {
            try {
                active();
                await claimCanonicalPrivateRoots(active);
                const value = await work(run, active);
                active();
                return value;
            } catch (error) {
                if (run.preempted) fail('LOAD_PREEMPTED');
                fail(typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'PROVIDER_FAILED');
            } finally {
                // Logical coordinator timeout/cancel can precede close/decoder cleanup.
                await drain();
                clearTimeout(timer);
                signal?.removeEventListener('abort', onAbort);
                if (slot === run) slot = null;
                release();
                finished();
            }
        })();
    }
    async function observe(tuple, method, run, active) {
        let result;
        const before = coordinator?.snapshot().lastAccepted ?? null;
        try {
            result = await coor()[method](tuple, {
                signal: run.abort.signal
            });
            await drain();
            active();
        } catch (error) {
            // Q-117: a background load that was stopped (a game's window, a
            // playback, a page) says nothing against its media: what is known
            // stays, so a pinned offline start is still admitted. Metadata it
            // had accepted by then counts as usual.
            const stopped = run.background && run.abort.signal.aborted && !run.timedOut && !closed && (!result || result.acceptedMetadata || result.code === 'COORDINATOR_ABORTED');
            const accepted = coordinator?.snapshot().lastAccepted ?? null;
            if (!stopped) record(tuple, null, false);
            else if (accepted !== before && accepted?.manifest && selectionId(tuple) === accepted.manifest.selectionId) record(tuple, accepted, true);
            throw error;
        }
        if (!result.acceptedMetadata) {
            // The reader finds no selection of a set-aside event: that is no removal.
            if (result.code !== 'SELECTION_ABSENT') record(tuple, null, false);
            else if (aside.has(tuple[1])) recordAside(selectionId(tuple));
            else recordAbsent(tuple);
            if (/JOURNAL|REBIND/.test(result.code)) bindingValid = false;
            fail(result.code);
        }
        const pin = coordinator.snapshot().lastAccepted;
        if (!pin?.manifest || selectionId(tuple) !== pin.manifest.selectionId) {
            record(tuple, null, false);
            fail('PROVIDER_CAPTURE_INVALID');
        }
        const observation = record(tuple, pin, true);
        bindingValid = true;
        return {
            result: result,
            pin: pin,
            observation: observation
        };
    }
    async function verified(snapshotDir, profile, signal, active, expectedFingerprint) {
        const cache = await fs.realpath(c.cacheDir);
        active();
        const selected = await fs.realpath(snapshotDir);
        active();
        if (comparable(cache) === comparable(selected) || !contains(cache, selected)) fail('PROVIDER_CACHE_INVALID');
        const prepared = await load(snapshotDir, {
            signal: signal
        });
        active();
        const source = prepared?.manifest?.source;
        if (prepared?.manifest?.schemaVersion !== 2 || !source || source.feedId !== c.binding.feedId || source.epoch !== c.binding.epoch || source.selectionId !== selectionId(profile.media.identityTuple) || canonicalExchangeJSON(source.identityTuple) !== canonicalExchangeJSON(profile.media.identityTuple) || source.playbackFingerprint !== expectedFingerprint) fail('PROVIDER_CACHE_INVALID');
        return prepared;
    }
    function createPreparedMedia(rawProfile, options = {}) {
        fields(options, [ 'authorizeOffline', 'kept' ], []);
        // kept(selectionId, playbackFingerprint): the name of the copy of exactly that version in this PC's cache, or null.
        const authorizeOffline = options.authorizeOffline ?? (() => false), kept = options.kept ?? (async () => null);
        if (typeof authorizeOffline !== 'function' || typeof kept !== 'function') fail('PROVIDER_OPTIONS_INVALID');
        const profile = normalizePreparedEventProfile(rawProfile), m = profile.media;
        if (profile.provider !== 'exchange-v1' || m.providerId !== c.providerId || m.cacheDir !== c.cacheDir || m.binding.feedId !== c.binding.feedId || m.binding.epoch !== c.binding.epoch || overlap(profile.caspar.runtimeDir, c.sourceRoot) || overlap(profile.caspar.runtimeDir, c.journalDir)) fail('PROVIDER_PROFILE_MISMATCH');
        const registeredId = selectionId(m.identityTuple);
        if (!registeredSelections.has(registeredId) && registeredSelections.size >= 2048) fail('PROVIDER_CAPACITY_EXCEEDED');
        registeredSelections.add(registeredId);
        selectionEvents.set(registeredId, m.identityTuple[1]);
        const state = {
            key: keyOf(profile),
            profile: profile,
            closed: false,
            prepared: null,
            offline: false,
            offlineVerified: false,
            admissionObservation: null,
            // Diagnostics (5c-4): the code of a refused initial() preparation
            // (one driver per preparation), or null. For an eligible source whose pictures
            // could not be prepared it is the coordinator's cause (for example
            // CACHE_CHANGED for a cached snapshot whose bytes changed), while
            // initial() still throws SOURCE_ADMISSION_DENIED as before.
            failure: null
        };
        const offlineContext = freeze({
            providerId: c.providerId,
            storeId: c.storeId,
            eventId: profile.eventId,
            binding: {
                ...c.binding
            },
            identityTuple: [ ...m.identityTuple ],
            startup: {
                ...m.startup
            },
            productionWindow: {
                ...profile.productionWindow
            }
        });
        async function privatePaths(privateRoots, active) {
            if (!Array.isArray(privateRoots) || privateRoots.some(v => !absolute(v))) fail('PROVIDER_OPTIONS_INVALID');
            const configured = [ c.cacheDir, c.journalDir, profile.caspar.runtimeDir, ...privateRoots ];
            for (const root of configured) {
                await noLinksFuture(root);
                active();
            }
            const local = await Promise.all(configured.map(canonical));
            active();
            if (overlap(local[0], local[1]) || overlap(local[1], local[2]) || overlap(local[0], local[2])) fail('PROVIDER_ROOTS_OVERLAP');
            if (m.startup.mode === 'source') {
                const source = await fs.realpath(c.sourceRoot);
                active();
                for (const root of local) if (overlap(source, root)) fail('PROVIDER_ROOTS_OVERLAP');
            }
        }
        async function initial({
            signal,
            privateRoots = []
        } = {}) {
            state.prepared = null;
            state.offlineVerified = false;
            state.admissionObservation = null;
            let cause = null;
            return operation(state, signal, async (run, active) => {
                await privatePaths(privateRoots, active);
                await checkJournal(active);
                if (m.startup.mode === 'cached') {
                    if (!permitted(authorizeOffline, offlineContext)) fail('OFFLINE_AUTHORIZATION_REQUIRED');
                    const prepared = await verified(path.join(c.cacheDir, m.startup.snapshotId), profile, run.abort.signal, active, m.startup.playbackFingerprint);
                    if (!permitted(authorizeOffline, offlineContext)) fail('OFFLINE_AUTHORIZATION_REQUIRED');
                    state.offline = true;
                    state.offlineVerified = true;
                    state.prepared = prepared;
                    return prepared;
                }
                const captured = await observe(m.identityTuple, 'prepareSelection', run, active);
                // The Scheduler's own files say which version plays, and it is here already: a picture that is missing or broken
                // in its folder takes nothing away. The copy is verified as any other.
                const version = captured.pin.manifest.playbackFingerprint;
                if (!captured.result.contentPrepared && captured.observation.eligible && captured.pin.manifest.manifestState === 'complete') {
                    const name = await kept(registeredId, version);
                    active();
                    const copy = typeof name === 'string' ? await verified(path.join(c.cacheDir, name), profile, run.abort.signal, active, version).catch(() => null) : null;
                    active();
                    if (copy) {
                        state.offline = false;
                        state.prepared = copy;
                        state.admissionObservation = captured.observation;
                        return copy;
                    }
                }
                if (!captured.result.contentPrepared || !captured.observation.eligible) {
                    const code = plainFault(captured.result);
                    if (captured.observation.eligible && typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) && ![ 'METADATA_ACCEPTED', 'CONTENT_PREPARED' ].includes(code)) cause = code;
                    fail('SOURCE_ADMISSION_DENIED');
                }
                const prepared = await verified(captured.result.prepared.snapshotDir, profile, run.abort.signal, active, captured.pin.manifest.playbackFingerprint);
                state.offline = false;
                state.prepared = prepared;
                state.admissionObservation = captured.observation;
                return prepared;
            }).catch(error => {
                state.failure = cause ?? error.code;
                throw error;
            });
        }
        async function resolveReload({
            signal,
            acceptedSnapshot
        } = {}) {
            const previous=acceptedSnapshot?.manifest?.source;
            if(acceptedSnapshot?.manifest?.schemaVersion!==2||!absolute(acceptedSnapshot.snapshotDir)||!previous||previous.feedId!==c.binding.feedId||previous.epoch!==c.binding.epoch||previous.selectionId!==selectionId(m.identityTuple)||canonicalExchangeJSON(previous.identityTuple)!==canonicalExchangeJSON(m.identityTuple)||typeof previous.playbackFingerprint!=='string'||!/^[0-9a-f]{64}$/.test(previous.playbackFingerprint))fail('PROVIDER_CACHE_INVALID');
            return operation(state, signal, async (run, active) => {
                await checkJournal(active);
                const inspected = await observe(m.identityTuple, 'inspectSelection', run, active);
                const fingerprint = inspected.pin.manifest.playbackFingerprint;
                const old = acceptedSnapshot?.manifest?.source;
                // Actual accepted runtime content, not coordinator.lastPrepared, owns Reload.
                if (old?.playbackFingerprint === fingerprint) {
                    return verified(acceptedSnapshot.snapshotDir, profile, run.abort.signal, active, fingerprint);
                }
                if (!inspected.observation.eligible || inspected.pin.manifest.manifestState !== 'complete') fail('SOURCE_ADMISSION_DENIED');
                const captured = await observe(m.identityTuple, 'prepareSelection', run, active);
                const freshFingerprint = captured.pin.manifest.playbackFingerprint;
                if (old?.playbackFingerprint === freshFingerprint) return verified(acceptedSnapshot.snapshotDir, profile, run.abort.signal, active, freshFingerprint);
                if (!captured.result.contentPrepared || !captured.observation.eligible) fail('SOURCE_ADMISSION_DENIED');
                const prepared = await verified(captured.result.prepared.snapshotDir, profile, run.abort.signal, active, freshFingerprint);
                issued.set(prepared, {
                    state: state,
                    observation: captured.observation,
                    acceptedDir: acceptedSnapshot?.snapshotDir,
                    acceptedFingerprint: old?.playbackFingerprint
                });
                return prepared;
            });
        }
        function admissionToken() {
            const captured = state.admissionObservation, prepared = state.prepared;
            const token = Object.freeze({
                kind: 'exchange-admission'
            });
            tokens.set(token, {
                key: state.key,
                check: () => {
                    if (closed || state.closed || foreground() || !bindingValid || !prepared || state.prepared !== prepared) return false;
                    const current = observations.get(selectionId(m.identityTuple));
                    if (state.offline) {
                        if (!state.offlineVerified || !offlineAllowed(current, m.identityTuple) || !permitted(authorizeOffline, offlineContext)) return false;
                        // A trusted authorizer can reenter this API. Its literal
                        // true cannot revive a driver/provider it just closed,
                        // or authorize across a new operation/observation.
                        return !closed && !state.closed && !foreground() && bindingValid && state.prepared === prepared && state.offlineVerified && observations.get(registeredId) === current;
                    }
                    return !!captured && current === captured && current.healthy && current.eligible && current.pin.manifest.manifestState === 'complete' && current.pin.manifest.playbackFingerprint === prepared.manifest.source.playbackFingerprint;
                }
            });
            return token;
        }
        function canCommitPreparedSnapshot(prepared, acceptedSnapshot) {
            const proof = issued.get(prepared), current = observations.get(selectionId(m.identityTuple));
            return !!proof && proof.state === state && !closed && !state.closed && !foreground() && bindingValid && current === proof.observation && current.healthy && current.eligible && current.pin.manifest.manifestState === 'complete' && prepared.manifest.source.playbackFingerprint === current.pin.manifest.playbackFingerprint && acceptedSnapshot?.snapshotDir === proof.acceptedDir && acceptedSnapshot?.manifest?.source?.playbackFingerprint === proof.acceptedFingerprint;
        }
        const driver = Object.freeze({
            initial: initial,
            resolveReload: resolveReload,
            admissionToken: admissionToken,
            canCommitPreparedSnapshot: canCommitPreparedSnapshot,
            failureCode: () => state.failure,
            // What initial() put in the cache: the version, and its folder there.
            preparedSource: () => state.prepared ? { selectionId: state.prepared.manifest.source.selectionId, playbackFingerprint: state.prepared.manifest.source.playbackFingerprint, snapshotId: path.basename(state.prepared.snapshotDir) } : null,
            close() {
                state.closed = true;
                openDrivers.delete(state);
                if (slot?.owner === state) slot.abort.abort();
            }
        });
        drivers.set(driver, state);
        openDrivers.add(state);
        return driver;
    }
    function inspectSelection(tuple, {
        signal
    } = {}) {
        const owned = ownTuple(tuple);
        return operation(null, signal, async (run, active) => {
            await checkJournal(active);
            const value = await observe(owned, 'inspectSelection', run, active);
            const manifest = value.pin.manifest;
            const inspection = {
                ready: false,
                revision: createHash('sha256').update(canonicalExchangeJSON([
                    c.binding.feedId, c.binding.epoch, manifest.selectionId,
                    value.pin.documentDigests.manifest, manifest.generation,
                    manifest.generationSequence, manifest.playbackFingerprint, manifest.metadataFingerprint
                ])).digest('hex'),
                selection: {
                    selectionId: manifest.selectionId, identityTuple: manifest.identityTuple,
                    displayLabel: manifest.button.displayLabel, origin: manifest.button.origin,
                    targetBoardKey: manifest.board.boardKey, generation: manifest.generation,
                    generationSequence: manifest.generationSequence,
                    playbackFingerprint: manifest.playbackFingerprint, metadataFingerprint: manifest.metadataFingerprint,
                    manifestState: manifest.manifestState, occurrenceCount: manifest.occurrences.length
                },
                event: {eventKey: manifest.event.eventKey, displayName: manifest.event.displayName, eventDate: manifest.event.eventDate},
                timingProposal: value.result.timingProposal,
                sourceTicks: manifest.sourceTicks,
                timeZone: manifest.event.timing.timeZone
            };
            return freeze({
                ok: true,
                acceptedMetadata: true,
                admissionEligible: value.observation.eligible,
                observationRevision: value.observation.version,
                inspection: JSON.parse(canonicalExchangeJSON(inspection))
            });
        });
    }
    const plainFault = ({code, faultKind}) => code === 'SNAPSHOT_IO' ? {'storage-full': 'STORAGE_FULL', 'asset-missing': 'MEDIA_FILE_MISSING'}[faultKind] ?? code : code;
    // Q-096 (Q-085 part 3): media loaded by itself. Prepares one selection's
    // pictures into this PC's cache the way a playback preparation does
    // (the coordinator stages and verifies them; the cache loader verifies them
    // again here), without a playback driver. Refused with PLAYBACK_OPEN while
    // any playback driver is open, never in the background of a playback.
    // Q-133: `beside` (a Send now load during its game) loads beside an open
    // playback, into a new snapshot folder (nothing open is written, moved or
    // removed), but never a selection an open driver plays or has cued
    // (MEDIA_ON_OUTPUT): its new version waits until that driver is closed.
    // Answers the snapshot's id and playback fingerprint, never a path.
    function prepareSelection(tuple, options = {}) {
        fields(options, ['signal', 'beside'], []);
        if (options.beside !== undefined && typeof options.beside !== 'boolean') fail('PROVIDER_OPTIONS_INVALID');
        const owned = ownTuple(tuple), id = selectionId(owned);
        if (openDrivers.size && options.beside !== true) return Promise.reject(Object.assign(Error('PLAYBACK_OPEN'), {code: 'PLAYBACK_OPEN'}));
        const onOutput = () => [ ...openDrivers ].some(open => selectionId(open.profile.media.identityTuple) === id);
        if (onOutput()) return Promise.reject(Object.assign(Error('MEDIA_ON_OUTPUT'), {code: 'MEDIA_ON_OUTPUT'}));
        return operation(null, options.signal, async (run, active) => {
            await checkJournal(active);
            // Asked again once the load holds the slot: a playback of it opened meanwhile.
            if (onOutput()) fail('MEDIA_ON_OUTPUT');
            const captured = await observe(owned, 'prepareSelection', run, active);
            if (!captured.observation.eligible) fail('EVENT_INELIGIBLE');
            if (!captured.result.contentPrepared) {
                // The coordinator's own cause (a missing or changed picture, a full disk), else a fixed one.
                const code = captured.result.code;
                // Q-098: a failed read or write says which (a picture not in the
                // exchange folder yet, this PC's disk full); the coordinator's
                // code for both is SNAPSHOT_IO.
                if (plainFault(captured.result) !== code) fail(plainFault(captured.result));
                if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) && ![ 'METADATA_ACCEPTED', 'CONTENT_PREPARED' ].includes(code)) fail(code);
                fail(captured.pin.manifest.manifestState === 'complete' ? 'MEDIA_NOT_PREPARED' : 'MEDIA_INCOMPLETE');
            }
            const fingerprint = captured.pin.manifest.playbackFingerprint;
            const prepared = await verified(captured.result.prepared.snapshotDir, {media: {identityTuple: owned}}, run.abort.signal, active, fingerprint);
            return freeze({ok: true, selectionId: selectionId(owned), playbackFingerprint: fingerprint, snapshotId: path.basename(prepared.snapshotDir)});
        }, true);
    }
    // Takes copies he cleared out off this PC. Never beside a playback, and it gives way to one: a driver that opens
    // meanwhile stops it before the next copy. A copy leaves its place whole first, so none is ever left half there.
    // Answers the names that went; one that is open somewhere stays. ADR: docs/adr/clear-out.md
    function removeSnapshots(names) {
        if (!Array.isArray(names) || names.some(name => !UUID.test(name))) fail('PROVIDER_OPTIONS_INVALID');
        if (openDrivers.size) return Promise.reject(Object.assign(Error('PLAYBACK_OPEN'), {code: 'PLAYBACK_OPEN'}));
        return operation(null, undefined, async (run, active) => {
            const gone = [], half = name => /^\.clearing-[0-9a-f]{16}$/.test(name);
            try { for (const name of names) {
                active();
                if (openDrivers.size) fail('PLAYBACK_OPEN');
                const at = path.join(c.cacheDir, name);
                try {
                    if (!(await fs.lstat(at)).isDirectory()) continue;
                    await fs.rename(at, path.join(c.cacheDir, '.clearing-' + randomBytes(8).toString('hex')));
                    gone.push(name);
                } catch { /* It stays, and is offered again. */ }
            } } finally { for (const name of (await fs.readdir(c.cacheDir).catch(() => [])).filter(half)) await fs.rm(path.join(c.cacheDir, name), {recursive: true, force: true}).catch(() => {}); }
            return freeze(gone);
        }, true);
    }
    function refreshCatalog(options = {}) {
        const attempt = ++catalogAttempt;
        catalogView = null;
        fields(options, ['signal'], []);
        const {signal} = options;
        return operation(null, signal, async (run, active) => {
            const result = await coor().refreshCatalog({
                signal: run.abort.signal
            });
            await drain();
            active();
            if (!result.ok) {
                for (const tuple of new Set([...registeredSelections, ...observations.keys()])) observations.set(tuple, freeze({
                    version: ++version,
                    healthy: false,
                    eligible: false,
                    pin: null
                }));
                if (/JOURNAL|REBIND/.test(result.code)) bindingValid = false;
                fail(result.code);
            }
            if (result.catalogReceipt?.feedId !== c.binding.feedId || result.catalogReceipt?.epoch !== c.binding.epoch) fail('PROVIDER_CAPTURE_INVALID');
            const view = createExchangeCatalogView(result.catalogReceipt, {installationId: c.installationId, ...trusted.hasGraphics === undefined ? {} : {hasGraphics: trusted.hasGraphics}});
            const catalog = result.catalogReceipt.catalog;
            // Q-109: an entry this machine does not keep counts as not sent, so
            // a selection observed earlier is no longer eligible here (the view's own rule).
            const scope = catalogScope(catalog, c.installationId);
            const selections = new Map(catalog.events.filter(event => servesEvent(event, scope)).flatMap(event => event.selections.filter(entry => keepsSelection(entry, scope)).map(entry => [ entry.selectionId, {
                entry: entry,
                event: event
            } ])));
            const isLive = item => item.event.eligibility.eligible === true && item.entry.manifestState !== 'removed';
            aside = new Set(result.catalogReceipt.setAside.map(item => item.eventKey));
            // An event set aside for a problem says nothing: what was known of it stays.
            const next = new Map([ ...aside ].map(key => [ key, listed === null ? null : listed.has(key) ? listed.get(key) : new Set() ]));
            for (const [id, item] of selections) {
                if (!next.has(item.event.eventKey)) next.set(item.event.eventKey, new Set());
                if (isLive(item)) next.get(item.event.eventKey).add(id);
            }
            listed = next;
            for (const id of new Set([...registeredSelections, ...observations.keys()])) {
                settleAbsent(id);
                const old = observations.get(id);
                const item = selections.get(id);
                if (aside.has(selectionEvents.get(id))) {
                    recordAside(id);
                    continue;
                }
                const withdrawn = !item || !isLive(item);
                // Q-173: a newer version listed but not read yet. The version read
                // before admits no online start, but its offline pin still starts.
                // Another version under the same number is no newer version.
                const read = old?.pin ?? old?.superseded;
                const newer = !withdrawn && !!read && item.entry.generationSequence > read.manifest.generationSequence;
                if (withdrawn || newer || read && item.entry.generationSequence === read.manifest.generationSequence && (item.entry.manifestSha256 !== read.documentDigests.manifest || item.entry.playbackFingerprint !== read.manifest.playbackFingerprint || item.entry.metadataFingerprint !== read.manifest.metadataFingerprint)) observations.set(id, freeze({
                    version: ++version,
                    healthy: false,
                    eligible: false,
                    superseded: newer && offlineAllowed(old) ? read : null,
                    pin: null
                }));
            }
            active();
            if (catalogAttempt !== attempt) fail('CATALOG_REFRESH_SUPERSEDED');
            catalogView = view;
            return freeze({
                ok: true,
                catalogSequence: result.catalogReceipt.catalogSequence,
                catalog: view.summary()
            });
        }).catch(error => { if (catalogAttempt === attempt) catalogView = null; throw error; });
    }
    function browse(method, query) {
        if (closed) return freeze({ok:false,ready:false,code:'PROVIDER_CLOSED'});
        if (slot && !slot.background) return freeze({ok:false,ready:false,code:'BUSY'});
        if (!catalogView) return freeze({ok:false,ready:false,code:'CATALOG_UNAVAILABLE'});
        return catalogView[method](query);
    }
    return Object.freeze({
        createPreparedMedia: createPreparedMedia,
        inspectSelection: inspectSelection,
        refreshCatalog: refreshCatalog,
        prepareSelection: prepareSelection,
        removeSnapshots: removeSnapshots,
        playbackOpen: () => openDrivers.size > 0,
        catalogState: () => freeze({available:!closed && (!slot || slot.background) && catalogView !== null,
            catalog:!closed && (!slot || slot.background) && catalogView ? catalogView.summary() : null}),
        catalogEventsPage: query => browse('eventsPage', query),
        catalogSelectionsPage: query => browse('selectionsPage', query),
        snapshot: () => freeze({
            providerId: c.providerId,
            busy: slot !== null,
            // Q-096: whether that is a background load.
            loading: slot !== null && slot.background,
            closed: closed,
            observationRevision: version
        }),
        close() {
            closed = true;
            catalogView = null;
            slot?.abort.abort();
            coordinator?.close();
            release();
        }
    });
}

module.exports = {
    createExchangeSourceProvider: createExchangeSourceProvider,
    isExchangePreparedMedia: isExchangePreparedMedia,
    admitExchangeCandidate: admitExchangeCandidate,
    EXCHANGE_SOURCE_BUDGETS: EXCHANGE_SOURCE_BUDGETS
};
