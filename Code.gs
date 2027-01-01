/**
 * IMA REPLY TRACKING — Gmail Add-on container
 * -------------------------------------------
 * The small per-person file. The logic lives in the ReplyTrackingLib library (already linked in this
 * project). This file only: reads this person's own secrets/state, and builds the CardService UI,
 * delegating every real computation to ReplyTrackingLib.*.
 *
 * ===================== SETUP (the member pages "Install" explain each click) =====================
 * 1. Deploy → Test deployments → Install add-on.
 * 2. Open Gmail, find the icon in the right-hand sidebar. On first run, authorize the permissions.
 * Optional: Project Settings → Script Properties → GEMINI_API_KEY, or use the add-on's Settings card.
 *
 * LOGGING: events are never sent inline. They are queued in this person's own storage (the OUTBOX) and
 * uploaded in batches to the group's log: at the end of a walk-through, on "Upload now", when the home
 * card opens with events waiting, and by the add-on's check (every 2 hours). A slow or down server
 * therefore never blocks a click, and nothing is lost: events stay queued until the server acknowledges them.
 */

// DEVELOPMENT TOOLS (the "Test Gemini on sample cases" button and its upload of results). false in git and in every release; tools/sync_all.py
// switches it on in the TEST copy only, and `tools/release.py check` refuses a production push if it is not false here.
const DEV_TOOLS = false;
const CODE_VERSION = 'v6'; // bump whenever you redistribute this Code.gs / appsscript.json

// ======================= VERSION CHECK (cached 6h so the homepage stays fast) =======================
function checkVersions() {
  const cache = CacheService.getUserCache();
  const cacheKey = 'verNotices_' + CODE_VERSION + '_' + lang_();   // the version too: after an update the old version's notice must not be reused
  try { const hit = cache.get(cacheKey); if (hit) return JSON.parse(hit); } catch (e) { /* ignore */ }
  const notices = [];
  try {
    const remoteContainer = ReplyTrackingLib.getLatestContainerVersionFromGitHub();
    if (remoteContainer && remoteContainer !== CODE_VERSION) {
      notices.push(t('ver.container', CODE_VERSION, remoteContainer, `<a href="${ReplyTrackingLib.getCodeDownloadUrl(lang_())}">`, '</a>'));
    }
    const remoteLibrary = ReplyTrackingLib.getLatestLibraryVersionFromGitHub();
    const localLibrary = ReplyTrackingLib.getLibraryVersion();
    const stripV = s => String(s || '').replace(/^v/i, '');
    if (remoteLibrary && localLibrary && stripV(remoteLibrary) !== stripV(localLibrary)) {
      const editorUrl = `https://script.google.com/d/${ScriptApp.getScriptId()}/edit`;
      notices.push(t('ver.library', localLibrary, remoteLibrary, `<a href="${editorUrl}">`, '</a>', stripV(remoteLibrary)));
    }
  } catch (e) { /* best-effort — never block the homepage */ }
  try { cache.put(cacheKey, JSON.stringify(notices), 6 * 3600); } catch (e) { /* ignore */ }
  return notices;
}
/** Background run: asks GitHub again, so the home card finds the answer in the cache. */
function refreshVersionNotices_() {
  CacheService.getUserCache().remove('verNotices_' + CODE_VERSION + '_' + lang_());
  checkVersions();
}

// ======================= PERSONAL SECRETS (read here, never in the library) =======================
function getProp(key) { return PropertiesService.getScriptProperties().getProperty(key) || null; }
function mySenderName() { return getProp('SENDER_NAME') || myEmail(); }
function myApiKey() { return getProp('GEMINI_API_KEY'); }
function myEmail() { return ReplyTrackingLib.getMyEmail(); }

// ======================= PERSONAL STORAGE (this container's own UserProperties) =======================
// Each Properties value is capped at ~9 KB, so nothing big is ever stored as one value:
//   - registry: ONE property per thread ("t_<threadId>")
//   - queues / lists: split into small chunks by putBlob/getBlob
// Every UserProperties call is a round trip (measured 25 Nov 2026: ~65 ms per getProperty, ~100 ms for all of them at once), and a
// card makes dozens of reads. So all properties are read ONCE per execution and served from memory; writes go straight through and
// update the copy. Code that must see other executions' writes (after taking a lock) calls UP.refresh() first.
const UP = (function (store) {
  let snap = null;
  const all = () => snap || (snap = store.getProperties());
  return {
    getProperty: k => Object.prototype.hasOwnProperty.call(all(), k) ? all()[k] : null,
    getProperties: () => Object.assign({}, all()),
    getKeys: () => Object.keys(all()),
    setProperty: (k, v) => { store.setProperty(k, v); if (snap) snap[k] = String(v); },
    setProperties: p => { store.setProperties(p); if (snap) Object.keys(p).forEach(k => { snap[k] = String(p[k]); }); },
    deleteProperty: k => { store.deleteProperty(k); if (snap) delete snap[k]; },
    refresh: () => { snap = null; }
  };
})(PropertiesService.getUserProperties());
const CHUNK_CHARS = 2500; // x up to 3 bytes (Hebrew = 2) stays well under 9 KB

function putBlob(name, obj) {
  delBlob(name);
  const s = JSON.stringify(obj);
  const n = Math.max(1, Math.ceil(s.length / CHUNK_CHARS));
  const props = {};
  props[name + '#n'] = String(n);
  for (let i = 0; i < n; i++) props[name + '#' + i] = s.substr(i * CHUNK_CHARS, CHUNK_CHARS);
  UP.setProperties(props);
}
function getBlob(name, fallback) {
  const n = parseInt(UP.getProperty(name + '#n') || '0', 10);
  if (!n) return fallback;
  let s = '';
  for (let i = 0; i < n; i++) s += UP.getProperty(name + '#' + i) || '';
  try { return JSON.parse(s); } catch (e) { return fallback; }
}
function delBlob(name) {
  const n = parseInt(UP.getProperty(name + '#n') || '0', 10);
  for (let i = 0; i < n; i++) UP.deleteProperty(name + '#' + i);
  UP.deleteProperty(name + '#n');
}

// ---- thread registry ----
function migrateOldMap() {
  const old = UP.getProperty('threadMap'); // v1 stored everything in one property
  if (!old) return;
  try {
    const m = JSON.parse(old);
    const props = {};
    Object.keys(m).forEach(id => { if (!UP.getProperty('t_' + id)) props['t_' + id] = JSON.stringify(m[id]); });
    UP.setProperties(props);
  } catch (e) { return; }
  UP.deleteProperty('threadMap');
}
function getThreadMap() {
  migrateOldMap();
  const all = UP.getProperties();
  const map = {};
  Object.keys(all).forEach(k => {
    if (k.indexOf('t_') === 0) { try { map[k.slice(2)] = JSON.parse(all[k]); } catch (e) { /* skip corrupt entry */ } }
  });
  return map;
}
function saveThread(threadId, entry) { UP.setProperty('t_' + threadId, JSON.stringify(entry)); }
function isLogged(entry, msgId) { return (entry.done || []).indexOf(msgId) !== -1; }
function markLogged(entry, msgId) {
  entry.done = entry.done || [];
  if (entry.done.indexOf(msgId) === -1) entry.done.push(msgId);
}

// ---- queue session ----
function startSession(steps) {
  delBlob('judgments');
  putBlob('sessionQueue', steps);
  UP.setProperty('sessionIndex', '0');
}
function loadSession() {
  return { queue: getBlob('sessionQueue', []), index: parseInt(UP.getProperty('sessionIndex') || '0', 10) };
}
function setSessionIndex(i) { UP.setProperty('sessionIndex', String(i)); }
function clearSession() { delBlob('sessionQueue'); delBlob('judgments'); UP.deleteProperty('sessionIndex'); }

// ======================= OUTBOX (events waiting to be uploaded to the gateway) =======================
// One property per event ("o_<hash of eventId>", so re-queueing the same event just overwrites it).
// Events the gateway REJECTS (not retried: they would be rejected again) move to "x_..." for inspection.
const OUTBOX_MAX = 250;     // an event is ~0.7 KB and the UserProperties total quota is ~500 KB
const OUTBOX_BATCH = 50;    // events per upload request (the gateway accepts up to 100)

function outboxKey(eventId) {
  // A short hash, not the id itself: property keys are limited to ~128 chars and status event ids can be long.
  const hex = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(eventId), Utilities.Charset.UTF_8)
    .map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
  return 'o_' + hex.slice(0, 40);
}
function outboxKeys() { return Object.keys(UP.getProperties()).filter(k => k.indexOf('o_') === 0).sort(); }
function outboxCount() { return outboxKeys().length; }
function rejectedCount() { return Object.keys(UP.getProperties()).filter(k => k.indexOf('x_') === 0).length; }
// The add-on's storage (UserProperties) holds about 500,000 characters in all (measured in the spike). The registry only grows, so
// closed conversations are COMPACTED (compactRegistry_), and a banner still warns if the storage nears its limit.
const STORAGE_WARN_CHARS = 400000;

// ---- registry compaction: hot entry here, cold storage in the group log ----
// A conversation closed for COMPACT_AFTER_DAYS keeps its registry KEY (so the scans still count it as tracked, the coverage
// heartbeat is unchanged, and the card beside its email still shows it) but only a small entry: topic, recipients, subject,
// closed, status and `lastReported` = the date of its last message, which the library treats as "everything up to here is
// logged". The full detail (logged message ids, ratings) is already in the group log; hydrate_() reads it back for ONE
// conversation through the gateway (restore with a threadId) when a card needs it. Compacted only when every message is logged
// (ReplyTrackingLib.compactionWatermark) and nothing of the conversation waits in the outbox or was refused.
const COMPACT_AFTER_DAYS = 30;
function compactRegistry_(budgetMs) {
  const t0 = Date.now(), now = new Date().toISOString();
  const all = UP.getProperties();
  const pendingThreads = new Set();
  Object.keys(all).filter(k => k.indexOf('o_') === 0 || k.indexOf('x_') === 0).forEach(k => {
    try { const v = JSON.parse(all[k]); pendingThreads.add((v.event || v).threadId); } catch (e) { /* unreadable: ignore */ }
  });
  let compacted = 0;
  for (const k of Object.keys(all)) {
    if (k.indexOf('t_') !== 0 || Date.now() - t0 > (budgetMs || 20000)) continue;
    let entry;
    try { entry = JSON.parse(all[k]); } catch (e) { continue; }
    const id = k.slice(2);
    if (!entry.closed || entry.compacted || pendingThreads.has(id)) continue;
    if (!entry.closedSeen) { entry.closedSeen = now; saveThread(id, entry); continue; }   // the clock starts when a check first sees it closed
    if (Date.now() - Date.parse(entry.closedSeen) < COMPACT_AFTER_DAYS * 86400000) continue;
    const mark = cfgLib_().compactionWatermark(id, entry);
    if (!mark) continue;
    const small = { topic: entry.topic || '', recipients: entry.recipients || '', subject: entry.subject || '', closed: true, lastReported: mark, compacted: true };
    if (entry.status) small.status = entry.status;
    if (entry.campaignId) small.campaignId = entry.campaignId;   // campaigns: later rows of the conversation keep their campaign
    saveThread(id, small);
    compacted++;
  }
  return compacted;
}
/** A compacted entry with its detail read back from the group log (one conversation), for a card. Unchanged if not compacted or the log is unreachable. */
function hydrate_(threadId, entry) {
  if (!entry || !entry.compacted) return entry;
  try {
    const r = ReplyTrackingLib.fetchHistory(identityToken(), CODE_VERSION, threadId);
    const h = r && r.ok && (r.threads || []).filter(x => x.threadId === threadId)[0];
    if (!h) return entry;
    return Object.assign({}, entry, { done: (h.done || []).concat(entry.done || []), tags: Object.assign({}, h.tags || {}, entry.tags || {}) });
  } catch (e) { return entry; }   // the thread card then says "rated (the rating is in the group log)"
}
function storageUsed_() { const all = UP.getProperties(); return Object.keys(all).reduce((n, k) => n + k.length + String(all[k]).length, 0); }
/** Events the gateway refused ("x_...") share the ~500 KB property quota with the registry and the outbox: drop them after a while. */
const REJECTED_KEEP_DAYS = 30;
function purgeRejected_(nowMs) {
  const all = UP.getProperties();
  let n = 0;
  Object.keys(all).filter(k => k.indexOf('x_') === 0).forEach(k => {
    let at = NaN;
    try { at = Date.parse(JSON.parse(all[k]).at); } catch (e) { /* unreadable: drop it */ }
    if (isNaN(at) || (nowMs || Date.now()) - at > REJECTED_KEEP_DAYS * 86400000) { UP.deleteProperty(k); n++; }
  });
  return n;
}

/**
 * Queues an event locally (fast, no network). Throws if the backlog is full, so the user sees it instead of data silently piling up.
 * Reading every property to count the outbox costs ~180 ms once it holds a few hundred, so a running counter ("outboxN") is kept;
 * it is re-synced with the real count whenever it says "full" and at the end of every upload.
 */
function enqueueEvent(ev) {
  const key = outboxKey(ev.eventId);
  if (UP.getProperty(key) === null) {
    let n = parseInt(UP.getProperty('outboxN') || '0', 10);
    if (n >= OUTBOX_MAX) n = outboxCount();   // the counter may be stale: check the truth before refusing
    if (n >= OUTBOX_MAX) {
      UP.setProperty('outboxN', String(n));
      throw new Error(t('err.outboxFull', OUTBOX_MAX));
    }
    if (n === 0) UP.setProperty('outboxSince', String(Date.now()));   // age of the oldest waiting record (see ensureTrigger_)
    UP.setProperty('outboxN', String(n + 1));
    UP.setProperty(key, JSON.stringify(ev));
    // The first waiting record makes sure the trigger exists, also for a member who never opens the home card (card beside an email).
    if (n === 0) { try { maybeScan_(); } catch (e) { /* the next home open does it */ } }
    return;
  }
  UP.setProperty(key, JSON.stringify(ev));
}

function identityToken() { try { return ScriptApp.getIdentityToken(); } catch (e) { return null; } }
/**
 * No click waits for an upload (owner, 14 Dec 2026): the background trigger uploads every SYNC_HOURS, and every member has it,
 * whether or not the Settings "daily check" is on. "Upload now" stays. Apps Script has no fetch timeout and one gateway call took
 * ~35 s once, so a click only asks the gateway when it needs the answer.
 */
const QUICK_MS = 6000;               // "the last settings refresh was quick" (configRefreshQuick_)
const STUCK_OUTBOX_MS = 6 * 3600 * 1000;   // the background run should have uploaded by now
function setUploadStatus(obj) {
  UP.setProperty('uploadStatus', JSON.stringify(Object.assign({ at: new Date().toISOString() }, obj)));
  // When uploads started failing (the home card's banner appears only after a day of failures, not on one slow call).
  if (obj.ok === false) { if (!UP.getProperty('failingSince')) UP.setProperty('failingSince', String(Date.now())); }
  else UP.deleteProperty('failingSince');
}
function getUploadStatus() { try { return JSON.parse(UP.getProperty('uploadStatus') || 'null'); } catch (e) { return null; } }

// ---- group settings (targets, templates, topics, rubric) ----
// The gateway serves them (ReplyTrackingLib.fetchConfig); members have no access to the owner's data Sheet. The last good copy is
// kept HERE (blob `cfg` = { version, tabs }), because the stateless library may not store anything, and handed to the library once
// per execution (ReplyTrackingLib.useConfig) by cfgLib_(). So a click never waits for the gateway, and when the gateway is down the
// cards keep working from the saved copy. Refreshed by the background checks (every LIGHT_CHECK_HOURS), and inside a click only
// when there is no copy yet, or the copy was last confirmed more than CONFIG_STALE_MS ago and the last refresh was quick.
const CONFIG_STALE_MS = 24 * 3600 * 1000;
let _cfgReady = false, _cfgTried = false;   // per execution
/** The library, with the group settings loaded. Use it for every call that reads targets, templates, topics or the rubric. */
function cfgLib_() { ensureConfig_(); return ReplyTrackingLib; }
function ensureConfig_(opts) {
  opts = opts || {};
  if ((_cfgReady || _cfgTried) && !opts.refresh) return;   // at most one gateway try per execution unless asked
  _cfgTried = true;
  let cfg = getBlob('cfg', null);
  const checked = parseInt(UP.getProperty('cfgCheckedAt') || '0', 10);
  if (opts.refresh || !cfg || (Date.now() - checked > CONFIG_STALE_MS && configRefreshQuick_())) cfg = refreshConfig_(cfg);
  if (cfg && cfg.tabs) { ReplyTrackingLib.useConfig(cfg); _cfgReady = true; }
}
/** Asks the gateway for newer settings. Returns the copy to use (the new one, or `cached` when unchanged or unreachable). Never throws. */
function refreshConfig_(cached) {
  const t0 = Date.now();
  let r;
  try { r = ReplyTrackingLib.fetchConfig(identityToken(), CODE_VERSION, cached && cached.version); }
  catch (err) { setConfigStatus({ ok: false, error: String((err && err.message) || err), ms: Date.now() - t0 }); return cached; }
  if (!r || !r.ok) {
    if (r && r.error === 'update_required') UP.setProperty('updateRequired', JSON.stringify(r));
    setConfigStatus({ ok: false, error: (r && r.error) || 'no answer', ms: Date.now() - t0 });
    return cached;
  }
  UP.setProperty('cfgCheckedAt', String(Date.now()));
  setConfigStatus({ ok: true, version: r.version, ms: Date.now() - t0 });
  UP.setProperty('cfgFeatures', JSON.stringify(r.features || {}));   // group switches (evidence upload); missing = all off
  if (r.unchanged && cached) return cached;
  if (!r.config || !r.config.tabs) return cached;
  const fresh = { version: r.version, tabs: r.config.tabs };
  putBlob('cfg', fresh);
  return fresh;
}
/**
 * True when a settings refresh inside a click is unlikely to hang it: the last one answered quickly, or it failed more than an hour
 * ago (so a member whose background checks are off still recovers after an outage).
 */
function configRefreshQuick_() {
  const st = getConfigStatus();
  if (!st) return true;
  if (st.ok === false || (st.ms || 0) > QUICK_MS) return Date.now() - (Date.parse(st.at) || 0) > 3600 * 1000;
  return true;
}
function setConfigStatus(obj) { UP.setProperty('cfgStatus', JSON.stringify(Object.assign({ at: new Date().toISOString() }, obj))); }
function getConfigStatus() { try { return JSON.parse(UP.getProperty('cfgStatus') || 'null'); } catch (e) { return null; } }

/**
 * Uploads queued events in batches until the outbox is empty, the gateway refuses, or `maxMs` passes.
 * Returns { sent, duplicates, rejected, remaining, error? }. Never throws.
 */
function flushOutbox(opts) {
  opts = opts || {};
  const maxMs = opts.maxMs || 20000;
  const started = Date.now();
  const lock = LockService.getUserLock();
  if (!lock.tryLock(opts.waitMs || 3000)) return { skipped: 'busy', remaining: outboxCount() };
  UP.refresh();   // see events queued or corrected by other executions
  const total = { sent: 0, duplicates: 0, rejected: 0, remaining: 0 };
  try {
    UP.setProperty('lastFlushAttempt', String(Date.now()));
    for (;;) {
      const all = UP.getProperties();
      const keys = Object.keys(all).filter(k => k.indexOf('o_') === 0).sort();
      total.remaining = keys.length;
      UP.setProperty('outboxN', String(keys.length));   // re-sync the enqueue counter with the truth
      if (!keys.length) { UP.deleteProperty('outboxSince'); setUploadStatus({ ok: true, sent: total.sent, duplicates: total.duplicates, rejected: total.rejected, ms: Date.now() - started }); return total; }
      if (Date.now() - started > maxMs) return total;

      let batchKeys = keys.slice(0, OUTBOX_BATCH);
      let events;
      try {
        // Reply events get their email-signature evidence now (re-read from Gmail; not kept in the outbox). If that takes too
        // long only the finished prefix is uploaded this round and the rest stays queued.
        events = ReplyTrackingLib.attachAuthEvidence(batchKeys.map(k => JSON.parse(all[k])), 15000);
        batchKeys = batchKeys.slice(0, events.length);
      } catch (err) {
        total.error = String((err && err.message) || err);
        setUploadStatus({ ok: false, error: total.error, ms: Date.now() - started });
        return total;
      }
      let res;
      try { res = ReplyTrackingLib.postEvents(events, identityToken(), CODE_VERSION); }
      catch (err) {
        total.error = String((err && err.message) || err);
        setUploadStatus({ ok: false, error: total.error, ms: Date.now() - started });
        return total;
      }
      if (!res.ok) {
        // 'paused' (GCP gateway, 21 Nov 2026): the guard paused this member for an admin review; the events stay queued.
        total.error = res.error === 'paused' ? t('up.paused') : res.error + (res.detail ? ' (' + res.detail + ')' : '');
        setUploadStatus({ ok: false, error: total.error });
        if (res.error === 'update_required') UP.setProperty('updateRequired', JSON.stringify(res));
        return total;
      }
      UP.deleteProperty('updateRequired');
      const byId = {};
      (res.results || []).forEach(r => { if (r && r.eventId) byId[r.eventId] = r; });
      let progressed = 0;
      batchKeys.forEach((k, i) => {
        const r = byId[events[i].eventId];
        if (!r) return;   // not acknowledged: keep it queued
        if (r.status === 'accepted') { total.sent++; UP.deleteProperty(k); progressed++; markerDone_(events[i]); }
        else if (r.status === 'duplicate') { total.duplicates++; UP.deleteProperty(k); progressed++; markerDone_(events[i]); }
        else {
          total.rejected++; progressed++;
          UP.setProperty('x_' + k.slice(2), JSON.stringify({ event: events[i], reason: r.reason || 'rejected', at: new Date().toISOString() }));
          UP.deleteProperty(k);
          markerRefused_(events[i]);   // an untrack marker the log refuses undoes the local change (UNTRACK.md section 6)
        }
      });
      if (!progressed) { total.error = t('err.noAck'); setUploadStatus({ ok: false, error: total.error }); return total; }
    }
  } finally {
    lock.releaseLock();
  }
}

// No separate upload trigger (removed 23 Nov 2026): an add-on may hold only one time-based trigger per user (the check trigger,
// which uploads waiting records every LIGHT_CHECK_HOURS), and add-on triggers may not run more often than hourly.

// ======================= LANGUAGE (Hebrew / English) =======================
// The texts live in the library (ReplyTrackingLib.getStrings), so a wording fix reaches everyone without a new Code.gs.
// Default: Hebrew (members are Israeli doctors); Settings switches to English. The member's Gmail language is NOT detected on purpose:
// both commonEventObject.userLocale ("useLocaleFromApp") and Session.getActiveUserLocale() need the extra script.locale scope
// (verified 17 Nov 2026: the home card failed with "Required permissions: .../auth/script.locale"), and every member would have to re-approve.
// Direction: CardService has no direction setting. Gmail mirrors the whole layout when ITS language is Hebrew; inside a card each line of
// interface text is wrapped in a right-to-left isolate (U+2067..U+2069) in Hebrew mode, and email text in a first-strong isolate
// (U+2068..U+2069), so punctuation, numbers and mixed Hebrew/English stay in the right order whatever language Gmail itself uses.
let _str = null;
const DEFAULT_LANG = 'he';
/**
 * The interface language: the member's choice; before they choose, Gmail's own language (Hebrew Gmail -> Hebrew, any other -> English),
 * and DEFAULT_LANG if Gmail's language is not known yet. Verified 18 Nov 2026: Gmail lays the add-on panel out right-to-left ONLY when
 * Gmail itself is in Hebrew; CardService has no alignment setting (Columns render nothing in Gmail), so Hebrew text in an English Gmail
 * stays left-aligned. Gmail's language comes with every event once the manifest sets useLocaleFromApp (scope script.locale).
 */
function lang_() { return UP.getProperty('lang') || (gmailLocale_() ? (gmailIsHebrew_() ? 'he' : 'en') : DEFAULT_LANG); }
function gmailLocale_() { return UP.getProperty('gmailLocale') || ''; }
function gmailIsHebrew_() { return /^(he|iw)/i.test(gmailLocale_()); }
/** Remembers Gmail's language from an event (entry points call it). */
function noteLocale_(e) {
  const loc = e && e.commonEventObject && e.commonEventObject.userLocale;
  if (loc && loc !== UP.getProperty('gmailLocale')) { UP.setProperty('gmailLocale', loc); _str = null; }
}
/** Hebrew chosen while Gmail is in another language: the panel stays left-to-right. A short note and a link to Gmail's language setting. */
function rtlHint_(section) {
  if (lang_() !== 'he' || !gmailLocale_() || gmailIsHebrew_()) return;
  section.addWidget(para('<i>' + t('set.rtlHint') + '</i>'));
  section.addWidget(CardService.newTextButton().setText(ui(t('set.rtlLink'))).setOpenLink(CardService.newOpenLink().setUrl('https://mail.google.com/mail/#settings/general')));
}
function isRtl_() { return lang_() === 'he'; }
/** Whether Gmail lays the PANEL out right to left: only when Gmail itself is in Hebrew (verified 18 and 20 Nov 2026). Before Gmail's language
 *  is known, assume it matches the add-on's language. Layout decisions (button order, arrow direction) follow this, not the add-on's language. */
function panelRtl_() { return gmailLocale_() ? gmailIsHebrew_() : isRtl_(); }
/** Interface text by key; {0}, {1}… are replaced by the arguments. Unknown keys show the key itself, so a missing text is visible, not fatal. */
function t(key) {
  if (!_str) { try { _str = ReplyTrackingLib.getStrings(lang_()); } catch (e) { _str = {}; } }
  const args = Array.prototype.slice.call(arguments, 1);
  const s = _str[key] === undefined ? key : _str[key];
  return String(s).replace(/\{(\d+)\}/g, (m, i) => args[i] === undefined ? m : String(args[i]));
}
function isolate_(s, open) { return open + String(s).replace(/<br>/g, '⁩<br>' + open) + '⁩'; }
/** Interface text: right-to-left in Hebrew mode, untouched in English mode. */
function ui(s) { return isRtl_() ? isolate_(s, '⁧') : String(s); }
/** Text written by people (emails, subjects): each line takes the direction of its own first letter. */
function userText(s) { return isolate_(s, '⁨'); }
function header(title, subtitle) {
  const h = CardService.newCardHeader().setTitle(ui(title));
  return subtitle ? h.setSubtitle(subtitle) : h;
}
/** A header whose title is text written by people (an email subject): plain text, takes the direction of its first letter. */
function headerUser_(title, subtitle) {
  const h = CardService.newCardHeader().setTitle(userText(title));
  return subtitle ? h.setSubtitle(subtitle) : h;
}

// ======================= SMALL HELPERS =======================
/** HTML-escape for TextParagraph / DecoratedText ONLY. Plain-text widgets (selection items, headers) must NOT be escaped. */
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function nl2br(s) { return String(s).replace(/\r?\n/g, '<br>'); }
function para(text) { return CardService.newTextParagraph().setText(ui(text)); }
/** A paragraph of email text (already escaped): its own direction per line, whatever the interface language. */
function contentPara(html) { return CardService.newTextParagraph().setText(userText(html)); }
function button(text, fn, params) {
  const a = CardService.newAction().setFunctionName(fn);
  if (params) a.setParameters(params);
  return CardService.newTextButton().setText(ui(text)).setOnClickAction(a);
}
/**
 * Two buttons side by side, the first one on the reading side of the add-on's language (right in Hebrew, left in English).
 * Gmail mirrors button sets when Gmail itself is in Hebrew, so swap only when the add-on's language and the panel's direction differ
 * (verified 20 Nov 2026, docs/design/panel-reality-check.md B1: swapping in a Hebrew Gmail put the primary button on the LEFT).
 */
function buttonPair(first, second) {
  return isRtl_() !== panelRtl_() ? CardService.newButtonSet().addButton(second).addButton(first) : CardService.newButtonSet().addButton(first).addButton(second);
}
function note(text) { return CardService.newActionResponseBuilder().setNotification(CardService.newNotification().setText(ui(text))).build(); }
/**
 * Every answer that changes a card. setStateChanged tells Gmail to drop its saved cards: without it the home card kept its old numbers
 * after an action on the card beside an email, even after reopening the panel (clicked 25 Dec 2026).
 */
function response_() { return CardService.newActionResponseBuilder().setStateChanged(true); }
function noteAndUpdate(text, card) {
  return response_().setNotification(CardService.newNotification().setText(ui(text)))
    .setNavigation(replaceNav_(card)).build();
}
function pushTo(card) { return response_().setNavigation(CardService.newNavigation().pushCard(card)).build(); }
function updateTo(card) { return response_().setNavigation(replaceNav_(card)).build(); }

/**
 * Gmail's Back shows cards as they were built. So after a change made from a conversation card, the whole stack is rebuilt the way the
 * member got there (`thrFrom`: 'inq' = home > My inquiries > conversation, 'home' = home > conversation, 'ctx' = the card beside an email).
 * `_fromThread` marks the next response; it is set while its card is built, so updateTo / noteAndUpdate need no change at the call.
 */
let _fromThread = false;
function replaceNav_(card) {
  const nav = CardService.newNavigation();
  if (!_fromThread) return nav.updateCard(card);
  _fromThread = false;
  const from = UP.getProperty('thrFrom');
  nav.popToRoot();
  if (from === 'ctx') return nav.updateCard(card);
  nav.updateCard(onHomepage());
  if (from !== 'home') nav.pushCard(buildInquiriesCard());
  return nav.pushCard(card);
}

// ======================= SHARED CARD PIECES (redesign, 17 Nov 2026) =======================
/** A Material icon for a DecoratedText; falls back to a built-in icon if this Gmail does not support Material icons in add-ons. */
// Each CardService call costs ~1 ms and an icon takes four, so each icon is built once per execution and reused by every row.
const _icons = {};
function icon_(name) {
  if (_icons[name]) return _icons[name];
  try { return (_icons[name] = CardService.newIconImage().setMaterialIcon(CardService.newMaterialIcon().setName(name))); }
  catch (e) { return CardService.newIconImage().setIcon(CardService.Icon.DESCRIPTION); }
}
/**
 * One row: { icon, top, text, bottom, fn, params, button, wrap }. `text`/`top`/`bottom` are HTML-escaped interface or user text already
 * wrapped by the caller (ui() / userText()). With `fn` the whole row is the click target.
 */
function row_(o) {
  const d = CardService.newDecoratedText().setText(o.text).setWrapText(o.wrap !== false);
  if (o.icon) d.setStartIcon(icon_(o.icon));
  if (o.top) d.setTopLabel(o.top);
  if (o.bottom) d.setBottomLabel(o.bottom);
  if (o.fn) { const a = CardService.newAction().setFunctionName(o.fn); if (o.params) a.setParameters(o.params); d.setOnClickAction(a); }
  if (o.button) d.setButton(o.button);
  if (o.link) d.setOpenLink(CardService.newOpenLink().setUrl(o.link));
  if (o.endIcon) { try { d.setEndIcon(icon_(o.endIcon)); } catch (e) { /* end icons unsupported here: the row still works */ } }
  return d;
}
/** A forward arrow in the add-on's reading direction (left in Hebrew, right in English): marks a row whose tap moves on.
 *  Deliberately follows the add-on's language, not Gmail's layout direction (owner's decision, 20 Nov 2026). */
function forwardIcon_() { return isRtl_() ? 'chevron_left' : 'chevron_right'; }
function filledButton_(text, fn, params) { return button(text, fn, params).setTextButtonStyle(CardService.TextButtonStyle.FILLED); }
/** The bottom bar: one primary (filled) button and an optional secondary one. */
function footer_(builder, primary, secondary) {
  const f = CardService.newFixedFooter().setPrimaryButton(primary.setTextButtonStyle(CardService.TextButtonStyle.FILLED));
  if (secondary) f.setSecondaryButton(secondary);
  builder.setFixedFooter(f);
}
/** The card's ⋮ menu: the less frequent destinations, so the home card itself stays about work. */
function addMenu_(builder) {
  const act = (label, fn) => CardService.newCardAction().setText(label).setOnClickAction(CardService.newAction().setFunctionName(fn));
  builder.addCardAction(act(t('menu.inquiries'), 'onInquiries'));
  builder.addCardAction(act(t('menu.search'), 'onScanManualPrompt'));
  builder.addCardAction(act(t('menu.settings'), 'onSettingsHome'));
  const help = docsUrl_('guide');   // the member guide in the interface language (plan U7)
  if (help) builder.addCardAction(CardService.newCardAction().setText(t('menu.help')).setOpenLink(CardService.newOpenLink().setUrl(help)));
  if (DEV_TOOLS && typeof devMenu_ === 'function') devMenu_(builder, act);   // test copies only (devMenu_ lives in a test-only file)
}
/** A member documentation page in the interface language, or '' (also when the library predates getDocsUrl). */
function docsUrl_(page) {
  try { return ReplyTrackingLib.getDocsUrl(page, lang_()) || ''; } catch (e) { return ''; }
}
/** Rows that open the member documentation (Settings): how to use it, your data, about the project. */
function docsSection_() {
  const sec = CardService.newCardSection().setHeader(ui(t('set.docsHeader')));
  [['guide', 'help', 'set.docsGuide'], ['data', 'shield', 'set.docsData'], ['about', 'info', 'set.docsAbout']].forEach(([page, ic, key]) => {
    const url = docsUrl_(page);
    if (url) sec.addWidget(row_({ icon: ic, text: ui(t(key)), link: url, endIcon: 'open_in_new' }));
  });
  return sec;
}
/** "All saved to the group log" or "N records waiting": the only upload information on everyday cards. */
function statusLine_() {
  const n = outboxCount();
  return n ? row_({ icon: 'cloud_upload', text: ui(n === 1 ? t('status.waitingOne') : t('status.waiting', n)), bottom: ui(n === 1 ? t('status.waitingHintOne') : t('status.waitingHint')) })
           : row_({ icon: 'cloud_done', text: ui(t('status.saved')) });
}
const FAILING_BANNER_MS = 24 * 3600 * 1000;
const OUTBOX_WARN = 200;
/** A banner only when the member must act: an update is needed, uploads have failed for over a day, or the queue is nearly full. */
function problemSection_() {
  const lines = [];
  if (UP.getProperty('updateRequired')) lines.push(t('banner.update'));
  const st = getUploadStatus();
  const firstFail = parseInt(UP.getProperty('failingSince') || '0', 10);
  if (st && st.ok === false && firstFail && Date.now() - firstFail > FAILING_BANNER_MS) lines.push(t('banner.failing', esc(fmtDate(new Date(firstFail).toISOString()))));
  const n = outboxCount();
  if (n >= OUTBOX_WARN) lines.push(t('banner.full', n, OUTBOX_MAX));
  const refused = rejectedCount();
  if (refused) lines.push(t('banner.rejected', refused, REJECTED_KEEP_DAYS));
  if (storageUsed_() > STORAGE_WARN_CHARS) lines.push(t('banner.storage'));
  checkVersions().forEach(v => lines.push(v));   // our own text with a link: not escaped
  if (!lines.length) return null;
  const s = CardService.newCardSection();
  lines.forEach(l => s.addWidget(row_({ icon: 'warning', text: ui(l) })));
  return s;
}
/** "today 07:02" / "16 Nov 2026" for the home card's subtitle. */
function whenText_(iso) {
  const d = new Date(iso);
  const tz = Session.getScriptTimeZone();
  if (Utilities.formatDate(d, tz, 'yyyyMMdd') === Utilities.formatDate(new Date(), tz, 'yyyyMMdd')) return (isRtl_() ? 'היום ' : 'today ') + Utilities.formatDate(d, tz, 'HH:mm');
  return fmtDate(iso);
}
function daysSince_(iso) { return Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86400000)); }

// ---- conversations the member switched off ("not an inquiry"): never offered again, counted as declined in the coverage heartbeat ----
function declinedIds_() { return getBlob('declined', []); }
function addDeclined_(ids) {
  const cur = declinedIds_();
  ids.forEach(id => { if (cur.indexOf(id) === -1) cur.push(id); });
  putBlob('declined', cur.slice(-2000));
}

// ======================= STOP TRACKING (docs/features/UNTRACK.md) =======================
// "This is not an inquiry" for a conversation that was already tracked. The group log only grows, so the add-on queues a marker row
// (kind `untrack`, value untracked | tracked; the latest one per conversation decides) and forgets the conversation locally:
//   blob `untrackedIds` = thread ids whose latest marker is `untracked` (last 2000); the source of truth on this side. They are also in `declined`.
//   blob `untracked`    = { <threadId>: entry }, a saved copy of the registry entry (last 100) so tracking it again brings the ratings back.
//                         `pendingMarker` is set until the marker has uploaded.
// The live registry (`t_<id>`) is the gate: a trigger that started before the click may write a stale entry back, so purgeUntracked_() runs
// at the start of every check and of the home card.
const UNTRACKED_IDS_MAX = 2000;
const UNTRACKED_COPIES_MAX = 100;
function untrackedIds_() { return getBlob('untrackedIds', []); }
function untrackedCopies_() { return getBlob('untracked', {}); }
function addUntrackedId_(id) {
  const cur = untrackedIds_();
  if (cur.indexOf(id) === -1) cur.push(id);
  putBlob('untrackedIds', cur.slice(-UNTRACKED_IDS_MAX));
}
function removeIdFrom_(blob, id) {
  const cur = getBlob(blob, []);
  if (cur.indexOf(id) !== -1) putBlob(blob, cur.filter(x => x !== id));
}
/** Deletes the live registry entry and the evidence waiting entry of every untracked conversation (a stale write-back may have restored them). */
function purgeUntracked_() {
  untrackedIds_().forEach(id => {
    if (UP.getProperty('t_' + id) !== null) UP.deleteProperty('t_' + id);
    if (UP.getProperty('ev_' + id) !== null) UP.deleteProperty('ev_' + id);
  });
}
/**
 * What tracking an untracked conversation again brings back: { full, fields }. `full` = the saved copy (a whole entry); otherwise the group
 * log's summary of the conversation (done, tags, closed, status, recipients, silentSince). null when neither can be had (log unreachable, or
 * it has nothing): the caller then tracks nothing.
 */
function retrackBase_(id) {
  const saved = untrackedCopies_()[id];
  if (saved) { const f = Object.assign({}, saved); delete f.pendingMarker; return { full: true, fields: f }; }
  try {
    const r = ReplyTrackingLib.fetchHistory(identityToken(), CODE_VERSION, id);
    const h = r && r.ok && (r.threads || []).filter(x => x.threadId === id)[0];
    if (!h) return null;
    const f = { closed: !!h.closed, done: h.done || [], tags: h.tags || {} };
    if (h.recipients) f.recipients = h.recipients;
    if (h.status) f.status = h.status;
    if (h.silentSince) f.silentSince = h.silentSince;
    if (h.campaignId) f.campaignId = h.campaignId;              // the log's restore names the campaign of its first sent row
    return { full: false, fields: f };
  } catch (err) { return null; }
}
/**
 * THE one way to start tracking a conversation: every path that creates a registry entry goes through here (triage and search, the topic
 * step, the card beside an email, a draft that was sent, a new inquiry sent from the panel, campaigns). `entry` = an entry the caller already
 * built (else it is built from Gmail). Returns the saved entry, or null when nothing was changed because the conversation was untracked and
 * its earlier entry could not be fetched from the group log (callers say `untrack.offline`). `base` = a retrackBase_ the caller already has.
 * An untracked conversation comes back with its earlier entry (done, tags...), the chosen topic, and a `tracked` marker in the outbox.
 */
/** A conversation the last check did not see (an inquiry just sent) counts in "Tracking X of Y" at once. */
function noteNewConversation_(id) {
  let s;
  try { s = JSON.parse(UP.getProperty('scanState') || 'null'); } catch (e) { return; }
  if (!s || !s.missing || s.missing.indexOf(id) !== -1) return;   // one the check did find is counted by trackedCount_
  s.registered = (s.registered || 0) + 1;
  s.unionThreadsFound = (s.unionThreadsFound || 0) + 1;
  UP.setProperty('scanState', JSON.stringify(s));
}
/** One conversation was just tracked or written to: its state, so the home counts and lists include it at once. */
function refreshTracked_(id, entry) {
  try {
    refreshInquiryStates_({ [id]: entry }, 3000, true);
    const s = ((getBlob('inqState', null) || {}).states || {})[id];
    if (s && s.lastUnionMsgId && !isLogged(entry, s.lastUnionMsgId)) notePending_(id, [s.lastUnionMsgId]);
  } catch (e) { /* the next check adds it */ }
}
/** Adds a conversation's unrated replies to what "replies to rate" is counted from. */
function notePending_(threadId, msgIds) {
  const cur = (getBlob('scanIds', null) || {}).pending || [];
  const add = msgIds.filter(m => !cur.some(p => p[1] === m)).map(m => [threadId, m]);
  if (add.length) saveScanIds_('pending', cur.concat(add));
}
/** A thread card has just read its conversation from Gmail: keep the cached state and the home counts in step (no extra Gmail read). */
function noteThreadSeen_(threadId, tl, entry) {
  const items = tl.items;
  if (!items.length) return;
  const replies = items.filter(x => x.kind === 'reply');
  const state = {
    first: items[0].date, last: items[items.length - 1].date, count: items.length, lastMine: items[items.length - 1].kind === 'sent',
    unionReplied: replies.length > 0, lastUnionMsgId: replies.length ? replies[replies.length - 1].msgId : '', subject: String(tl.subject || '').slice(0, 80)
  };
  const cache = getBlob('inqState', null) || { needsFull: true, states: {} };
  const old = cache.states[threadId];
  if (!old || Object.keys(state).some(k => old[k] !== state[k])) {
    cache.states[threadId] = state;
    if (!cache.at) cache.at = new Date().toISOString();
    putBlob('inqState', cache);
  }
  notePending_(threadId, replies.filter(x => !isLogged(entry, x.msgId) && !(entry.lastReported && x.date <= entry.lastReported)).map(x => x.msgId));
}
function trackThread_(id, topic, entry, base) {
  if (untrackedIds_().indexOf(id) === -1) {
    const e = entry || cfgLib_().buildThreadRegistration(id, topic);
    if (UP.getProperty('t_' + id) === null) noteNewConversation_(id);
    saveThread(id, e);
    removeIdFrom_('declined', id);
    refreshTracked_(id, e);
    return e;
  }
  base = base || retrackBase_(id);
  if (!base) return null;
  const fresh = base.full ? (entry || {}) : (entry || cfgLib_().buildThreadRegistration(id, topic));   // from the log: the subject comes from Gmail now
  const restored = Object.assign({}, fresh, base.fields, { topic: topic || base.fields.topic || fresh.topic || '' });
  const retopic = !!base.fields.topic && restored.topic !== base.fields.topic;
  if (retopic && outboxCount() + 2 > OUTBOX_MAX) throw new Error(t('err.outboxFull', OUTBOX_MAX));   // both rows or neither
  enqueueEvent(ReplyTrackingLib.buildUntrackEvent(id, myEmail(), 'tracked'));   // may throw (outbox full): nothing has been changed yet
  // Tracked again under another topic: the log must hear it, because a topic change already there would outrank the new rows.
  if (retopic) enqueueEvent(ReplyTrackingLib.buildTopicEvent(id, myEmail(), restored.topic, base.fields.topic));
  saveThread(id, restored);
  refreshTracked_(id, restored);
  removeIdFrom_('untrackedIds', id);
  removeIdFrom_('declined', id);
  const cm = restored.campaignId ? campMap_() : null;
  if (cm && cm[restored.campaignId] && !cm[restored.campaignId].threadId) {   // never take over a campaign sent from another conversation
    cm[restored.campaignId].sentAt = restored.sentAt || new Date().toISOString(); cm[restored.campaignId].threadId = id;   // entries keep no sent time: now, as campMarkSent_ does
    putBlob('camp', cm);
  }
  const copies = untrackedCopies_();
  if (copies[id]) { delete copies[id]; putBlob('untracked', copies); }
  return restored;
}
/** An untrack marker was accepted by the log: its saved copy is no longer waiting on it. */
function markerDone_(ev) {
  if (!ev || ev.kind !== 'untrack' || ev.value !== 'untracked') return;
  try {
    const copies = untrackedCopies_();
    if (copies[ev.threadId] && copies[ev.threadId].pendingMarker) { delete copies[ev.threadId].pendingMarker; putBlob('untracked', copies); }
  } catch (err) { /* the flag only marks "not uploaded yet" */ }
}
/**
 * The log refused an untrack marker (flushOutbox's rejected branch): the add-on and the log must not disagree, so the local change is undone.
 * untracked -> the conversation is tracked again (home says so once); tracked -> it stays untracked. Ignored when the member has changed
 * the conversation since (a later marker decides).
 */
function markerRefused_(ev) {
  if (ev && ev.kind === 'topic') { topicRefused_(ev); return; }
  if (!ev || ev.kind !== 'untrack') return;
  const id = ev.threadId;
  try {
    const inIds = untrackedIds_().indexOf(id) !== -1;
    if (ev.value === 'untracked' && inIds) {
      const copies = untrackedCopies_(), copy = copies[id];
      removeIdFrom_('untrackedIds', id);
      removeIdFrom_('declined', id);
      if (copy) {
        delete copy.pendingMarker;
        if (UP.getProperty('t_' + id) === null) saveThread(id, copy);
        delete copies[id];
        putBlob('untracked', copies);
      }
      const shown = getBlob('untrackRefused', []);
      shown.push({ threadId: id, subject: (copy && copy.subject) || '' });
      putBlob('untrackRefused', shown.slice(-5));
    } else if (ev.value === 'tracked' && !inIds) {
      addUntrackedId_(id);
      addDeclined_([id]);
      UP.deleteProperty('t_' + id);
    }
  } catch (err) { /* purgeUntracked_ and the next restore set things right */ }
}
/** Home: one row per refused marker, shown once (the conversation is tracked again; tapping opens its card). null when there is none. */
function untrackRefusedSection_() {
  const list = getBlob('untrackRefused', []);
  if (!list.length) return null;
  delBlob('untrackRefused');
  const s = CardService.newCardSection();
  list.forEach(x => s.addWidget(row_({ icon: 'warning', text: ui(t('untrack.refused', userText(esc(x.subject || t('lbl.noSubject'))))), fn: 'onThread', params: { threadId: x.threadId, from: 'home' } })));
  return s;
}

/** Multi-value widgets (checkboxes) only deliver ALL their values via commonEventObject.formInputs; e.formInput is a first-value-only legacy view. */
function formValues(e, name) {
  const ci = e.commonEventObject && e.commonEventObject.formInputs;
  if (ci && ci[name] && ci[name].stringInputs) return ci[name].stringInputs.value || [];
  const v = e.formInput && e.formInput[name];
  if (v === undefined || v === null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}
function formValue(e, name) { const v = formValues(e, name); return v.length ? String(v[0]) : ''; }

// ======================= HOMEPAGE =======================
function uploadSummaryHtml(up) {
  const left = outboxCount();
  if (!up) return left ? t('up.waiting', left) : '';
  if (up.skipped === 'slow') return t('up.slow', left);
  if (up.skipped) return '<i>' + t('up.inProgress') + '</i>';
  if (up.error) return t('up.problem', esc(up.error), left);
  if (left) return t('up.stillWaiting', left);
  if (!(up.sent || up.duplicates)) return t('up.nothing');
  return up.duplicates ? t('up.doneDup', up.sent, up.duplicates) : t('up.done', up.sent);
}

/**
 * HOME (redesign). Only about work: what needs the member (from the daily check), where their inquiries stand, one status line.
 * Settings, search and the inquiry list are in the ⋮ menu; a new install goes through the welcome first.
 */
function onHomepage(e) {
  noteLocale_(e);
  if (!welcomeDone_()) return buildWelcomeCard(1);
  try { purgeUntracked_(); } catch (err) { /* the next check does it */ }   // a stale write-back may have restored an untracked conversation
  try { maybeScan_(); } catch (err) { /* never block the home card */ }
  try { settleDrafts_(); } catch (err) { /* a draft sent from Gmail is picked up next time */ }
  const builder = CardService.newCardBuilder();
  const scan = getScanState();
  const lastCheck = lastCheckAt_(scan);
  builder.setHeader(header(t('app.name'), ui(lastCheck ? t('home.checked', whenText_(lastCheck)) : t('home.notChecked'))));
  addMenu_(builder);
  const problems = problemSection_();
  if (problems) builder.addSection(problems);
  try { const refused = untrackRefusedSection_(); if (refused) builder.addSection(refused); } catch (err) { /* never block the home card */ }

  const replies = scan ? (scan.newReplies !== undefined ? scan.newReplies : scan.newMessages) || 0 : 0;
  const threads = scan ? scan.newThreads || 0 : 0;
  const needs = CardService.newCardSection().setHeader(ui(t('home.needsHeader')));
  // No check for over a day (or never): say so, instead of scanning inside this click. Tapping the row is "Check now".
  // Rows that open something end in a forward arrow (as on the reply card); the action rows are bold (panel reality check, 20 Nov 2026).
  const fwd = forwardIcon_();
  if (!UP.getProperty('scanOff') && checkIsStale_(scan)) needs.addWidget(row_({ icon: 'update', text: ui(lastCheck ? t('home.staleCheck', whenText_(lastCheck)) : t('home.notChecked')), bottom: ui(t('home.staleHint')), fn: 'onCheckNow', endIcon: fwd }));
  if (replies) needs.addWidget(row_({ icon: 'reply', text: ui('<b>' + (replies === 1 ? t('home.replyToRate') : t('home.repliesToRate', replies)) + '</b>'), bottom: ui(t('home.repliesHint')), fn: 'onReview', endIcon: fwd }));
  if (threads) needs.addWidget(row_({ icon: 'move_to_inbox', text: ui('<b>' + (threads === 1 ? t('home.newConv') : t('home.newConvs', threads)) + '</b>'), bottom: ui(t('home.newConvsHint')), fn: 'onReview', endIcon: fwd }));
  let follow = [];
  try { follow = followRows_(); } catch (err) { /* never block the home card */ }
  // A button and an end arrow cannot share a row, so these rows have "Hide" instead of the arrow.
  follow.forEach(f => needs.addWidget(row_({ icon: 'send', text: ui('<b>' + t('follow.row', userText(esc(f.title || t('lbl.noSubject')))) + '</b>'), bottom: ui(t('follow.hint', f.days)), fn: 'onFollowupFor', params: { threadId: f.threadId }, button: button(t('btn.hide'), 'onHideFollow', { threadId: f.threadId }) })));
  if (!replies && !threads && !follow.length) needs.addWidget(row_({ icon: 'check_circle', text: ui(t('home.nothingNeeds')) }));
  builder.addSection(needs);
  try { const msgs = campBannerSection_(); if (msgs) builder.addSection(msgs); } catch (err) { /* never block the home card */ }
  try { const camps = campaignsSection_(); if (camps) builder.addSection(camps); } catch (err) { /* never block the home card */ }

  const inq = CardService.newCardSection().setHeader(ui(t('home.inqHeader')));
  const sum = inquirySummary_();
  if (!sum.total) inq.addWidget(para('<i>' + t('home.noInquiries') + '</i>'));
  if (sum.waitingIma) inq.addWidget(row_({ icon: 'schedule', text: ui(t('home.waitingIma', sum.waitingIma)),
    bottom: sum.longest ? ui(t('home.longest', daysWord(sum.longest.days), userText(esc(sum.longest.subject)))) : '', fn: 'onInquiries', endIcon: fwd }));
  // 'person' (it is the member's move), not 'reply' a second time: "replies to rate" above already uses the reply arrow.
  if (sum.waitingYou) inq.addWidget(row_({ icon: 'person', text: ui(t('home.waitingYou', sum.waitingYou)), bottom: ui(t('home.waitingYouHint')), fn: 'onInquiries', endIcon: fwd }));
  const drafts = pendingDraftCount_();
  if (drafts) inq.addWidget(row_({ icon: 'drafts', text: ui(drafts === 1 ? t('home.draftOne') : t('home.drafts', drafts)), bottom: ui(t('home.draftsHint')), link: gmailUrl_(myEmail(), 'drafts'), endIcon: 'open_in_new' }));
  if (scan && scan.unionThreadsFound) inq.addWidget(row_({ icon: 'radar', text: ui(t('home.coverage', trackedCount_(scan), scan.unionThreadsFound)), bottom: ui(t('home.coverageHint')), fn: 'onInquiries', endIcon: fwd }));
  const n = replies + threads;
  // "New inquiry" sits in the footer when nothing needs review; only when the footer is "Review" does it appear here.
  inq.addWidget(n ? buttonPair(button(t('home.newInquiry'), 'onComposeNewStart'), button(t('home.allInquiries'), 'onInquiries')) : button(t('home.allInquiries'), 'onInquiries'));
  builder.addSection(inq);

  const st = CardService.newCardSection();
  st.addWidget(statusLine_());
  builder.addSection(st);

  if (n) footer_(builder, button(n === 1 ? t('home.reviewOne') : t('home.review', n), 'onReview'), button(t('home.checkNow'), 'onCheckNow'));
  else footer_(builder, button(t('home.newInquiry'), 'onComposeNewStart'), button(t('home.checkNow'), 'onCheckNow'));
  return builder.build();
}
/** "Check now": the daily check on demand (scan, inquiry states, automatic silence), then a fresh home card. */
function onCheckNow() {
  try {
    const checked = parseInt(UP.getProperty('cfgCheckedAt') || '0', 10);   // the background checks refresh it too
    if (Date.now() - checked > 3600 * 1000 && configRefreshQuick_()) { try { ensureConfig_({ refresh: true }); } catch (e) { /* the saved copy stays in use */ } }
    const s = runDailyScan_('home');
    try { campRefresh_(); } catch (e) { /* the saved campaign totals stay */ }
    const n = (s.newReplies || 0) + (s.newThreads || 0);
    return noteAndUpdate(n === 1 ? t('home.checkedOne') : n ? t('home.checkedFound', n) : t('home.checkedNothing'), onHomepage());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** Counts for the home card, from the cached inquiry states (no Gmail reads here: the home card must open fast). */
// A recorded silence stays in "Waiting for the IMA" (time to follow up) until its last message is this old; then it moves to the fold (owner, 13 Dec 2026).
const IGNORED_FOLD_DAYS = 45;
function folded_(e, s) { return !!(e.silentSince && s && daysSince_(s.last) >= IGNORED_FOLD_DAYS); }

function inquirySummary_() {
  const map = getThreadMap();
  const st = (getBlob('inqState', null) || {}).states || {};
  const out = { total: Object.keys(map).length, waitingIma: 0, waitingYou: 0, longest: null };
  Object.keys(map).forEach(id => {
    const e = map[id], s = st[id];
    if (e.closed || !s) return;
    if (s.lastMine && folded_(e, s)) return;   // listed under "Ignored by the IMA", not as waiting
    if (s.lastMine) {
      out.waitingIma++;
      const d = daysSince_(s.last);
      if (!out.longest || d > out.longest.days) out.longest = { days: d, subject: e.subject || s.subject || '' };
    } else if (s.unionReplied) out.waitingYou++;
  });
  return out;
}

function uploadResultText_(r) {
  const left = outboxCount();
  return r.skipped ? t('up.inProgress') : r.error ? t('up.problemShort', r.error) : left ? t('up.stillWaiting', left) : t('up.uploaded');
}
function onUploadNow() {
  const up = flushOutbox({ maxMs: 25000 });
  return noteAndUpdate(uploadResultText_(up), onHomepage());
}

// ======================= DAILY SCAN ("new to log" on the home card) =======================
// A Gmail add-on cannot badge its icon (one logo URL for everyone), so the cue is a section at the top of the home card. Once a
// day the check trigger (`lightCheckTrigger`, installed on the first home-card open; Settings turns it off) counts new union threads and new messages in tracked
// threads, records an observation heartbeat with coverage numbers, and uploads waiting events. If the trigger has not run for over
// 26 hours, the home card does the scan itself.
const SCAN_STALE_MS = 26 * 3600 * 1000;
/** "Tracking X of Y": the last scan's count, plus conversations it found untracked that have been tracked since. */
function trackedCount_(scan) {
  const since = (scan.missing || []).filter(id => UP.getProperty('t_' + id) !== null).length;
  return Math.min(scan.unionThreadsFound || 0, (scan.registered || 0) + since);
}
/**
 * The last scan's numbers, with "replies to rate" and "new conversations" RE-COUNTED from the ids it found (blob `scanIds`): whatever was
 * rated, tracked, declined or untracked since is left out, without reading Gmail. So no action has to adjust a count.
 */
function getScanState() {
  let s;
  try { s = JSON.parse(UP.getProperty('scanState') || 'null'); } catch (e) { return null; }
  const ids = s ? getBlob('scanIds', null) : null;
  if (!ids) return s;
  if (ids.pending) {
    s.newReplies = ids.pending.filter(p => {
      const raw = UP.getProperty('t_' + p[0]);
      if (raw === null) return false;
      try { return !isLogged(JSON.parse(raw), p[1]); } catch (e) { return false; }
    }).length;
  }
  if (ids.cands) {
    const declined = new Set(declinedIds_()), cut = UP.getProperty('olderLeft') ? recentCutoff_() : '';
    const open = ids.cands.filter(c => !declined.has(c[0]) && UP.getProperty('t_' + c[0]) === null);
    s.newThreads = open.filter(c => c[1] >= cut).length;
    s.olderThreads = open.length - s.newThreads;
  }
  return s;
}
/** Replaces one of the id lists behind the home counts with what a click has just read from Gmail anyway. */
function saveScanIds_(key, value) {
  const ids = getBlob('scanIds', {});
  ids[key] = value;
  putBlob('scanIds', ids);
}
function runDailyScan_(source) {
  try { purgeUntracked_(); } catch (e) { /* next check */ }   // before the registry is read: a stale write-back may have restored an untracked conversation
  try { settleDrafts_(); } catch (e) { /* next check */ }
  const map = getThreadMap();
  const s = cfgLib_().scanSummary(map, declinedIds_(), UP.getProperty('olderLeft') ? recentCutoff_() : null, true);   // { newThreads, olderThreads, newMessages, newReplies, unionThreadsFound, registered, declined, capped }
  s.at = new Date().toISOString();
  if (s.cands) { putBlob('scanIds', { cands: s.cands, pending: s.pending }); delete s.cands; delete s.pending; }
  UP.setProperty('scanState', JSON.stringify(s));
  const open = Object.keys(map).filter(id => !map[id].closed).length;
  try { enqueueEvent(ReplyTrackingLib.buildCoverageHeartbeatEvent(myEmail(), { open: open, unionThreadsFound: s.unionThreadsFound, registered: s.registered, declined: s.declined, capped: s.capped, source: source })); } catch (e) { /* outbox full: the scan still counts */ }
  try { autoSilenceAll_(map); } catch (e) { /* recorded on the next check */ }
  try { refreshInquiryStates_(map, 12000); } catch (e) { /* the inquiry list falls back to what it has */ }
  try { evQueueNew_(); } catch (e) { /* next check */ }   // new messages of uploaded conversations
  return s;
}
/** Re-reads where each tracked inquiry stands (time-limited) and caches it for the home card and "My inquiries". */
/** `merge`: `map` is only some threads (e.g. those of one review); their states replace the old ones, the rest are kept. */
function refreshInquiryStates_(map, maxMs, merge) {
  const r = cfgLib_().inquiryStates(map || getThreadMap(), maxMs || 12000);
  const prev = getBlob('inqState', null) || {};
  const old = prev.states || {};
  const next = { at: merge && prev.at ? prev.at : new Date().toISOString(), states: Object.assign(r.partial || merge ? old : {}, r.states), partial: r.partial || (merge && !!prev.partial) };
  if (merge && (!prev.states || prev.needsFull)) next.needsFull = true;   // only some threads so far: "My inquiries" still reads them all once
  putBlob('inqState', next);
}

// ---- automatic silence (decided 17 Nov 2026) ----
// When the member's own message is the last one and SILENCE_THRESHOLD_DAYS have passed, the add-on records the same status/no_response row
// a member's click would, marked finalTag=auto. The thread stays OPEN (a late reply still counts); `silentSince` remembers which silence
// was recorded, so it is recorded once, and a new message clears it. When the union replied last, nothing is recorded.
function autoSilence_(threadId, entry, d) {
  if (!entry || entry.closed) return null;
  d = d || cfgLib_().classifyThread(threadId, entry);
  if (!d || !d.due || d.kind === 'abandoned' || d.needsReview || entry.silentSince === d.lastDate) return null;
  enqueueEvent(ReplyTrackingLib.buildSilenceEvent(threadId, ReplyTrackingLib.silenceValueForKind(d.kind), myEmail(), entry, d.lastDate, true));
  entry.silentSince = d.lastDate;
  saveThread(threadId, entry);
  const rec = { threadId: threadId, subject: d.subject || entry.subject || '', lastDate: d.lastDate, daysSince: d.daysSince };
  const pending = getBlob('autoNew', []);           // shown once on the next "Review finished" card
  pending.push(rec);
  putBlob('autoNew', pending.slice(-30));
  return rec;
}
function autoSilenceAll_(map) {
  const r = cfgLib_().classifyOpenThreads(map, null, true);
  r.due.forEach(d => { try { autoSilence_(d.threadId, map[d.threadId], d); } catch (e) { /* next time */ } });
}
function dailyScanTrigger() {
  let scan = null;
  try { ensureConfig_({ refresh: true }); } catch (e) { /* the saved copy stays in use */ }
  try { scan = runDailyScan_('daily'); } catch (e) { /* try again tomorrow */ }
  try { if (scan) maybeSendReminder_(scan); } catch (e) { /* a reminder failure never breaks the daily check */ }
  try { campRefresh_(); } catch (e) { /* the saved totals stay */ }
  try { maybeSendCampaignMail_(); } catch (e) { /* a campaign email failure never breaks the daily check; tried again at the next check */ }
  try { flushOutbox({ maxMs: 60000 }); } catch (e) { /* events stay queued */ }
  try { purgeRejected_(); } catch (e) { /* next day */ }
  try { compactRegistry_(20000); } catch (e) { /* next day */ }
  try { evRun_(EV_RUN_MS); } catch (e) { /* the waiting list stays */ }
  try { refreshVersionNotices_(); } catch (e) { /* the home card asks itself */ }
}

// ---- weekly reminder email (decided 18 Nov 2026) ----
// ONE email to the member themself when the "Needs you" items (replies to rate, new conversations, follow-ups to send) have waited a week; at most one
// per week. Counts only: no subjects, no email text. UserProperties: `needsSince` (ISO, when the count last went from 0 to more than 0),
// `reminderSentAt` (ISO), `remindOff` (set = turned off in Settings). Runs only from the daily trigger.
const GMAIL_URL = 'https://mail.google.com/';
/**
 * Pure: is a reminder due? True when `count` > 0, `needsSinceIso` is at least a week old and `lastSentIso` is missing or at least a week
 * old. "A week" allows 2 hours of slack: the daily scan comes every 22-24 hours (`DAILY_SCAN_DUE_MS` on a 2-hour trigger), so a
 * strict 7 x 24 h would often slip the reminder to day 8.
 */
function reminderDue_(nowMs, needsSinceIso, lastSentIso, count) {
  const WEEK_MS = 7 * 86400000 - 2 * 3600000;
  if (!(count > 0) || !needsSinceIso) return false;
  const since = Date.parse(needsSinceIso);
  if (isNaN(since) || nowMs - since < WEEK_MS) return false;
  if (!lastSentIso) return true;
  const last = Date.parse(lastSentIso);
  return isNaN(last) || nowMs - last >= WEEK_MS;
}
/** Keeps `needsSince` in step with the "Needs you" count and sends the reminder when it is due. */
function maybeSendReminder_(scan) {
  if (UP.getProperty('remindOff')) return false;
  const replies = (scan.newReplies !== undefined ? scan.newReplies : scan.newMessages) || 0;
  const threads = scan.newThreads || 0;
  let follows = 0;
  try { follows = followNow_().length; } catch (e) { /* the other counts still go out */ }
  const count = replies + threads + follows;
  if (count <= 0) { UP.deleteProperty('needsSince'); return false; }
  const nowIso = new Date().toISOString();
  let since = UP.getProperty('needsSince');
  if (!since) { since = nowIso; UP.setProperty('needsSince', since); }
  if (!reminderDue_(Date.now(), since, UP.getProperty('reminderSentAt'), count)) return false;
  sendReminder_(replies, threads, follows);
  UP.setProperty('reminderSentAt', nowIso);
  return true;
}
/** Sends the reminder to the member's own address (draft + send: covered by gmail.compose, no gmail.send scope). */
function sendReminder_(replies, threads, follows) {
  const lines = [t('remind.intro'), ''];
  if (replies) lines.push('- ' + (replies === 1 ? t('remind.reply') : t('remind.replies', replies)));
  if (threads) lines.push('- ' + (threads === 1 ? t('remind.conv') : t('remind.convs', threads)));
  if (follows) lines.push('- ' + (follows === 1 ? t('remind.follow') : t('remind.follows', follows)));
  lines.push('', t('remind.open'), GMAIL_URL, '', t('remind.footer'));
  sendOwnMail_(t('remind.subject'), lines.join('\n'));
}
/** An email to the member's own address (draft + send: covered by gmail.compose, no gmail.send scope); right to left in Hebrew. */
function sendOwnMail_(subject, body) {
  const me = myEmail();
  if (!me) throw new Error('no email address');
  const opts = isRtl_() ? { htmlBody: rtlHtml_(body).replace(GMAIL_URL, '<a href="' + GMAIL_URL + '">' + GMAIL_URL + '</a>') } : {};
  GmailApp.createDraft(me, subject, body, opts).send();
}
/**
 * ONE time-based trigger per member (clicked in Gmail 23 Nov 2026): an add-on may hold only "one trigger of each type, per user, per
 * document" (Google's add-on trigger rules) and none more often than hourly; a second time-based trigger fails with "too many
 * time-based triggers". So `lightCheckTrigger` (every LIGHT_CHECK_HOURS) also runs the full daily scan when it is due. The 2-hour slots
 * start at each member's install time, which spreads the members' daily scans over the day (the gateway answers busy beyond about 30
 * parallel requests).
 */
function installScanTrigger() {
  removeScanTrigger();
  ScriptApp.newTrigger('lightCheckTrigger').timeBased().everyHours(SYNC_HOURS).create();
}
function removeScanTrigger() {   // dailyScanTrigger and flushOutboxTrigger: retired triggers of older versions, removed to free the slot
  ScriptApp.getProjectTriggers().filter(tr => ['dailyScanTrigger', 'lightCheckTrigger', 'flushOutboxTrigger'].includes(tr.getHandlerFunction()))
    .forEach(tr => ScriptApp.deleteTrigger(tr));
}

// ---- light check (decided 18 Nov 2026) ----
// Reply TIMES come from the messages' own dates, never from when a scan ran, so the cadence only decides how fresh the home card is.
// Silence uses a 14-day threshold (SILENCE_THRESHOLD_DAYS), so finding new conversations and recording silence once a day is enough (the full daily scan).
// What benefits from a shorter cadence is "a reply to rate", so a LIGHT check runs every LIGHT_CHECK_HOURS: one Gmail search for new
// messages in TRACKED threads, the inquiry states of the threads it touched, and the upload of waiting records. No coverage heartbeat,
// no new-conversation search (the daily scan keeps both). The home card never scans inline any more: a click must stay fast.
const LIGHT_CHECK_HOURS = 2;   // measured 18 Nov 2026 in the test account: about 1.5 s per run (16 tracked threads), so 2 hours, not 4
const DAILY_SCAN_DUE_MS = 22 * 3600 * 1000;   // the full scan comes every 22-24 hours
// The trigger runs every SYNC_HOURS (1 is Google's minimum for add-ons). Every run syncs with the server; Gmail is checked for new
// replies only every LIGHT_CHECK_HOURS, so the hourly runs in between add no Gmail reads (owner, 31 Dec 2026).
const SYNC_HOURS = 1;
const GMAIL_CHECK_DUE_MS = 90 * 60 * 1000;
/** The member's only trigger: the full daily scan when due, else the Gmail light check when due, else just the server sync. */
function lightCheckTrigger() {
  if (UP.getProperty('scanOff')) return syncRun_(false);
  const s = getScanState();
  if (!s || !s.at || !(Date.now() - Date.parse(s.at) < DAILY_SCAN_DUE_MS)) return dailyScanTrigger();
  if (Date.now() - Date.parse(lastCheckAt_(s)) >= GMAIL_CHECK_DUE_MS) {
    try { ensureConfig_({ refresh: true }); } catch (e) { /* the saved copy stays in use */ }
    try { lightCheck_(); } catch (e) { /* next run */ }
    return syncRun_(true, true);
  }
  return syncRun_(true);
}
/**
 * Everything a click must not wait for: group settings and campaigns (down), records and uploaded conversations (up), and the
 * version notice. `checks` = false (the member switched the daily check off): no campaign emails or totals.
 */
function syncRun_(checks, configDone) {
  try { maybeScan_(); } catch (e) { /* replaces an older 2-hour trigger without waiting for a home open */ }
  try { purgeUntracked_(); } catch (e) { /* next run */ }
  if (!configDone) { try { ensureConfig_({ refresh: true }); } catch (e) { /* the saved copy stays in use */ } }
  if (checks) {
    try { campRefresh_(); } catch (e) { /* the saved totals stay */ }
    try { maybeSendCampaignMail_(); } catch (e) { /* tried again at the next run */ }
  }
  try { flushOutbox({ maxMs: 30000 }); } catch (e) { /* events stay queued */ }
  try { purgeRejected_(); } catch (e) { /* next run */ }
  try { evRun_(EV_RUN_MS); } catch (e) { /* the waiting list stays; next run */ }   // the evidence upload's background pass
  try { refreshVersionNotices_(); } catch (e) { /* the home card asks itself */ }
}
/** Refreshes only "replies to rate" (and the touched threads' states) in scanState; keeps the daily scan's other counts. */
function lightCheck_() {
  const t0 = Date.now();
  try { purgeUntracked_(); } catch (e) { /* next check */ }
  const s = getScanState();
  if (!s) return null;                                  // no daily scan yet: the first full scan comes from the trigger or "Check now"
  const map = getThreadMap();
  const r = cfgLib_().newReplySummary(map, true);
  if (r.pending) saveScanIds_('pending', r.pending);
  s.newReplies = r.newReplies; s.newMessages = r.newMessages; s.lightAt = new Date().toISOString();
  UP.setProperty('scanState', JSON.stringify(s));
  if (r.threadIds.length) {
    const sub = {};
    r.threadIds.forEach(id => { if (map[id]) sub[id] = map[id]; });
    try { refreshInquiryStates_(sub, 8000, true); } catch (e) { /* the list refreshes on the next check */ }
  }
  UP.setProperty('lightMs', String(Date.now() - t0));
  return r;
}
/** When anything last checked Gmail (the daily scan or the light check), as an ISO string, or ''. */
function lastCheckAt_(s) {
  if (!s) return '';
  return [s.at, s.lightAt].filter(Boolean).sort().pop() || '';
}
/**
 * Home card: installs the trigger once, for every member (uploads need it also with the daily check off). It NEVER scans inline:
 * a stale check shows "last checked ..." on the home card, and "Check now" is in the footer. `syncTriggerSet` replaces
 * `checkTriggerSet`, so an older 2-hour trigger is reinstalled once as the hourly one.
 */
function maybeScan_() {
  if (!UP.getProperty('syncTriggerSet')) {
    try {
      installScanTrigger(); UP.setProperty('syncTriggerSet', new Date().toISOString());
      if (outboxCount() && !UP.getProperty('outboxSince')) UP.setProperty('outboxSince', String(Date.now()));
    } catch (e) { /* retried next open */ }
    return;
  }
  ensureTrigger_();
}
/** A record waiting for hours means the trigger is missing (no network here: only the trigger list is read). */
function ensureTrigger_() {
  const since = parseInt(UP.getProperty('outboxSince') || '0', 10);
  if (!since || Date.now() - since <= STUCK_OUTBOX_MS || !outboxCount()) return;
  try {
    if (!ScriptApp.getProjectTriggers().some(tr => tr.getHandlerFunction() === 'lightCheckTrigger')) installScanTrigger();
  } catch (e) { /* retried next open */ }
}
/** True when nothing has checked Gmail for a while (triggers off or failing): the home card says so. */
function checkIsStale_(s) {
  const last = lastCheckAt_(s);
  return !last || Date.now() - Date.parse(last) > SCAN_STALE_MS;
}

function onBackToHome() {
  clearSession();
  // popToRoot alone shows Gmail's cached copy of the home card (stale counts); rebuild it.
  return response_().setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage())).build();
}

/** Any handler error becomes a readable card instead of a blank "something went wrong". */
function buildErrorCard(err) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('err.title')));
  const section = CardService.newCardSection();
  section.addWidget(contentPara(esc(String((err && err.message) || err))));
  section.addWidget(button(t('btn.retry'), 'onRetryStep'));
  section.addWidget(button(t('btn.backHome'), 'onBackToHome'));
  builder.addSection(section);
  return builder.build();
}
function onRetryStep() { return updateTo(buildStepCard()); }

// ======================= REVIEW (redesign): new conversations -> replies -> anything due -> finished =======================
// After the first scan a member may have dozens of conversations: the triage card shows FIVE at a time, newest first, with a count
// ("1–5 of 23") and "Finish later" after every page (the rest stays under "Needs you", not declined).
const TRIAGE_MAX = 5;
// The count in the triage header covers only the last six months, so it is a goal a busy member can finish; older conversations come as
// one optional batch at the end ("sort them now, or leave them"). Leaving them declines nothing; they wait in "My inquiries".
const RECENT_DAYS = 183;
function recentCutoff_() { return new Date(Date.now() - RECENT_DAYS * 86400000).toISOString(); }
function candidatesIn_(scope, skipIds) {
  const cands = cfgLib_().searchAutoCandidates(Object.keys(getThreadMap()).concat(declinedIds_(), skipIds || []));
  const cut = recentCutoff_();
  return scope === 'older' ? cands.filter(c => c.date < cut) : scope === 'recent' ? cands.filter(c => c.date >= cut) : cands;
}
/** "Review N items": first the triage card for recent union conversations not tracked yet, then the walk-through of everything new. */
function onReview() {
  try {
    delBlob('triageAI');
    const all = candidatesIn_('all'), cut = recentCutoff_();
    saveScanIds_('cands', all.map(c => [c.threadId, c.date]));
    const recent = all.filter(c => c.date >= cut);
    if (recent.length) {
      putBlob('triage', { scope: 'recent', list: recent.slice(0, TRIAGE_MAX), total: recent.length, start: 1, newIds: [] });
      return pushTo(buildTriageCard());
    }
    if (!UP.getProperty('olderLeft')) {
      const older = candidatesIn_('older').length;
      if (older) { putBlob('triage', { scope: 'older', list: [], total: older, start: 1, newIds: [] }); return pushTo(buildOlderChoiceCard_(older)); }
    }
    return startReview_([], 0, true);
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** "My inquiries" → older conversations the member left for later. */
function onReviewOlder() {
  try {
    UP.deleteProperty('olderLeft');
    const older = candidatesIn_('older');
    if (!older.length) return note(t('triage.none'));
    putBlob('triage', { scope: 'older', list: older.slice(0, TRIAGE_MAX), total: older.length, start: 1, newIds: [] });
    return pushTo(buildTriageCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
function buildOlderChoiceCard_(n) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('triage.olderTitle')));
  builder.addSection(CardService.newCardSection().addWidget(para(t('triage.olderText', n))));
  footer_(builder, button(t('triage.olderSort'), 'onTriageOlder'), button(t('triage.olderLeave'), 'onTriageLeaveOlder'));
  return builder.build();
}
function onTriageOlder() {
  const tr = getBlob('triage', { newIds: [] });
  const older = candidatesIn_('older');
  putBlob('triage', { scope: 'older', list: older.slice(0, TRIAGE_MAX), total: older.length, start: 1, newIds: tr.newIds || [] });
  return updateTo(buildTriageCard());
}
function onTriageLeaveOlder() {
  const tr = getBlob('triage', { newIds: [] });
  UP.setProperty('olderLeft', new Date().toISOString());
  delBlob('triage');
  return startReview_(tr.newIds || [], (tr.newIds || []).length);
}
/** Starts the walk-through over threads with new messages (plus `newIds` just tracked). `push`: push the first card instead of replacing. */
function startReview_(newIds, added, push) {
  const map = getThreadMap();
  const ids = cfgLib_().findThreadsWithNewMessages(map);
  newIds.forEach(id => { if (ids.indexOf(id) === -1) ids.push(id); });
  const steps = ids.length ? cfgLib_().buildSteps(ids, map, true) : [];
  savePending_(steps);
  startSession(steps);
  UP.setProperty('sessStats', JSON.stringify({ rated: 0, added: added || 0, skipped: 0, auto: [] }));
  return push ? pushTo(buildStepCard()) : updateTo(buildStepCard());
}
/** The walk-through has just read every unlogged message, so what it asks about is what is waiting. */
function savePending_(steps) { saveScanIds_('pending', steps.filter(x => x.type === 'reply').map(x => [x.threadId, x.msgId])); }
function sessStats_() { try { return JSON.parse(UP.getProperty('sessStats') || 'null') || { rated: 0, added: 0, skipped: 0, auto: [] }; } catch (e) { return { rated: 0, added: 0, skipped: 0, auto: [] }; } }
function bumpStat_(field, value) {
  const s = sessStats_();
  if (field === 'auto') s.auto.push(value); else s[field] = (s[field] || 0) + 1;
  UP.setProperty('sessStats', JSON.stringify(s));
}

/** One card for every new union conversation: track it (switch) and under which topic. Switched-off ones are "not an inquiry". */
function buildTriageCard() {
  const tr = getBlob('triage', { list: [], total: 0, start: 1 });
  const builder = CardService.newCardBuilder();
  const end = tr.start + tr.list.length - 1;
  builder.setHeader(header(t(tr.scope === 'search' ? 'scan.resultsTitle' : 'triage.title'), ui(t(tr.scope === 'older' ? 'triage.subOlder' : tr.scope === 'search' ? 'triage.subSearch' : 'triage.subRecent', tr.start, end, tr.total))));
  if (!tr.list.length) {
    builder.addSection(CardService.newCardSection().addWidget(para(t('triage.none'))));
    return builder.build();
  }
  builder.addSection(CardService.newCardSection().addWidget(para('<i>' + t('triage.intro') + '</i>')));
  // Compact: ONE dropdown per conversation, all in one section. Its title is the conversation (plain text: subject · to · date); its options
  // are "Decide later" (default: the conversation stays for next time), the group's topics, and "Not an inquiry" (never offered again).
  // Each conversation leads with its SUBJECT in bold (the item), the topic dropdown below it (the answer). Under the subject: the first
  // words of the member's own message, past greetings (Gmail's subject + snippet pattern). Tapping the subject row opens the whole
  // conversation in Gmail in a new tab (an add-on cannot switch the Gmail view it sits in); the end icon says so.
  const ai = triageSuggestions_(tr.list.map(c => c.threadId));   // with a Gemini key: a topic and a one-line gist per conversation
  let snippets = {};
  const needSnip = tr.list.map(c => c.threadId).filter(id => !(ai[id] && ai[id].gist));
  if (needSnip.length) { try { snippets = cfgLib_().getSnippets(needSnip); } catch (e) { /* rows without snippets */ } }
  const me = myEmail();
  const topics = cfgLib_().getTopics();
  // Compact layout (chosen 18 Nov 2026 over one section per conversation with a "to · date" line): ONE section, per conversation a
  // two-line row (bold subject; "date · gist") and the dropdown, conversations split by a divider. Four fit on a screen instead of three.
  const s = CardService.newCardSection();
  tr.list.forEach((c, i) => {
    if (i) s.addWidget(CardService.newDivider());
    const sug = ai[c.threadId] || null;
    // Under the subject: the date, then Gemini's gist (marked ✦: written by the AI) or, without a key, the first full sentence.
    const gist = sug && sug.gist ? ui('✦ ') + userText(esc(sug.gist)) : snippets[c.threadId] ? userText(esc('“' + snippets[c.threadId] + '”')) : '';
    const d = row_({ text: '<b>' + userText(esc(c.subject || t('lbl.noSubject'))) + '</b>',
      bottom: ui(fmtDate(c.date)) + (gist ? ' · ' + gist : ''), endIcon: 'open_in_new' });
    d.setOpenLink(CardService.newOpenLink().setUrl(gmailThreadUrl_(me, c.threadId)));
    s.addWidget(d);
    // Gemini's topic comes PRE-SELECTED (the member confirms or changes it); the field's title says it is a suggestion.
    const pick = sug ? (sug.notInquiry ? TRIAGE_NO : sug.topic) : '';
    const dd = CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setFieldName('topic_' + c.threadId)
      .setTitle(ui(pick ? t('triage.topicSuggested') : t('topic.field')));
    dd.addItem(t('triage.decideLater'), '', !pick);
    topics.forEach(x => dd.addItem(x, x, x === pick));
    dd.addItem(t('triage.notInquiry'), TRIAGE_NO, pick === TRIAGE_NO);
    s.addWidget(dd);
  });
  builder.addSection(s);
  if (ai.__error) builder.addSection(CardService.newCardSection().addWidget(para('<i>' + t(ai.__error === 'daily' ? 'triage.aiDaily' : 'triage.aiFailed') + '</i>')));
  const more = tr.total > end;
  footer_(builder, button(more ? t('triage.saveNext') : t('triage.save'), 'onTriageSave'), button(t('triage.later'), 'onTriageLater'));
  return builder.build();
}
/** Saves the current page: switched-on conversations are tracked under their topic, switched-off ones are "not an inquiry". */
const TRIAGE_NO = '__not_an_inquiry__';
/**
 * Gemini's topic + gist for the conversations on the current triage page: one request per page, cached for the review ('triageAI'), so
 * re-showing a page (Back, an error note) never asks again. A failure is remembered once and the card works without suggestions.
 */
function triageSuggestions_(ids) {
  const key = myApiKey();
  if (!key) return {};
  const cache = getBlob('triageAI', {});
  const missing = ids.filter(id => !cache[id]);
  if (missing.length && !cache.__error) {
    const r = cfgLib_().suggestTriage(missing, cfgLib_().getTopics(), key);
    Object.keys(r.byId).forEach(id => { cache[id] = r.byId[id]; });
    if (r.error) cache.__error = r.error.daily ? 'daily' : 'failed';
    missing.forEach(id => { if (!cache[id] && !r.error) cache[id] = { topic: '', notInquiry: false, gist: '' }; });
    putBlob('triageAI', cache);
  }
  return cache;
}
function saveTriagePage_(e) {
  const tr = getBlob('triage', { list: [], newIds: [], later: [] });
  const on = [], off = [], later = [];
  tr.list.forEach(c => {
    const v = formValue(e, 'topic_' + c.threadId);
    if (v === TRIAGE_NO) off.push(c.threadId);
    else if (v) on.push({ id: c.threadId, topic: v });
    else later.push(c.threadId);                       // "Decide later": not tracked, not declined; offered again next time
  });
  // Search can offer a conversation the member stopped tracking: tracking it again needs its earlier entry (saved copy or the group log).
  // Check them all first, so an unreachable log changes nothing on this page.
  const untracked = untrackedIds_(), bases = {};
  for (const x of on) {
    if (untracked.indexOf(x.id) === -1) continue;
    bases[x.id] = retrackBase_(x.id);
    if (!bases[x.id]) return { error: t('untrack.offline') };
  }
  on.forEach(x => trackThread_(x.id, x.topic, null, bases[x.id]));
  if (off.length) addDeclined_(off);
  tr.newIds = (tr.newIds || []).concat(on.map(x => x.id));
  tr.later = (tr.later || []).concat(later);            // kept out of the next pages of THIS review only
  tr.start = (tr.start || 1) + tr.list.length;
  return { tr: tr };
}
/** "Save and next 5": the next page while conversations remain, then the ratings for everything just tracked. */
function onTriageSave(e) {
  try {
    const r = saveTriagePage_(e);
    if (r.error) return note(r.error);
    const tr = r.tr;
    if (tr.scope === 'search') {                                       // search results: the next page of the same results, if any
      const rest = tr.rest || [];
      if (rest.length) {
        tr.list = rest.slice(0, TRIAGE_MAX); tr.rest = rest.slice(TRIAGE_MAX);
        putBlob('triage', tr);
        return updateTo(buildTriageCard());
      }
      delBlob('triage');
      return startReview_(tr.newIds, tr.newIds.length);
    }
    const left = candidatesIn_(tr.scope || 'recent', tr.later);
    if (left.length) {
      tr.list = left.slice(0, TRIAGE_MAX);
      tr.total = tr.start - 1 + left.length;
      putBlob('triage', tr);
      return updateTo(buildTriageCard());
    }
    if (tr.scope !== 'older' && !UP.getProperty('olderLeft')) {          // recent ones done: offer the older ones as an optional batch
      const older = candidatesIn_('older').length;
      if (older) { putBlob('triage', { scope: 'older', list: [], total: older, start: 1, newIds: tr.newIds }); return updateTo(buildOlderChoiceCard_(older)); }
    }
    delBlob('triage');
    return startReview_(tr.newIds, tr.newIds.length);
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** "Finish later": saves this page and goes home; the rest stays under "Needs you" (not declined). */
function onTriageLater(e) {
  try {
    const r = saveTriagePage_(e);
    if (r.error) return note(r.error);
    delBlob('triage');
    if (r.tr.scope === 'search') return noteAndUpdate(t('saved'), onHomepage());   // search results: nothing to count for later
    const left = candidatesIn_(UP.getProperty('olderLeft') ? 'recent' : 'all').length;
    return response_().setNotification(CardService.newNotification().setText(ui(t('triage.laterDone', left))))
      .setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage())).build();
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** "Item 2 of 5": position among the steps that need the member (sent / status steps are handled silently). */
function stepPosition_(queue, index) {
  const asks = s => s.type === 'reply' || s.type === 'other' || s.type === 'topic';
  const total = queue.filter(asks).length;
  const pos = queue.slice(0, index).filter(asks).length + 1;
  return { pos: Math.min(pos, total), total: total };
}
function onSkipStep(e) {
  noteOpenMail_(e);
  const sess = loadSession();
  if (String(sess.index) !== e.parameters.si) return updateTo(buildStepCard());
  bumpStat_('skipped');
  setSessionIndex(sess.index + 1);
  return noteAndUpdate(t('step.skipped'), buildStepCard());
}
function onStopReview() {
  UP.deleteProperty('sessReturn'); UP.deleteProperty('sessStats');
  clearSession();
  return response_().setNotification(CardService.newNotification().setText(ui(t('step.stopped'))))
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage())).build();
}

/** The end of a review: what was done, what was recorded automatically (with "Resolved"), and the one-time profile question. */
function buildFinishedCard() {
  const f = getBlob('finData', { rated: 0, added: 0, skipped: 0, auto: [] });
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('fin.title')));
  const s1 = CardService.newCardSection();
  const parts = [];
  if (f.rated) parts.push(f.rated === 1 ? t('fin.ratedOne') : t('fin.rated', f.rated));
  if (f.added) parts.push(f.added === 1 ? t('fin.addedOne') : t('fin.added', f.added));
  if (!parts.length) parts.push(t('fin.nothing'));
  // One row per fact, each with its own check (was one joined line; panel reality check, 20 Nov 2026). Skips go under the last row.
  const skipped = f.skipped ? ui(f.skipped === 1 ? t('fin.skippedOne') : t('fin.skipped', f.skipped)) : '';
  parts.forEach((p, i) => s1.addWidget(row_({ icon: 'check_circle', text: ui(p), bottom: i === parts.length - 1 ? skipped : '' })));
  builder.addSection(s1);
  if (f.auto.length) {
    const s2 = CardService.newCardSection().setHeader(ui(t('fin.autoHeader')));
    f.auto.forEach(a => s2.addWidget(row_({
      icon: 'schedule', top: ui(t('fin.noReplyFor', daysWord(a.daysSince))), text: userText(esc(a.subject || t('lbl.noSubject'))),
      bottom: ui(t('fin.countedFrom', fmtDate(a.lastDate))), button: button(t('btn.resolved'), 'onResolveAuto', { threadId: a.threadId })
    })));
    s2.addWidget(para('<i>' + t('fin.autoHelp') + '</i>'));
    builder.addSection(s2);
  }
  if (!getProfile_() && !UP.getProperty('profileAsked')) {
    const s3 = CardService.newCardSection().setHeader(ui(t('fin.profileHeader')));
    s3.addWidget(para(t('fin.profileText')));
    s3.addWidget(buttonPair(button(t('btn.fillIn'), 'onProfileCard'), button(t('btn.noThanks'), 'onDismissProfileFin')));
    builder.addSection(s3);
  }
  const s4 = CardService.newCardSection();
  s4.addWidget(statusLine_());
  builder.addSection(s4);
  footer_(builder, button(t('btn.backHome'), 'onBackToHome'));
  return builder.build();
}
function onResolveAuto(e) {
  try {
    const id = e.parameters.threadId;
    const entry = getThreadMap()[id];
    if (entry && !entry.closed) {
      enqueueEvent(ReplyTrackingLib.buildResolvedEvent(id, myEmail(), entry));
      entry.closed = true;
      saveThread(id, entry);
    }
    const f = getBlob('finData', { auto: [] });
    f.auto = (f.auto || []).filter(a => a.threadId !== id);
    putBlob('finData', f);
    return noteAndUpdate(t('fin.markedResolved'), buildFinishedCard());
  } catch (err) { return note(String(err.message || err)); }
}
function onDismissProfileFin() { UP.setProperty('profileAsked', new Date().toISOString()); return noteAndUpdate(t('fin.profileLater'), buildFinishedCard()); }

// ======================= DISCOVERY =======================
function onScanAuto() {
  const candidates = cfgLib_().searchAutoCandidates(Object.keys(getThreadMap()));
  return pushTo(buildCandidatesCard(candidates, t('scan.foundTitle'), true));
}

function onScanManualPrompt() {
  const builder = CardService.newCardBuilder();
  const section = CardService.newCardSection();
  section.addWidget(CardService.newTextInput().setFieldName('query').setTitle(ui(t('scan.queryTitle'))).setHint(ui(t('scan.queryHint'))));
  builder.setHeader(header(t('home.manual')));
  builder.addSection(section);
  footer_(builder, button(t('btn.search'), 'onScanManualSearch'));
  return pushTo(builder.build());
}

/**
 * Search results go to the SAME triage card as the daily check (redesign, 18 Nov 2026): a topic per conversation, "Not an inquiry",
 * "Decide later", the subject opens the email. Nothing is pre-selected (manual results may include personal mail): the default is
 * "Decide later". Pages of TRIAGE_MAX; the rest of the results wait in `tr.rest`.
 */
function onScanManualSearch(e) {
  const query = formValue(e, 'query').trim();
  if (!query) return note(t('scan.typeQuery'));
  const cands = cfgLib_().searchManualCandidates(query, Object.keys(getThreadMap()));
  if (!cands.length) return note(t('scan.none'));
  delBlob('triageAI');
  putBlob('triage', { scope: 'search', list: cands.slice(0, TRIAGE_MAX), rest: cands.slice(TRIAGE_MAX), total: cands.length, start: 1, newIds: [] });
  return pushTo(buildTriageCard());
}

function buildCandidatesCard(candidates, title, preChecked) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(title));
  const section = CardService.newCardSection();
  if (!candidates.length) {
    section.addWidget(para(t('scan.none')));
    builder.addSection(section);
    return builder.build();
  }
  const selection = CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('picked');
  candidates.forEach(c => {
    // Selection items are PLAIN TEXT — no escaping.
    const label = userText(c.subject) + (c.recipients ? ' — ' + c.recipients : '') + ' (' + ui(fmtDate(c.date)) + ')';
    selection.addItem(label, c.threadId, preChecked);
  });
  section.addWidget(selection);
  if (aiWaitHint_()) section.addWidget(para(aiWaitHint_()));
  section.addWidget(button(t('btn.processSelected'), 'onProcessSelected'));
  builder.addSection(section);
  return builder.build();
}

function onProcessSelected(e) {
  const picked = formValues(e, 'picked');
  if (!picked.length) return note(t('scan.nothingSelected'));
  try {
    const steps = cfgLib_().buildSteps(picked, getThreadMap(), true);
    if (!steps.length) return note(t('scan.nothingToProcess'));
    startSession(steps);
    return pushTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

// ======================= QUEUE WALK-THROUGH =======================
function buildStepCard() {
  try { return buildStepCardInner(); } catch (err) { return buildErrorCard(err); }
}

/**
 * Auto-processes consecutive 'sent' steps (logged silently), then renders the first step that needs the user.
 * Each logged message ID is saved to the registry right after its POST succeeds, so a crash/retry can never double-log.
 */
function buildStepCardInner() {
  const { queue, index: startIndex } = loadSession();
  let index = startIndex;
  const map = getThreadMap();

  // Auto-processes 'sent' steps (logged silently) and skips 'status' steps for threads that are not due yet; stops at the first step that needs the member.
  let statusDetail = null;
  while (index < queue.length) {
    const step = queue[index];
    if (step.type === 'sent') {
      const entry = map[step.threadId];
      if (entry && !isLogged(entry, step.msgId)) {
        enqueueEvent(ReplyTrackingLib.buildSentEvent(step.msgId, myEmail(), entry, step.threadId)); // local queue: fast, no network
        markLogged(entry, step.msgId);
        delete entry.silentSince;                    // a new message ends a recorded silence; a later one gets its own row
        saveThread(step.threadId, entry);
      }
      index++;
      setSessionIndex(index);
      continue;
    }
    if (step.type === 'status') {                    // redesign: silence is recorded automatically, never asked
      const entry = map[step.threadId];
      try { const rec = autoSilence_(step.threadId, entry); if (rec) { const p = getBlob('autoNew', []); putBlob('autoNew', p.filter(x => x.threadId !== rec.threadId)); bumpStat_('auto', rec); } } catch (e) { /* next check */ }
      index++;
      setSessionIndex(index);
      continue;
    }
    break;
  }

  if (index >= queue.length) {
    const back = UP.getProperty('sessReturn');       // a single correction from the thread card returns there
    clearSession();
    if (back) {
      UP.deleteProperty('sessReturn');
      // A reply that arrived after the last refresh leaves this thread's cached state stale ("still waiting for the IMA"). Re-read only
      // THAT thread, and only if the cache has not seen the rated reply yet (usually it has: no Gmail read at all). A full review refreshes
      // its threads once, below, so it needs nothing per rating.
      try {
        const known = ((getBlob('inqState', null) || {}).states || {})[back], m = getThreadMap()[back];
        if (m && !(known && queue.every(x => x.threadId !== back || x.type !== 'reply' || x.msgId === known.lastUnionMsgId))) refreshInquiryStates_({ [back]: m }, 5000, true);
      } catch (e) { /* the next check refreshes it */ }
      const threadCard = buildThreadCard(back);
      _fromThread = true;
      return threadCard;
    }
    const st = sessStats_();
    st.auto = st.auto.concat(getBlob('autoNew', []).filter(a => !st.auto.some(x => x.threadId === a.threadId)));   // also what the daily check recorded
    delBlob('autoNew');
    putBlob('finData', st);
    UP.deleteProperty('sessStats');
    try {                                             // only the threads of this review can have changed: refresh those (fast), keep the rest
      const all = getThreadMap(), sub = {};
      queue.forEach(x => { if (all[x.threadId]) sub[x.threadId] = all[x.threadId]; });
      if (Object.keys(sub).length) refreshInquiryStates_(sub, 6000, true);
    } catch (e) { /* the list refreshes on the next check */ }
    return buildFinishedCard();
  }

  const step = queue[index];
  if (step.type === 'status') return buildStatusStepCard(step, index, statusDetail);
  if (step.type === 'topic') return buildTopicStepCard(step, index);
  if (step.type === 'other') return buildOtherStepCard(step, index);
  return buildReplyStepCard(step, index);
}

function buildTopicStepCard(step, si) {
  const info = cfgLib_().getThreadInfo(step.threadId);
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('topic.title'), info.subject));
  const section = CardService.newCardSection();
  if (info.recipients) section.addWidget(para(t('topic.recipients', esc(info.recipients))));
  section.addWidget(topicDropdown_());
  section.addWidget(button(t('btn.confirm'), 'onConfirmTopic', { threadId: step.threadId, si: String(si) }));
  builder.addSection(section);
  return builder.build();
}

/** Topics are the group's own list (Topics tab, usually Hebrew); only the field title and the placeholder are translated. */
function topicDropdown_(fieldName, current) {
  const dropdown = CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setFieldName(fieldName || 'topic').setTitle(ui(t('topic.field')));
  dropdown.addItem(t('topic.choose'), '', !current);
  cfgLib_().getTopics().forEach(x => dropdown.addItem(x, x, x === current));
  return dropdown;
}
function onConfirmTopic(e) {
  const p = e.parameters;
  const sess = loadSession();
  if (String(sess.index) !== p.si) return updateTo(buildStepCard()); // stale double-tap
  const topic = formValue(e, 'topic');
  if (!topic) return note(t('topic.pick'));
  try {
    if (!trackThread_(p.threadId, topic)) return note(t('untrack.offline'));   // an untracked conversation whose earlier entry cannot be fetched: nothing changed, the step stays
    bumpStat_('added');
    setSessionIndex(sess.index + 1);
    return updateTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

// AI suggestions: on the free tier REQUESTS are scarce (20 per day per model), so the first reply card asks for every pending reply of the
// session in one request; each reply is judged against its whole thread. Results are cached for the session ('judgments').
function judgmentOf_(msgId) { const b = getBlob('judgments', {}); return b[msgId] || null; }
function prefetchJudgments_(fromIndex) {
  const key = myApiKey();
  if (!key) return;
  const b = getBlob('judgments', {});
  if (b.__error) return;                                   // already failed this session: show the failure and the retry button, do not hammer the API on every card
  if (b.__started && Date.now() - b.__started > 40000) {   // an earlier attempt never came back (Gmail cuts a click after 30 s)
    b.__error = 'timeout';
    delete b.__started;
    putBlob('judgments', b);
    return;
  }
  const queue = loadSession().queue;
  const byThread = {};
  for (let i = fromIndex; i < queue.length; i++) {
    const st = queue[i];
    if (st.type === 'reply' && !b[st.msgId]) (byThread[st.threadId] = byThread[st.threadId] || []).push(st.msgId);
  }
  const reqs = Object.keys(byThread).map(t => ({ threadId: t, msgIds: byThread[t] }));
  if (!reqs.length) return;
  b.__started = Date.now();
  putBlob('judgments', b);                                 // written BEFORE the call: if the click is killed, the next card knows
  const r = ReplyTrackingLib.judgeReplies(reqs, key, cfgLib_().getRubric());
  delete b.__started;
  Object.keys(r.byMsgId).forEach(id => { b[id] = r.byMsgId[id]; });
  if (r.error) {
    const status = ReplyTrackingLib.getAiStatus();
    b.__error = r.error.daily ? 'daily_limit' : (status && status.code === 'busy') ? 'busy' : 'error';
    b.__errorMsg = String(r.error.message || '').replace(/\s+/g, ' ').slice(0, 160);
  }
  putBlob('judgments', b);
}
/** Shown before an action that may wait for Gemini (only when a key is set): a bold "setting" line with its meaning below. */
function aiWaitHint_() {
  return myApiKey() ? t('ai.waitHint') : '';
}
/** Why there is no AI suggestion, in plain words. */
function aiNote_() {
  const b = getBlob('judgments', {});
  switch (b.__error) {
    case 'daily_limit': return t('ai.failDaily');
    case 'busy': return t('ai.failBusy');
    case 'timeout': return t('ai.failTimeout');
    case 'error': return t('ai.failError', esc(b.__errorMsg || t('ai.unknownError')));
    default: return '<i>' + t('ai.noneForReply') + '</i>';
  }
}
/** Re-submits the AI request for the rest of this session (may take up to 30 seconds). */
function onRetryAi(e) {
  try {
    const b = getBlob('judgments', {});
    delete b.__error; delete b.__errorMsg; delete b.__started;
    putBlob('judgments', b);
    return updateTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/**
 * REPLY CARD (redesign). The reply first; the member's own inquiry folded under it; then the four ratings as ONE choice list: each row is
 * the click target (label + one-line definition), in a fixed order. Gemini's pick is marked in place and its reason sits under the reply;
 * it never reorders or decides. Skip and Stop at the bottom.
 */
function buildReplyStepCard(step, si) {
  const d = cfgLib_().getReplyDisplay(step.msgId);
  let ai = step.correction ? null : judgmentOf_(step.msgId);
  if (!ai && myApiKey() && !step.correction) { prefetchJudgments_(si); ai = judgmentOf_(step.msgId); }
  const j = { tag: ai ? ai.tag : null, rationale: ai ? ai.rationale : null };
  const sess = loadSession();
  const pos = stepPosition_(sess.queue, si);
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('reply.title'), ui((pos.total > 1 ? t('step.itemOf', pos.pos, pos.total) + ' · ' : '') + userText(d.subject || ''))));   // headers are plain text: no esc()
  const section = CardService.newCardSection();
  section.addWidget(row_({ icon: 'reply', top: userText(esc(d.fromName || d.from)) + ' · ' + ui(fmtDate(d.date)),
    text: ui(d.afterDays !== null && d.afterDays !== undefined ? t('reply.after', daysWord(d.afterDays)) : t('reply.reviewing')) }));
  section.addWidget(contentPara(nl2br(esc(d.messageText || t('lbl.noText')))));
  if (j.tag && j.rationale) section.addWidget(para('<i><b>' + t('reply.geminiSays') + '</b> ' + esc(j.rationale) + '</i>'));
  else if (!j.tag && myApiKey() && !step.correction) {
    section.addWidget(para(aiNote_()));
    const failed = getBlob('judgments', {}).__error;
    if (failed && failed !== 'daily_limit') section.addWidget(button(t('ai.retry'), 'onRetryAi'));
  }
  builder.addSection(section);
  if (d.inquiryText) {
    const ask = CardService.newCardSection().setHeader(ui(t('reply.yourInquiry', fmtDate(d.inquiryDate)))).setCollapsible(true).setNumUncollapsibleWidgets(0);
    ask.addWidget(contentPara(nl2br(esc(d.inquiryText))));
    builder.addSection(ask);
  }
  // Four ACTION rows (not radio buttons: a circle promises "select, then confirm", but one tap here saves and moves on). Each row has
  // its own icon, the definition under the label, and a forward arrow; the header says what a tap does.
  const TAG_ICONS = { helpful: 'thumb_up', unhelpful: 'contrast', 'non-answer': 'chat_bubble_outline', refusal: 'block' };
  // Correcting: the current rating is marked (a check, not clickable) and the header says a tap CHANGES it (and returns to the thread).
  const current = step.correction ? ((getThreadMap()[step.threadId] || {}).tags || {})[step.msgId] || null : null;
  const tags = CardService.newCardSection().setHeader(ui(t(step.correction ? 'reply.howHelpfulFix' : UP.getProperty('sessReturn') ? 'reply.howHelpfulOne' : 'reply.howHelpful')));   // one reply from the thread card: no "next item"
  ReplyTrackingLib.getAllowedTags().forEach(tag => {
    const isAi = tag === j.tag;
    if (tag === current) {
      tags.addWidget(row_({ icon: TAG_ICONS[tag] || 'label', endIcon: 'check', top: ui(t('reply.currentRating')),
        text: ui('<b>' + esc(tagLabel_(tag)) + '</b>'), bottom: ui(t('tagdef.' + tag)) }));
      return;
    }
    tags.addWidget(row_({
      icon: TAG_ICONS[tag] || 'label', endIcon: forwardIcon_(), top: isAi ? ui('✦ ' + t('reply.geminiPick')) : '',
      text: ui('<b>' + esc(tagLabel_(tag)) + '</b>'), bottom: ui(t('tagdef.' + tag)),
      fn: 'onTagReply', params: { threadId: step.threadId, msgId: step.msgId, si: String(si), llmTag: j.tag || '', llmRationale: j.rationale || '', finalTag: tag }
    }));
  });
  builder.addSection(tags);
  // The group's full rubric (the same text Gemini receives), folded away; its hash is stored with every tag.
  try {
    const rubric = cfgLib_().getRubric();
    if (rubric) {
      const rs = CardService.newCardSection().setHeader(ui(t('reply.rubricHeader'))).setCollapsible(true).setNumUncollapsibleWidgets(0);
      rs.addWidget(CardService.newTextParagraph().setText(isolate_(nl2br(esc(rubric)), '⁧')));   // the rubric is Hebrew: always right-to-left
      builder.addSection(rs);
    }
  } catch (err) { /* the tag buttons still work without it */ }
  if (!step.correction) {
    const end = CardService.newCardSection();
    end.addWidget(buttonPair(button(t('btn.skip'), 'onSkipStep', { si: String(si) }), button(t('btn.stop'), 'onStopReview')));
    builder.addSection(end);
  }
  return builder.build();
}
/** The member-facing name of a stored tag (stored values stay English: helpful | unhelpful | non-answer | refusal). */
function tagLabel_(tag) { return t('tag.' + tag); }

function onTagReply(e) {
  noteOpenMail_(e);
  const p = e.parameters;
  const sess = loadSession();
  if (String(sess.index) !== p.si) return updateTo(buildStepCard()); // stale double-tap: already handled
  try {
    const entry = getThreadMap()[p.threadId];
    if (!entry) return pushTo(buildErrorCard(new Error(t('err.notRegisteredLong'))));
    const step = sess.queue[sess.index] || {};
    if (step.correction && isLogged(entry, p.msgId)) {
      correctRating_(entry, p.threadId, p.msgId, p.finalTag);
      setSessionIndex(sess.index + 1);
      return noteAndUpdate(t('corr.saved', tagLabel_(p.finalTag)), buildStepCard());
    }
    if (!isLogged(entry, p.msgId)) {
      enqueueEvent(ReplyTrackingLib.buildReplyEvent(p.msgId, p.threadId, p.llmTag || null, p.llmRationale || null, p.finalTag, myEmail(), entry, cfgLib_().getRubric()));
      markLogged(entry, p.msgId);
      (entry.tags = entry.tags || {})[p.msgId] = p.finalTag;   // for the thread card and "Change"
      delete entry.silentSince;
      saveThread(p.threadId, entry);
      bumpStat_('rated');
    }
    setSessionIndex(sess.index + 1);
    return updateTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

/**
 * Rating corrections (decided 17 Nov 2026). Still waiting in the outbox -> the queued reply event is changed in place (the log never saw
 * the old value). Already uploaded -> a kind=correction row is queued. The check and the change happen under the same user lock that
 * flushOutbox holds, so an upload in progress can never send the old value and then delete the new one.
 */
function correctRating_(entry, threadId, msgId, newTag) {
  const key = outboxKey(myEmail() + '|reply:' + msgId);
  const lock = LockService.getUserLock();
  // An upload can hold the lock for longer than a click may wait. Then the queued row is left alone (it may be on its way) and a
  // correction row is queued: whether the old value reaches the log before or after it, the correction wins.
  const locked = lock.tryLock(5000);
  try {
    UP.refresh();   // a flush may have removed the key since this execution first read the properties
    const queued = locked && UP.getProperty(key);
    if (queued) {
      const ev = JSON.parse(queued);
      ev.finalTag = newTag;
      UP.setProperty(key, JSON.stringify(ev));
    } else {
      enqueueEvent(ReplyTrackingLib.buildCorrectionEvent(msgId, threadId, newTag, myEmail(), entry, cfgLib_().getRubric()));
    }
  } finally { if (locked) lock.releaseLock(); }
  (entry.tags = entry.tags || {})[msgId] = newTag;
  saveThread(threadId, entry);
}
/** "Change" on a rated reply in the thread card: the reply card again (no Gemini, no Skip), then back to the thread card. */
function onChangeRating(e) {
  noteOpenMail_(e);
  try {
    const p = e.parameters;
    startSession([{ type: 'reply', threadId: p.threadId, msgId: p.msgId, correction: true }]);
    UP.setProperty('sessReturn', p.threadId);
    return pushTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** "Rate the reply" for a reply that was never rated (from the thread card). */
function onRateOne(e) {
  noteOpenMail_(e);
  try {
    const p = e.parameters;
    const steps = cfgLib_().buildSteps([p.threadId], getThreadMap(), false).filter(s => s.type === 'reply' || s.type === 'other' || s.type === 'sent');
    startSession(steps);
    UP.setProperty('sessReturn', p.threadId);
    return pushTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

// ---- final decision for a thread that is already due (scan/check pulled in old threads: tag them right in the flow) ----
/** "<b>12 days</b> since your last message (3 Nov 2026)" */
function sinceText_(days, mine, dateIso, bold) {
  const d = bold ? '<b>' + daysWord(days) + '</b>' : daysWord(days);
  return t(mine ? 'silence.sinceMine' : 'silence.sinceTheirs', d, esc(fmtDate(dateIso)));
}
function buildStatusStepCard(step, si, d) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('status.title'), d.subject));
  const section = CardService.newCardSection();
  section.addWidget(para(esc(d.recipients) + ' — ' + esc(d.topic)));
  section.addWidget(para(sinceText_(d.daysSince, d.lastMessage.mine, d.lastDate, true) + ' ' + t('statushelp.' + d.kind)));
  if (d.lastMessage.text) {
    section.addWidget(para('<b>' + t(d.lastMessage.mine ? 'lbl.yourLast' : 'lbl.theirLast') + ':</b>'));
    section.addWidget(contentPara(nl2br(esc(d.lastMessage.text))));
  }
  const base = { threadId: step.threadId, si: String(si), kind: ReplyTrackingLib.silenceValueForKind(d.kind), lastDate: d.lastDate };
  section.addWidget(button(t('btn.logIgnored'), 'onStatusDecision', Object.assign({ action: 'ignored' }, base)));
  section.addWidget(button(t('btn.markResolved'), 'onStatusDecision', Object.assign({ action: 'resolved' }, base)));
  section.addWidget(button(t('btn.decideLater'), 'onStatusDecision', Object.assign({ action: 'later' }, base)));
  builder.addSection(section);
  return builder.build();
}
function onStatusDecision(e) {
  const p = e.parameters;
  const sess = loadSession();
  if (String(sess.index) !== p.si) return updateTo(buildStepCard()); // stale double-tap
  try {
    const entry = getThreadMap()[p.threadId];
    if (entry && p.action !== 'later') {
      if (p.action === 'ignored') enqueueEvent(ReplyTrackingLib.buildSilenceEvent(p.threadId, p.kind, myEmail(), entry, p.lastDate));
      else enqueueEvent(ReplyTrackingLib.buildResolvedEvent(p.threadId, myEmail(), entry));
      entry.closed = true;
      saveThread(p.threadId, entry);
    }
    setSessionIndex(sess.index + 1);
    return updateTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

// ---- messages from someone who is neither me nor the IMA (ima.org.il or a Targets address): a CC'd colleague, a forward, an unlisted address ----
function buildOtherStepCard(step, si) {
  // Same pattern as the reply card: item counter in the header, the message, then two rows that act on one tap, then Skip / Stop.
  const m = cfgLib_().getMessageSummary(step.msgId);
  const pos = stepPosition_(loadSession().queue, si);
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('other.title'), ui((pos.total > 1 ? t('step.itemOf', pos.pos, pos.total) + ' · ' : '') + userText(m.subject || ''))));
  const section = CardService.newCardSection();
  section.addWidget(row_({ icon: 'mail', top: userText(esc(m.fromName || m.from)) + ' · ' + ui(fmtDate(m.date)), text: ui(t('other.who')) }));
  section.addWidget(contentPara(nl2br(esc(m.text || t('lbl.noText')))));
  builder.addSection(section);
  const params = { threadId: step.threadId, msgId: step.msgId, si: String(si) };
  const ask = CardService.newCardSection().setHeader(ui(t('other.ask')));
  ask.addWidget(row_({ icon: 'reply', endIcon: forwardIcon_(), text: ui('<b>' + t('btn.otherYes') + '</b>'), bottom: ui(t('other.yesHint')), fn: 'onOtherAsReply', params: params }));
  ask.addWidget(row_({ icon: 'person_off', endIcon: forwardIcon_(), text: ui('<b>' + t('btn.otherNo') + '</b>'), bottom: ui(t('other.noHint')), fn: 'onIgnoreOther', params: params }));
  builder.addSection(ask);
  const end = CardService.newCardSection();
  end.addWidget(buttonPair(button(t('btn.skip'), 'onSkipStep', { si: String(si) }), button(t('btn.stop'), 'onStopReview')));
  builder.addSection(end);
  return builder.build();
}
function onOtherAsReply(e) {
  noteOpenMail_(e);
  const p = e.parameters;
  const sess = loadSession();
  if (String(sess.index) !== p.si) return updateTo(buildStepCard());
  sess.queue[sess.index].type = 'reply';
  putBlob('sessionQueue', sess.queue);
  return updateTo(buildStepCard());
}
function onIgnoreOther(e) {
  noteOpenMail_(e);
  const p = e.parameters;
  const sess = loadSession();
  if (String(sess.index) !== p.si) return updateTo(buildStepCard());
  const entry = getThreadMap()[p.threadId];
  if (entry) { markLogged(entry, p.msgId); saveThread(p.threadId, entry); }
  setSessionIndex(sess.index + 1);
  return updateTo(buildStepCard());
}

// ======================= LIVE "CHECK FOR REPLIES" =======================
function onCheckRepliesLive() {
  try {
    const map = getThreadMap();
    const ids = cfgLib_().findThreadsWithNewMessages(map);
    const steps = ids.length ? cfgLib_().buildSteps(ids, map, true) : [];
    savePending_(steps);
    if (!steps.length) return note(t('replies.none'));
    startSession(steps);
    return pushTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

// ======================= SILENCE CHECK + WAITING LIST =======================
// An open inquiry becomes "due" once its last message is SILENCE_THRESHOLD_DAYS old (14, set in the library). Due inquiries are sorted into
// three groups so the member sees what they are judging; everything younger goes to the waiting list with the days that are left.
const HE_MONTHS = ['בינו׳', 'בפבר׳', 'במרץ', 'באפר׳', 'במאי', 'ביוני', 'ביולי', 'באוג׳', 'בספט׳', 'באוק׳', 'בנוב׳', 'בדצמ׳'];
function fmtDate(iso) {
  try {
    const d = new Date(iso);
    if (isRtl_()) {
      const p = Utilities.formatDate(d, Session.getScriptTimeZone(), 'd|M|yyyy').split('|');
      return p[0] + ' ' + HE_MONTHS[parseInt(p[1], 10) - 1] + ' ' + p[2];
    }
    return Utilities.formatDate(d, Session.getScriptTimeZone(), 'd MMM yyyy');
  } catch (e) { return String(iso).slice(0, 10); }
}
function daysWord(n) { return t(n === 1 ? 'days.one' : 'days.many', n); }

function onCheckSilence() {
  try {
    const map = getThreadMap();
    const r = cfgLib_().classifyOpenThreads(map);
    const openCount = Object.keys(map).filter(id => !map[id].closed).length;
    // Observation marker: tells the analysis "as of now, all open inquiries were checked", so silence isn't mistaken for missing data.
    // It also carries the coverage numbers of the last scan (union threads found in the mailbox vs registered) when they are fresh.
    try {
      const s = getScanState();
      const fresh = s && Date.now() - Date.parse(s.at) < SCAN_STALE_MS;
      enqueueEvent(ReplyTrackingLib.buildCoverageHeartbeatEvent(myEmail(), fresh
        ? { open: openCount, unionThreadsFound: s.unionThreadsFound, registered: s.registered, capped: s.capped, source: 'silence' }
        : { open: openCount, source: 'silence' }));
    } catch (hbErr) { /* the check itself still works if the heartbeat can't be queued */ }
    putBlob('flagged', r.due);
    putBlob('waiting', r.waiting);
    if (!r.due.length && !r.waiting.length) return note(openCount ? t('silence.cantRead') : t('silence.noneOpen'));
    return pushTo(buildSilenceCard(r.due));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

const SILENCE_GROUPS = ['never_replied', 'no_response', 'abandoned'];   // titles and help texts: silencegroup.<kind>, silencehelp.<kind>

function buildSilenceCard(due) {
  due = due || getBlob('flagged', []);
  const waitingCount = getBlob('waiting', []).length;
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('silence.title'), t('silence.subtitle', daysWord(ReplyTrackingLib.getSilenceThresholdDays()))));

  SILENCE_GROUPS.forEach(kind => {
    const items = due.filter(f => f.kind === kind);
    if (!items.length) return;
    const batchable = items.filter(f => !f.needsReview).length;
    const section = CardService.newCardSection().setHeader(ui(t('silencegroup.' + kind) + ' (' + items.length + ')'));
    section.addWidget(para('<i>' + t('silencehelp.' + kind) + '</i>'));
    if (kind === 'never_replied' && batchable > 1) section.addWidget(button(t('btn.logAllIgnored', batchable), 'onLogAllNeverReplied'));
    items.forEach(f => {
      const mine = f.lastMessage ? f.lastMessage.mine : true;
      section.addWidget(CardService.newDecoratedText()
        .setTopLabel(userText(esc((f.subject ? f.subject + ' · ' : '') + f.recipients + ' — ' + f.topic)))
        .setText(ui(sinceText_(f.daysSince, mine, f.lastDate, false)))
        .setWrapText(true));
      if (kind !== 'never_replied' && f.lastMessage && f.lastMessage.text) {
        section.addWidget(para('<b>' + t(mine ? 'lbl.yourLast' : 'lbl.theirLast') + ', ' + esc(fmtDate(f.lastMessage.date)) + ':</b>'));
        section.addWidget(contentPara(nl2br(esc(f.lastMessage.text))));
      }
      if (f.needsReview) {
        section.addWidget(para('<i>' + t('silence.needsReview') + '</i>'));
        if (aiWaitHint_()) section.addWidget(para(aiWaitHint_()));
        section.addWidget(button(t('btn.reviewFirst'), 'onReviewThread', { threadId: f.threadId }));
      } else {
        const params = { threadId: f.threadId, kind: ReplyTrackingLib.silenceValueForKind(f.kind), lastDate: f.lastDate };
        section.addWidget(buttonPair(button(t('btn.logIgnored'), 'onLogSilence', params), button(t('btn.markResolved'), 'onMarkResolved', params)));
      }
    });
    builder.addSection(section);
  });

  const tail = CardService.newCardSection();
  if (!due.length) tail.addWidget(para(t('silence.nothingDue')));
  if (waitingCount) tail.addWidget(button(t('btn.notDueYet', waitingCount), 'onWaitingList'));
  builder.addSection(tail);
  return builder.build();
}

function onWaitingList() { return pushTo(buildWaitingCard(getBlob('waiting', []))); }

function buildWaitingCard(waiting) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('waiting.title'), t('waiting.subtitle')));
  const section = CardService.newCardSection();
  if (!waiting.length) section.addWidget(para(t('waiting.none')));
  waiting.slice(0, 60).forEach(w => {
    section.addWidget(CardService.newDecoratedText()
      .setTopLabel(ui(t('waiting.left', daysWord(w.daysLeft))))
      .setText(userText(esc(w.subject || t('lbl.noSubject'))))
      .setBottomLabel(userText(esc(w.recipients + ' — ' + w.topic)) + ' · ' + ui(t('waiting.lastMessage', esc(fmtDate(w.lastDate)))))
      .setWrapText(true));
  });
  if (waiting.length > 60) section.addWidget(para(t('waiting.more', waiting.length - 60)));
  builder.addSection(section);
  return builder.build();
}

function dropFlagged(threadId) {
  const left = getBlob('flagged', []).filter(f => f.threadId !== threadId);
  putBlob('flagged', left);
  return left;
}

/** One click for every "no reply at all" inquiry. Each still gets its own log event, with the date of ITS last message. */
function onLogAllNeverReplied() {
  try {
    const map = getThreadMap();
    const flagged = getBlob('flagged', []);
    let n = 0;
    flagged.filter(f => f.kind === 'never_replied' && !f.needsReview).forEach(f => {
      const entry = map[f.threadId];
      if (!entry || entry.closed) return;
      enqueueEvent(ReplyTrackingLib.buildSilenceEvent(f.threadId, 'no_response', myEmail(), entry, f.lastDate));
      entry.closed = true;
      saveThread(f.threadId, entry);
      n++;
    });
    const left = flagged.filter(f => !(f.kind === 'never_replied' && !f.needsReview));
    putBlob('flagged', left);
    return noteAndUpdate(t('silence.loggedN', n), buildSilenceCard(left));
  } catch (err) { return note(String(err.message || err)); }
}

/** Opens one flagged thread in the walk-through: classify its unreviewed replies first, then decide ignored / resolved. */
function onReviewThread(e) {
  try {
    const steps = cfgLib_().buildSteps([e.parameters.threadId], getThreadMap(), true);
    if (!steps.length) return note(t('silence.nothingToReview'));
    startSession(steps);
    return pushTo(buildStepCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

function onLogSilence(e) {
  const p = e.parameters;
  try {
    const entry = getThreadMap()[p.threadId];
    if (!entry) return note(t('err.notRegistered'));
    enqueueEvent(ReplyTrackingLib.buildSilenceEvent(p.threadId, p.kind, myEmail(), entry, p.lastDate));
    entry.closed = true;
    saveThread(p.threadId, entry);
    return updateTo(buildSilenceCard(dropFlagged(p.threadId)));
  } catch (err) { return note(String(err.message || err)); }
}

/** For inquiries that actually got answered (or no longer matter) — stops them being flagged without recording them as ignored. */
function onMarkResolved(e) {
  const p = e.parameters;
  try {
    const entry = getThreadMap()[p.threadId];
    if (!entry) return note(t('err.notRegistered'));
    enqueueEvent(ReplyTrackingLib.buildResolvedEvent(p.threadId, myEmail(), entry));
    entry.closed = true;
    saveThread(p.threadId, entry);
    return updateTo(buildSilenceCard(dropFlagged(p.threadId)));
  } catch (err) { return note(String(err.message || err)); }
}

// ======================= MY INQUIRIES + THREAD CARD (redesign) =======================
const INQ_ROWS = 30;
/** Every tracked inquiry, grouped by whose move it is. Reads the cached states (daily check / "Check now"); computes them if missing. */
function onInquiries() {
  try {
    if ((getBlob('inqState', null) || { needsFull: true }).needsFull) refreshInquiryStates_(null, 15000);
    return pushTo(buildInquiriesCard());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
function buildInquiriesCard() {
  const map = getThreadMap();
  const cache = getBlob('inqState', { states: {} });
  const st = cache.states || {};
  const scan = getScanState();
  const builder = CardService.newCardBuilder();
  const ids = Object.keys(map);
  builder.setHeader(header(t('inq.title'), ui(scan && scan.unionThreadsFound ? t('inq.sub', trackedCount_(scan), scan.unionThreadsFound) : t('inq.subN', ids.length))));
  addMenu_(builder);
  const you = [], ima = [], ignored = [], closed = [];
  ids.forEach(id => {
    const e = map[id], s = st[id];
    if (e.closed) { closed.push(id); return; }
    if (!s) { ima.push(id); return; }
    if (!s.lastMine && s.unionReplied) you.push(id); else if (folded_(e, s)) ignored.push(id); else ima.push(id);   // silent long enough: folded away, still open
  });
  const lastOf = id => (st[id] && st[id].last) || '';
  ima.sort((a, b) => (lastOf(a) < lastOf(b) ? -1 : 1));       // longest wait first
  ignored.sort((a, b) => (lastOf(a) < lastOf(b) ? 1 : -1));   // newest silence first
  you.sort((a, b) => (lastOf(a) < lastOf(b) ? 1 : -1));
  const subjectOf = id => userText(esc(map[id].subject || (st[id] && st[id].subject) || t('lbl.noSubject')));
  const topLine = id => userText(esc(map[id].topic || '')) + (map[id].recipients ? ' · ' + userText(esc(String(map[id].recipients).split(',')[0])) : '');
  const evDone = evDone_(), evWait = evQueued_().map(q => q.id), evOn = evOptedIn_();
  if (!ids.length) builder.addSection(CardService.newCardSection().addWidget(para(t('inq.none'))));
  // Each row: an icon for whose move it is, and a forward arrow (it opens the conversation's card). Panel reality check, 20 Nov 2026.
  // An uploaded / uploading conversation shows its evidence cloud in the arrow's place (owner, 23 Nov 2026: visual, not text).
  const fwd = forwardIcon_();
  const endOf = id => EV_ICONS[evState_(id, evDone, st, evWait, evOn)] || fwd;

  if (you.length) {
    const s = CardService.newCardSection().setHeader(ui(t('inq.waitingYou', you.length)));
    you.slice(0, INQ_ROWS).forEach(id => {
      const x = st[id], tag = x.lastUnionMsgId && map[id].tags ? map[id].tags[x.lastUnionMsgId] : null;
      // A reply logged before ratings were kept locally (older versions) is rated, just not known here: say when they replied.
      const logged = x.lastUnionMsgId && (map[id].done || []).indexOf(x.lastUnionMsgId) !== -1;
      const bottom = tag ? t('inq.ratedAs', tagLabel_(tag)) : logged ? t('inq.repliedOn', fmtDate(x.last)) : t('inq.notRatedYet', fmtDate(x.last));
      s.addWidget(row_({ icon: 'person', top: topLine(id), text: '<b>' + subjectOf(id) + '</b>', bottom: ui(bottom), fn: 'onThread', params: { threadId: id }, endIcon: endOf(id) }));
    });
    builder.addSection(s);
  }
  if (ima.length) {
    const s = CardService.newCardSection().setHeader(ui(t('inq.waitingIma', ima.length)));
    ima.slice(0, INQ_ROWS).forEach(id => {
      const x = st[id];
      const bottom = !x ? '' : t('inq.sentDays', fmtDate(x.last), daysWord(daysSince_(x.last)));
      s.addWidget(row_({ icon: 'schedule', top: topLine(id), text: subjectOf(id), bottom: ui(bottom), fn: 'onThread', params: { threadId: id }, endIcon: endOf(id) }));
    });
    builder.addSection(s);
  }
  if (ignored.length) {
    const s = CardService.newCardSection().setHeader(ui(t('inq.ignored', ignored.length))).setCollapsible(true).setNumUncollapsibleWidgets(0);
    s.addWidget(para('<i>' + t('inq.ignoredHint', IGNORED_FOLD_DAYS) + '</i>'));
    ignored.slice(0, INQ_ROWS).forEach(id => s.addWidget(row_({ icon: 'notifications_off', top: topLine(id), text: subjectOf(id), bottom: ui(t('inq.unanswered', daysWord(daysSince_(st[id].last)))), fn: 'onThread', params: { threadId: id }, endIcon: endOf(id) })));
    builder.addSection(s);
  }
  if (scan && (scan.newThreads || scan.olderThreads)) {
    const s = CardService.newCardSection().setHeader(ui(t('inq.notTracked', (scan.newThreads || 0) + (scan.olderThreads || 0))));
    if (scan.newThreads) s.addWidget(row_({ icon: 'move_to_inbox', text: ui(t('inq.needDecision', scan.newThreads)), bottom: ui(t('inq.foundDaily')), fn: 'onReview', endIcon: fwd }));
    if (scan.olderThreads) s.addWidget(row_({ icon: 'history', text: ui(t('inq.older', scan.olderThreads)), bottom: ui(t('inq.olderHint')), fn: 'onReviewOlder', endIcon: fwd }));
    builder.addSection(s);
  }
  if (closed.length) {
    const s = CardService.newCardSection().setHeader(ui(t('inq.closed', closed.length))).setCollapsible(true).setNumUncollapsibleWidgets(0);
    closed.slice(0, INQ_ROWS).forEach(id => s.addWidget(row_({ icon: 'check_circle', top: topLine(id), text: subjectOf(id), bottom: ui(t('inq.closedItem')), fn: 'onThread', params: { threadId: id }, endIcon: endOf(id) })));
    builder.addSection(s);
  }
  if (cache.at) builder.addSection(CardService.newCardSection().addWidget(para('<i>' + t('inq.stale', esc(whenText_(cache.at))) + '</i>')));
  footer_(builder, button(t('home.newInquiry'), 'onComposeNewStart'), button(t('inq.find'), 'onScanManualPrompt'));
  return builder.build();
}

/** One inquiry: what happened (timeline with ratings), how long it took, and the next step. Also the card beside an open tracked email. */
function onThread(e) { noteOpenMail_(e); try { UP.setProperty('thrFrom', e.parameters.from || 'inq'); return pushTo(buildThreadCard(e.parameters.threadId)); } catch (err) { return pushTo(buildErrorCard(err)); } }
function buildThreadCard(threadId) {
  const entry = hydrate_(threadId, getThreadMap()[threadId]);
  const tl = cfgLib_().getThreadTimeline(threadId);
  if (tl && entry) { try { noteThreadSeen_(threadId, tl, entry); } catch (e) { /* the card matters more */ } }
  const builder = CardService.newCardBuilder();
  if (!tl) { builder.setHeader(header(t('err.title'))); builder.addSection(CardService.newCardSection().addWidget(para(t('err.notRegistered')))); return builder.build(); }
  builder.setHeader(headerUser_(tl.subject || t('lbl.noSubject'), entry ? ui(t('thr.tracked', userText(entry.topic || ''))) : ''));
  if (entry) builder.addSection(CardService.newCardSection().addWidget(row_({
    icon: 'label', top: ui(t('topic.field')), text: userText(esc(entry.topic || '')), button: button(t('btn.change'), 'onChangeTopic', { threadId: threadId })
  })));
  const s = CardService.newCardSection().setHeader(ui(t('thr.timeline')));
  let firstSent = true, lastReplyUnrated = null;
  tl.items.forEach(it => {
    const when = ui(fmtDate(it.date));
    if (it.kind === 'sent') {
      s.addWidget(row_({ icon: 'send', top: when + ' · ' + ui(t('thr.you')), text: ui(firstSent ? t('thr.sent') : t('thr.followup')), bottom: it.to ? ui(t('thr.toWhom', userText(esc(it.to)))) : '' }));
      firstSent = false;
    } else if (it.kind === 'reply') {
      const tag = entry && entry.tags ? entry.tags[it.msgId] : null;
      const logged = entry && ((entry.done || []).indexOf(it.msgId) !== -1 || (!!entry.lastReported && it.date <= entry.lastReported));
      s.addWidget(row_({
        icon: 'reply', top: when + ' · ' + userText(esc(it.fromName)) + (it.afterDays !== undefined ? ' · ' + ui(t('thr.after', daysWord(it.afterDays))) : ''),
        text: ui(tag ? t('thr.rated', '<b>' + esc(tagLabel_(tag)) + '</b>') : logged ? t('thr.ratedEarlier') : t('thr.notRated')),
        button: tag && logged ? button(t('btn.change'), 'onChangeRating', { threadId: threadId, msgId: it.msgId }) : null
      }));
      if (!logged) lastReplyUnrated = it.msgId;
    } else {
      s.addWidget(row_({ icon: 'mail', top: when + ' · ' + userText(esc(it.fromName)), text: ui(t('thr.otherMsg')) }));
    }
  });
  const last = tl.items[tl.items.length - 1];
  if (last) s.addWidget(row_({ icon: 'schedule', top: ui(t('thr.today')), text: ui(last.kind === 'sent' ? t('thr.sinceYours', daysWord(daysSince_(last.date))) : t('thr.sinceTheirs', daysWord(daysSince_(last.date)))) }));
  builder.addSection(s);

  const next = CardService.newCardSection().setHeader(ui(t('thr.next')));
  if (!entry) next.addWidget(para(t('err.notRegistered')));
  else if (entry.closed) next.addWidget(para('<i>' + t('thr.closedNote') + '</i>'));
  else if (lastReplyUnrated) next.addWidget(buttonPair(filledButton_(t('thr.rateNow'), 'onRateOne', { threadId: threadId }), button(t('btn.markResolved'), 'onResolveThread', { threadId: threadId })));
  else next.addWidget(buttonPair(filledButton_(t('thr.followUp'), 'onFollowupFor', { threadId: threadId }), button(t('btn.markResolved'), 'onResolveThread', { threadId: threadId })));
  builder.addSection(next);
  if (entry && (evOptedIn_() || evDone_()[threadId])) builder.addSection(evidenceThreadSection_(threadId));   // uploaded stays visible after opting out

  const det = CardService.newCardSection().setHeader(ui(t('thr.details'))).setCollapsible(true).setNumUncollapsibleWidgets(0);
  if (entry) det.addWidget(para(t('thr.detailsText', esc(entry.topic || ''), esc(entry.recipients || ''))));
  // No "Open in Gmail" for the conversation already open beside the panel: Gmail would only open a second copy in a new tab.
  const openGmail = openThreadId_() === threadId ? null
    : CardService.newTextButton().setText(ui(t('thr.openGmail'))).setOpenLink(CardService.newOpenLink().setUrl(gmailThreadUrl_(myEmail(), threadId)));
  // "Stop tracking" lives here, folded and outlined like "Open in Gmail": never on the home card, never under "Next step" (owner, 10 Dec 2026)
  const untrack = entry ? button(t('thr.untrack'), 'onUntrackAsk', { threadId: threadId }) : null;
  if (openGmail && untrack) det.addWidget(buttonPair(openGmail, untrack));
  else if (openGmail || untrack) det.addWidget(openGmail || untrack);
  if (entry || openGmail) builder.addSection(det);   // CardService rejects an empty section
  return builder.build();
}
// ---- change a conversation's topic ----
function onChangeTopic(e) {
  try {
    const id = e.parameters.threadId, entry = getThreadMap()[id];
    if (!entry) return note(t('err.notRegistered'));
    const builder = CardService.newCardBuilder();
    builder.setHeader(header(t('chtopic.title'), userText(entry.subject || t('lbl.noSubject'))));
    const known = cfgLib_().getTopics().indexOf(entry.topic) !== -1;   // a retired topic: nothing pre-selected
    builder.addSection(CardService.newCardSection().addWidget(topicDropdown_('topic', known ? entry.topic : null)).addWidget(para('<i>' + t('chtopic.note') + '</i>')));
    footer_(builder, button(t('chtopic.save'), 'onChangeTopicSave', { threadId: id }), button(t('chtopic.back'), 'onBackToDraft'));   // onBackToDraft = popCard
    return pushTo(builder.build());
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
function onChangeTopicSave(e) {
  noteOpenMail_(e);
  try {
    const id = e.parameters.threadId, entry = getThreadMap()[id];
    if (!entry) return note(t('err.notRegistered'));
    const topic = formValue(e, 'topic');
    if (!topic) return note(t('topic.pick'));
    if (topic === entry.topic) return note(t('chtopic.same'));
    enqueueEvent(ReplyTrackingLib.buildTopicEvent(id, myEmail(), topic, entry.topic));   // may throw (outbox full): nothing has been changed yet
    setTopic_(id, entry, topic);
    _fromThread = true;
    return noteAndUpdate(t('chtopic.done'), buildThreadCard(id));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** The registry entry and the cached state of the conversation take the topic. */
function setTopic_(id, entry, topic) {
  entry.topic = topic;
  saveThread(id, entry);
  const cache = getBlob('inqState', null);
  if (cache && cache.states && cache.states[id]) { cache.states[id].topic = topic; putBlob('inqState', cache); }
}
/** The log refused a topic change: back to the topic it named as replaced, unless the member has changed it again since. */
function topicRefused_(ev) {
  try {
    const entry = getThreadMap()[ev.threadId];
    if (entry && entry.topic === ev.topic && ev.value) setTopic_(ev.threadId, entry, ev.value);
  } catch (err) { /* the refused record is still shown in the upload status */ }
}
/** "Stop tracking": the confirmation card (nothing is changed until the member confirms). */
function onUntrackAsk(e) {
  try {
    const id = e.parameters.threadId;
    if (!getThreadMap()[id]) return note(t('err.notRegistered'));
    return pushTo(buildUntrackCard_(id));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
function buildUntrackCard_(threadId) {
  const entry = getThreadMap()[threadId] || {};
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('untrack.title'), userText(entry.subject || t('lbl.noSubject'))));
  builder.addSection(CardService.newCardSection().addWidget(para(t('untrack.body'))));
  footer_(builder, button(t('untrack.yes'), 'onUntrackConfirm', { threadId: threadId }), button(t('untrack.back'), 'onBackToDraft'));   // onBackToDraft = popCard
  return builder.build();
}
/** Removes `id` from the cached lists and the review in progress; every list that holds a step or a state of the conversation. */
function untrackCleanup_(id) {
  const states = getBlob('inqState', null);
  if (states && states.states && states.states[id]) { delete states.states[id]; putBlob('inqState', states); }
  ['flagged', 'waiting', 'autoNew'].forEach(name => {
    const list = getBlob(name, null);
    if (list && list.some(x => x.threadId === id)) putBlob(name, list.filter(x => x.threadId !== id));
  });
  const fin = getBlob('finData', null);
  if (fin && (fin.auto || []).some(x => x.threadId === id)) { fin.auto = fin.auto.filter(x => x.threadId !== id); putBlob('finData', fin); }
  const tr = getBlob('triage', null);
  if (tr) {
    const inList = x => x.threadId === id;
    if ((tr.list || []).some(inList) || (tr.rest || []).some(inList) || (tr.newIds || []).indexOf(id) !== -1 || (tr.later || []).indexOf(id) !== -1) {
      tr.list = (tr.list || []).filter(x => !inList(x));
      if (tr.rest) tr.rest = tr.rest.filter(x => !inList(x));
      tr.newIds = (tr.newIds || []).filter(x => x !== id);
      tr.later = (tr.later || []).filter(x => x !== id);
      putBlob('triage', tr);
    }
  }
  const ai = getBlob('triageAI', null);
  if (ai && ai[id]) { delete ai[id]; putBlob('triageAI', ai); }
  const drafts = getBlob('pendDrafts', null);
  if (drafts && drafts.some(x => x.threadId === id)) putBlob('pendDrafts', drafts.filter(x => x.threadId !== id));
  // The review in progress: drop this conversation's steps; the position moves back by the dropped steps that came before it.
  const sess = loadSession();
  if (sess.queue.some(s => s.threadId === id)) {
    const before = sess.queue.slice(0, sess.index).filter(s => s.threadId === id).length;
    putBlob('sessionQueue', sess.queue.filter(s => s.threadId !== id));
    setSessionIndex(Math.max(0, sess.index - before));
  }
  if (UP.getProperty('sessReturn') === id) UP.deleteProperty('sessReturn');
}
/**
 * Confirmed. NO user lock (flushOutbox holds it for 20-60 s, and this never replaces an `o_` event). In this order, so that a failure leaves the
 * conversation as it was: 1 still tracked? 2 queue the marker (outbox full: error, nothing changed) 3 save a copy 4 untrackedIds + declined
 * 5 delete the registry and evidence entries (NOT `evDone`: the uploaded files stay, and a re-track must not upload everything again) 6 clean
 * the lists 7 campaign state 8 home.
 */
function onUntrackConfirm(e) {
  try {
    const id = e.parameters.threadId;
    UP.refresh();
    const raw = UP.getProperty('t_' + id);
    if (raw === null) return onBackToHomeAfter_(null);   // already stopped (a double tap): just go home
    const entry = JSON.parse(raw);
    try { enqueueEvent(ReplyTrackingLib.buildUntrackEvent(id, myEmail(), 'untracked')); }
    catch (err) { return note(String((err && err.message) || err)); }
    const copies = untrackedCopies_();
    delete copies[id];                                                      // re-inserted last, so the oldest is the one dropped
    copies[id] = Object.assign({}, entry, { pendingMarker: true });
    Object.keys(copies).slice(0, Math.max(0, Object.keys(copies).length - UNTRACKED_COPIES_MAX)).forEach(k => { delete copies[k]; });
    putBlob('untracked', copies);
    addUntrackedId_(id);
    addDeclined_([id]);
    UP.deleteProperty('t_' + id);
    UP.deleteProperty('ev_' + id);
    const sc = getScanState();
    if (sc && sc.missing && sc.registered > 0 && sc.missing.indexOf(id) === -1) { sc.registered--; sc.missing.push(id); UP.setProperty('scanState', JSON.stringify(sc)); }
    untrackCleanup_(id);
    const c = entry.campaignId ? campMap_() : null;
    if (c && c[entry.campaignId] && (!c[entry.campaignId].threadId || c[entry.campaignId].threadId === id)) {   // the campaign counts as not sent again; the `join` row stays
      delete c[entry.campaignId].sentAt; delete c[entry.campaignId].threadId;
      putBlob('camp', c);
    }
    return onBackToHomeAfter_(t('untrack.done'));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** popToRoot and a rebuilt home card (popToRoot alone shows Gmail's cached copy), with a notification when `text` is given. */
function onBackToHomeAfter_(text) {
  const b = response_().setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage()));
  if (text) b.setNotification(CardService.newNotification().setText(ui(text)));
  return b.build();
}
function onResolveThread(e) {
  noteOpenMail_(e);
  try {
    const id = e.parameters.threadId;
    const entry = getThreadMap()[id];
    if (entry && !entry.closed) {
      enqueueEvent(ReplyTrackingLib.buildResolvedEvent(id, myEmail(), entry));
      entry.closed = true;
      saveThread(id, entry);
    }
    _fromThread = true;
    return noteAndUpdate(t('fin.markedResolved'), buildThreadCard(id));
  } catch (err) { return note(String(err.message || err)); }
}
/** "Send a follow-up" from the thread card: the follow-up draft for this inquiry directly (no picker). */
function onFollowupFor(e) {
  const threadId = e.parameters.threadId;
  const entry = getThreadMap()[threadId];
  if (!entry) return note(t('compose.pickInquiry'));
  const session = { mode: 'followup', threadId, recipients: entry.recipients, ownStyle: !!myApiKey() && styleOn_() };
  saveComposeSession(session);
  const d = styleDraft_(session, followupDraft_(entry, threadId));
  setOffered_(session, d);
  return pushTo(buildDraftCard(d.subject, d.body, d.note));
}
/** The follow-up text for a conversation, the same from every entry point: a campaign conversation gets the campaign's own follow-up text
 *  when it has one, everything else (and a campaign without one) the group's follow-up template. */
function followupDraft_(entry, threadId) {
  const camp = entry.campaignId ? campaignById_(entry.campaignId) : null;
  if (camp) {
    const emails = ReplyTrackingLib.parseEmails(entry.recipients);
    const targets = cfgLib_().getTargets().filter(x => emails.indexOf(String(x.email).toLowerCase()) !== -1);
    const base = targets.length ? cfgLib_().campaignDraft(camp.id, targets, mySenderName(), 'followup') : null;
    if (base) return base;
  }
  return cfgLib_().getTemplateDraft({ mode: 'followup', recipients: entry.recipients, threadId: threadId }, mySenderName());
}

// ======================= CAMPAIGNS (docs/features/CAMPAIGNS.md) =======================
// The group serves coordinated inquiries in its settings (tabs Campaigns / CampaignMessages, in the saved `cfg` copy). The home card reads
// that COPY only; stats come from the background checks (campRefresh_). Member state: blob `camp` = { <id>: { joinedAt, declined?, threadId?,
// sentAt?, nudged? } } (WP5 adds nudges), blob `campStats` = { stats, at }. "Not for me" is local only and is never logged; a join is.
/** The campaigns in the saved settings copy (all served ones), without any network call. */
function campaignsSaved_() {
  const cfg = getBlob('cfg', null);
  if (!cfg || !cfg.tabs || !cfg.tabs.Campaigns) return [];
  ReplyTrackingLib.useConfig(cfg);
  return ReplyTrackingLib.getCampaigns();
}
function campIsActive_(c, nowMs) {
  const a = Date.parse(c.starts_at), b = Date.parse(c.ends_at);
  return c.status === 'active' && !(a > nowMs) && !(b <= nowMs);
}
function campaignsActive_() { const now = Date.now(); return campaignsSaved_().filter(c => campIsActive_(c, now)); }
/** One campaign by id (any served status), through the settings loaded for this click; null when unknown or empty id. */
function campaignById_(id) { return id ? (cfgLib_().getCampaigns().filter(c => c.id === id)[0] || null) : null; }
function campMap_() { return getBlob('camp', {}); }
/** new | joined | sent | declined, from the member's own entry for a campaign. */
function campState_(entry) { return !entry ? 'new' : entry.declined ? 'declined' : entry.sentAt ? 'sent' : 'joined'; }
/** The message audiences this member belongs to (section 6): joined = joined and not declined; joined_not_sent; sent = sentAt set. */
function campAudiences_(entry) {
  const s = campState_(entry);
  return s === 'joined' ? ['joined', 'joined_not_sent'] : s === 'sent' ? ['joined', 'sent'] : [];
}
/** Home rows: the active campaigns that are not declined, each with its state and, once sent, the group's answered count (null = hidden or unknown). */
function campRows_(campaigns, map, stats) {
  return campaigns.map(c => ({ c: c, state: campState_(map[c.id]) }))
    .filter(r => r.state !== 'declined')
    .map(r => Object.assign(r, { answered: r.state === 'sent' && stats && stats[r.c.id] && !stats[r.c.id].hidden && stats[r.c.id].answered != null ? stats[r.c.id].answered : null }));
}
function campaignsSection_() {
  const rows = campRows_(campaignsActive_(), campMap_(), (getBlob('campStats', null) || {}).stats);
  if (!rows.length) return null;
  const section = CardService.newCardSection().setHeader(ui(t('camp.header')));
  const fwd = forwardIcon_();
  rows.forEach(r => section.addWidget(row_({
    icon: 'campaign', text: userText('<b>' + esc(r.c.title) + '</b>'),
    bottom: ui(r.state === 'new' ? t('camp.join') : r.state === 'joined' ? t('camp.write') : r.answered !== null ? t('camp.sentRow', r.answered) : t('camp.sentRowHidden')),
    fn: r.state === 'joined' ? 'onCampaignWrite' : 'onCampaign', params: { id: r.c.id }, endIcon: fwd
  })));
  return section;
}
function dayText_(iso) { return Date.parse(iso) ? Utilities.formatDate(new Date(iso), Session.getScriptTimeZone(), 'd.M.yyyy') : ''; }
function buildCampaignCard_(c) {
  const entry = campMap_()[c.id], state = campState_(entry);
  const st = ((getBlob('campStats', null) || {}).stats || {})[c.id];
  const builder = CardService.newCardBuilder();
  builder.setHeader(headerUser_(c.title));
  const section = CardService.newCardSection();
  if (c.summary) section.addWidget(contentPara(nl2br(esc(c.summary))));
  section.addWidget(row_({ icon: 'event', text: ui(t('camp.dates', dayText_(c.starts_at), dayText_(c.ends_at))) }));
  if (st) section.addWidget(row_({ icon: 'groups', text: ui(st.hidden ? t('camp.statsHidden') : t('camp.stats', st.joined, st.sent, st.answered)) }));
  builder.addSection(section);
  if (state === 'new') footer_(builder, button(t('camp.joinWrite'), 'onCampaignJoin', { id: c.id }), button(t('camp.notForMe'), 'onCampaignDecline', { id: c.id }));
  else if (state === 'joined') footer_(builder, button(t('camp.write'), 'onCampaignWrite', { id: c.id }));
  return builder.build();
}
function onCampaign(e) {
  const c = campaignById_(e.parameters.id);
  return c ? pushTo(buildCampaignCard_(c)) : note(t('camp.gone'));
}
/** The new-inquiry card filled with the campaign's recipients and topic (its text is made when the member presses Next). */
function campaignInquiryCard_(c) {
  return buildNewInquiryCard_({ campaignId: c.id, targets: c.targets, topic: c.topic, ownStyle: !!myApiKey() && styleOn_() });
}
function onCampaignJoin(e) {
  const c = campaignById_(e.parameters.id);
  if (!c || c.status !== 'active') return note(t('camp.gone'));
  const map = campMap_();
  if (!map[c.id]) {
    try { enqueueEvent(ReplyTrackingLib.buildJoinEvent(myEmail(), c.id)); } catch (err) { return note(String(err.message || err)); }
    map[c.id] = { joinedAt: new Date().toISOString() };
    putBlob('camp', map);
  }
  return response_()
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage()).pushCard(campaignInquiryCard_(c))).build();
}
function onCampaignWrite(e) {
  const c = campaignById_(e.parameters.id);
  return c ? pushTo(campaignInquiryCard_(c)) : note(t('camp.gone'));
}
function onCampaignDecline(e) {
  const map = campMap_();
  if (!map[e.parameters.id]) { map[e.parameters.id] = { declined: true, at: new Date().toISOString() }; putBlob('camp', map); }
  return response_().setNotification(CardService.newNotification().setText(ui(t('camp.declined'))))
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage())).build();
}
/** The member's first sent message of a campaign: remembers it so the home row says "sent". */
function campMarkSent_(campaignId, threadId) {
  const map = campMap_();
  const en = map[campaignId] || (map[campaignId] = { joinedAt: new Date().toISOString() });
  if (en.sentAt) return;
  en.sentAt = new Date().toISOString(); en.threadId = threadId;
  putBlob('camp', map);
}
/** Background checks only: refreshes the group totals and forgets state of campaigns no longer served (after 45 days, in case a copy is stale). */
function campRefresh_() {
  const all = campaignsSaved_();
  const map = campMap_(), ids = all.map(c => c.id);
  let changed = false;
  Object.keys(map).forEach(id => {
    const at = Date.parse(map[id].sentAt || map[id].joinedAt || map[id].at);
    if (ids.indexOf(id) === -1 && (!at || Date.now() - at > 45 * 86400000)) { delete map[id]; changed = true; }
  });
  if (changed) putBlob('camp', map);
  // Also after a campaign ends while one of its messages still waits for this member: the final message (send_at = ends_at) is filled
  // from these totals, so they must be fresh at the check that delivers it.
  const waiting = () => {
    const msgs = ReplyTrackingLib.getCampaignMessages(), nowMs = Date.now();
    return campMessagesDue_(msgs, map, getBlob('campMsgSeen', []), nowMs).length || campMessagesDue_(msgs, map, getBlob('campMsgShown', []), nowMs).length;
  };
  if (!campaignsActive_().length && !waiting()) return false;
  const r = ReplyTrackingLib.postCampaignStats(identityToken(), CODE_VERSION);
  if (r && r.ok && r.stats) { putBlob('campStats', { stats: r.stats, at: r.at || new Date().toISOString() }); return true; }
  return false;
}
// ---- WP5: nudges, group messages, follow-up row (sections 2 and 6 of the spec) ----
// Emails go to the member themself from the background checks (maybeSendCampaignMail_, called by lightCheckTrigger and dailyScanTrigger:
// no trigger of its own), at most ONE campaign email per CAMP_MAIL_GAP_MS (`campMailAt`). Delivered messages: `campMsgSeen` (emailed, or
// passed over while emails are off) and `campMsgShown` (shown on home once); both capped at CAMP_SEEN_MAX.
const CAMP_MAIL_GAP_MS = 20 * 3600000;   // the daily check comes every 22-24 h, so "one a day" is a 20-hour gap
const CAMP_ENDING_DAYS = 2;
const CAMP_SEEN_MAX = 200;
/** Pure. 'ending' | 'after' | null: which nudge a joined, not-yet-sent member is due for in this campaign (each once per campaign). */
function campNudgeDue_(entry, c, nowMs) {
  if (campState_(entry) !== 'joined' || !campIsActive_(c, nowMs)) return null;
  const n = entry.nudged || {}, joined = Date.parse(entry.joinedAt), end = Date.parse(c.ends_at);
  if (!n.ending && joined && nowMs - joined >= 86400000 && end - nowMs <= CAMP_ENDING_DAYS * 86400000) return 'ending';   // not on the day of joining
  if (!n.after && joined && nowMs - joined >= (Number(c.nudge_after_days) || 3) * 86400000) return 'after';
  return null;
}
/** Pure. Served messages due for this member: sent, not in `done`, for an audience the member is in (campAudiences_). Oldest first. */
function campMessagesDue_(msgs, map, done, nowMs) {
  return msgs.filter(m => done.indexOf(m.id) === -1 && Date.parse(m.send_at) <= nowMs && campAudiences_(map[m.campaignId]).indexOf(m.audience) !== -1)
    .sort((a, b) => Date.parse(a.send_at) - Date.parse(b.send_at));
}
/** Pure. What the next background check does: { send: {type:'message', msg} | {type:'nudge', kind, c} | null, markSeen: [message ids] }.
 *  Emails off: nothing is sent and due messages are passed over (so they do not all arrive when emails are turned on again).
 *  A message goes before a nudge, an 'ending' nudge before an 'after' one. */
function campMailPlan_(o) {
  const due = campMessagesDue_(o.msgs, o.map, o.seen, o.nowMs);
  if (o.off) return { send: null, markSeen: due.map(m => m.id) };
  const last = Date.parse(o.lastMailIso);
  if (last && o.nowMs - last < CAMP_MAIL_GAP_MS) return { send: null, markSeen: [] };
  if (due.length) return { send: { type: 'message', msg: due[0] }, markSeen: [] };
  const nudges = o.camps.map(c => ({ c: c, kind: campNudgeDue_(o.map[c.id], c, o.nowMs) })).filter(x => x.kind);
  const pick = nudges.filter(x => x.kind === 'ending')[0] || nudges[0];
  return { send: pick ? { type: 'nudge', kind: pick.kind, c: pick.c } : null, markSeen: [] };
}
function campCap_(list) { return list.slice(-CAMP_SEEN_MAX); }
/** A message as the member sees it (the final message's numbers come from the saved group totals; hidden ones are left out). */
/** A message with {{joined}}/{{sent}}/{{answered}} waits until the saved totals are newer than its send time (one day at most, then it
 *  goes out with what there is: campaignMessageBody leaves out lines whose numbers are unknown). Messages without numbers are always ready. */
function campMsgReady_(m, statsAt, nowMs) {
  if (!/{{(joined|sent|answered)}}/.test(String(m.body || ''))) return true;
  const sent = Date.parse(m.send_at);
  return !(sent > 0) || Date.parse(statsAt) >= sent || nowMs - sent > 86400000;
}
function campReadyMessages_() {
  const at = (getBlob('campStats', null) || {}).at, nowMs = Date.now();
  return ReplyTrackingLib.getCampaignMessages().filter(m => campMsgReady_(m, at, nowMs));
}
function campMsgText_(m) {
  const stats = (getBlob('campStats', null) || {}).stats || {};
  return ReplyTrackingLib.campaignMessageBody(m, stats[m.campaignId]);
}
function campTitle_(id, fallback) { const c = campaignsSaved_().filter(x => x.id === id)[0]; return c ? c.title : fallback || ''; }
/** Background checks only: sends at most one campaign email (a group message, else a nudge). Returns true when one was sent. */
function maybeSendCampaignMail_() {
  const camps = campaignsSaved_();   // also loads the saved settings, so the messages tab can be read below
  if (!camps.length) return false;
  const msgs = campReadyMessages_(), map = campMap_();
  let seen = getBlob('campMsgSeen', []);
  const plan = campMailPlan_({ nowMs: Date.now(), map, camps, msgs, seen, lastMailIso: UP.getProperty('campMailAt'), off: !!UP.getProperty('campMailOff') });
  if (plan.markSeen.length) { seen = campCap_(seen.concat(plan.markSeen)); putBlob('campMsgSeen', seen); }
  const s = plan.send;
  if (!s) return false;
  const nowIso = new Date().toISOString();
  if (s.type === 'message') {
    const text = campMsgText_(s.msg), title = campTitle_(s.msg.campaignId);
    if (text) sendOwnMail_(t('campmail.msgSubject', title), [t('campmail.msgFrom', title), '', text, '', t('campmail.open'), GMAIL_URL, '', t('campmail.footer')].join('\n'));
    putBlob('campMsgSeen', campCap_(seen.concat([s.msg.id])));   // an empty text (only hidden numbers) is passed over, not sent
    if (!text) return false;
  } else {
    const c = s.c;
    const line = s.kind === 'ending' ? t('campmail.nudgeEnding', c.title, dayText_(c.ends_at)) : t('campmail.nudgeAfter', c.title);
    sendOwnMail_(t('campmail.nudgeSubject', c.title), [line, '', t('campmail.how'), GMAIL_URL, '', t('campmail.footer')].join('\n'));
    const m2 = campMap_(), en = m2[c.id];
    en.nudged = Object.assign(en.nudged || {}, s.kind === 'ending' ? { ending: nowIso, after: (en.nudged || {}).after || nowIso } : { after: nowIso });   // a short campaign gets one email, not two
    putBlob('camp', m2);
  }
  UP.setProperty('campMailAt', nowIso);
  return true;
}
/** Home banner: group messages not shown yet (each once). Showing marks them; the email is tracked separately (`campMsgSeen`). */
function campBannerSection_() {
  if (!campaignsSaved_().length) return null;
  const shown = getBlob('campMsgShown', []);
  const items = campMessagesDue_(campReadyMessages_(), campMap_(), shown, Date.now())
    .slice(0, 5).map(m => ({ m: m, text: campMsgText_(m) }));
  if (!items.length) return null;
  putBlob('campMsgShown', campCap_(shown.concat(items.map(i => i.m.id))));
  const withText = items.filter(i => i.text);
  if (!withText.length) return null;
  const section = CardService.newCardSection().setHeader(ui(t('camp.msgHeader')));
  withText.forEach(i => section.addWidget(contentPara('<b>' + esc(campTitle_(i.m.campaignId)) + '</b><br>' + nl2br(esc(i.text)))));
  return section;
}
// ---- follow-up prompt under "Needs you" (owner, 28 Dec 2026): every inquiry, campaign or not, is offered ONCE. Blob `followOffered` =
// { <threadId>: <date of the unanswered message it is offered for> | '' (the member hid it) }. Once a newer message arrives (the
// follow-up, or a reply), that date no longer matches and the conversation is never offered again.
const FOLLOW_ROWS = 3;
/** Pure. Open inquiries to offer: the member's message is last, `threshold` days old but not yet folded as ignored (IGNORED_FOLD_DAYS),
 *  not offered before or hidden, and the latest reply was not rated helpful (then "thanks" may be what went unanswered). Longest first. */
function followDue_(map, states, offered, nowMs, threshold) {
  return Object.keys(map).map(id => {
    const e = map[id], s = states[id];
    if (e.closed || !s || !s.lastMine || !Date.parse(s.last)) return null;
    if (offered[id] !== undefined && offered[id] !== s.last) return null;
    if (s.lastUnionMsgId && e.tags && e.tags[s.lastUnionMsgId] === 'helpful') return null;
    const days = Math.floor((nowMs - Date.parse(s.last)) / 86400000);
    if (days < threshold || days >= IGNORED_FOLD_DAYS) return null;
    return { threadId: id, campaignId: e.campaignId || '', subject: e.subject || s.subject || '', days: days, last: s.last };
  }).filter(Boolean).sort((a, b) => b.days - a.days || (a.threadId < b.threadId ? -1 : 1));
}
/** From the cached inquiry states (no Gmail reads, no network). */
function followNow_() {
  const states = (getBlob('inqState', null) || {}).states || {};
  return followDue_(getThreadMap(), states, getBlob('followOffered', {}), Date.now(), ReplyTrackingLib.getSilenceThresholdDays());
}
/** Home rows, at most FOLLOW_ROWS; what is shown is remembered, so it is offered for this silence only. */
function followRows_() {
  const rows = followNow_().slice(0, FOLLOW_ROWS);
  const offered = getBlob('followOffered', {});
  if (rows.some(x => offered[x.threadId] === undefined)) {
    const map = getThreadMap(), next = {};
    Object.keys(offered).forEach(id => { if (map[id]) next[id] = offered[id]; });   // forget conversations no longer tracked
    rows.forEach(x => { next[x.threadId] = x.last; });
    putBlob('followOffered', next);
  }
  return rows.map(x => Object.assign(x, { title: x.campaignId ? campTitle_(x.campaignId, x.subject) : x.subject }));
}
/** "Hide" on a follow-up row: not offered again. */
function onHideFollow(e) {
  const offered = getBlob('followOffered', {});
  offered[e.parameters.threadId] = '';
  putBlob('followOffered', offered);
  return noteAndUpdate(t('follow.hidden'), onHomepage());
}
/** What the draft card now offers: its hash and who wrote it (Gemini or the template/campaign text), for `textOrigin` when it is sent. */
function setOffered_(session, d) {
  session.offeredHash = ReplyTrackingLib.hashOffered(d.body);
  session.offeredBy = d.styled ? 'gemini' : 'template';
  saveComposeSession(session);
}

// ======================= BESIDE AN OPEN EMAIL (contextual trigger) =======================
// Gmail calls this when the member opens an email while the side panel is open. A tracked conversation shows its thread card (rate a new
// reply right there); an untracked conversation with the IMA offers "Track this conversation"; anything else shows the home card.
// Needs gmail.addons.current.message.metadata in the manifest (added before launch, so no member has to re-approve later).
let _openMail = null;   // per execution: the email Gmail says is open beside the panel (the event's `gmail` part)
function noteOpenMail_(e) { if (e && e.gmail) _openMail = e.gmail; }
/** The registry's ID of the thread open beside the panel, or null. */
function openThreadId_() {
  const g = _openMail || {};
  // The IDs in the event are not always in the form the registry uses (keys come from GmailApp's getId()), so ask GmailApp for its own.
  if (g.messageId) { try { return GmailApp.getMessageById(g.messageId).getThread().getId(); } catch (err) { /* fall back to threadId */ } }
  if (g.threadId) { try { return GmailApp.getThreadById(g.threadId).getId(); } catch (err) { return g.threadId; } }
  return null;
}
/** A link to a conversation in THIS member's mailbox: without `authuser`, a browser signed in to several accounts may open another one. */
function gmailUrl_(me, view) { return 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(me) + '#' + view; }
function gmailThreadUrl_(me, threadId) { return gmailUrl_(me, 'all/' + threadId); }
function onGmailMessage(e) {
  noteLocale_(e);
  noteOpenMail_(e);
  try {
    const threadId = openThreadId_();
    if (!threadId) return onHomepage();
    if (getThreadMap()[threadId]) { UP.setProperty('thrFrom', 'ctx'); return buildThreadCard(threadId); }
    const info = cfgLib_().getConversationInfo(threadId);
    // Untracked or declined conversations are checked BEFORE the IMA test: the way back is to open the email (UNTRACK.md section 6).
    if (info && untrackedIds_().indexOf(threadId) !== -1) return buildTrackCard_(threadId, info, 'untracked');
    if (info && declinedIds_().indexOf(threadId) !== -1) return buildTrackCard_(threadId, info, true);
    if (info && info.isUnion) return buildTrackCard_(threadId, info);
    return onHomepage();
  } catch (err) { return buildErrorCard(err); }
}
/** `declinedNote`: falsy = a new conversation; true = the member said "not an inquiry"; 'untracked' = the member stopped tracking it. The last two have no "Not an inquiry" button. */
function buildTrackCard_(threadId, info, declinedNote) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t(declinedNote === 'untracked' ? 'ctx.untrackedTitle' : 'ctx.notTracked'), userText(info.subject || t('lbl.noSubject'))));
  const s = CardService.newCardSection();
  s.addWidget(row_({ icon: 'mail', top: ui(t('ctx.convWith', fmtDate(info.first))), text: ui(t('ctx.ask')) }));
  s.addWidget(para('<i>' + t(declinedNote === 'untracked' ? 'ctx.untrackedNote' : declinedNote ? 'ctx.declined' : 'ctx.explain') + '</i>'));
  s.addWidget(topicDropdown_('topic', declinedNote === 'untracked' ? (untrackedCopies_()[threadId] || {}).topic : null));   // re-track keeps the earlier topic (saved copy only; older ones were trimmed)
  builder.addSection(s);
  footer_(builder, button(t('ctx.track'), 'onCtxTrack', { threadId: threadId }), declinedNote ? null : button(t('ctx.notInquiry'), 'onCtxDecline', { threadId: threadId }));
  return builder.build();
}
function onCtxTrack(e) {
  noteOpenMail_(e);
  try {
    const id = e.parameters.threadId;
    const topic = formValue(e, 'topic');
    if (!topic) return note(t('topic.pick'));
    const wasUntracked = untrackedIds_().indexOf(id) !== -1;
    if (!trackThread_(id, topic)) return note(t('untrack.offline'));   // untracked, and its earlier entry could not be fetched: nothing changed
    return noteAndUpdate(t(wasUntracked ? 'ctx.retracked' : 'ctx.tracked'), buildThreadCard(id));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
function onCtxDecline(e) {
  try {
    const id = e.parameters.threadId;
    addDeclined_([id]);
    return updateTo(buildTrackCard_(id, cfgLib_().getConversationInfo(id), true));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}

// ======================= COMPOSE WIZARD =======================
function saveComposeSession(obj) { putBlob('composeSession', obj); }
function loadComposeSession() { return getBlob('composeSession', {}); }
function clearComposeSession() { delBlob('composeSession'); }

// ---- "In my own style": Gemini rewrites the group's template the way this member writes ----
// Stored here (personal state): 'styleOn' = the toggle's last position, 'styleIds' = Gmail message IDs of the emails the member chose as
// examples of their writing. Only IDs are stored; the library reads the texts at rewrite time and sends them to Gemini with the member's key.
function styleOn_() { return UP.getProperty('styleOn') === '1'; }
function savedStyleIds_() { try { const a = JSON.parse(UP.getProperty('styleIds') || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
/**
 * Consent (owner, 24 Dec 2026): emails are used as style examples only after the member approved them on the chooser ("Approve and use").
 * A saved, non-empty selection is that approval. No saved selection (also: everything unticked) = nothing is picked or sent.
 */
function styleIdsForUse_() { return savedStyleIds_(); }
/** What the chooser shows pre-ticked before the first approval: the member's own newest messages in tracked threads. Shown, never sent. */
function suggestedStyleIds_() {
  try { return ReplyTrackingLib.recentStyleIds(Object.keys(getThreadMap())); } catch (e) { return []; }
}
/** The toggle on the first compose card (only when a Gemini key is set). A one-item checkbox: checkboxes are verified in Gmail, switches are not yet. */
function addStyleToggle_(section, on) {
  if (!myApiKey()) return;
  section.addWidget(CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('ownStyle')
    .addItem(ui(t('style.toggle')), '1', on === undefined ? styleOn_() : on));
  // No count here: this card stays in the back stack, so approving emails on a later card must not leave it out of date.
  section.addWidget(para('<i>' + t('style.hintToggle') + '</i>'));
}
/**
 * Fills the draft "in my own style" when the member ticked the toggle. Returns { subject, body, note }: the template unchanged (with a
 * note saying why) whenever the rewrite cannot be done, so the member always gets a draft.
 */
function styleDraft_(session, draft) {
  const key = myApiKey();
  if (!session.ownStyle || !key) return { subject: draft.subject, body: draft.body, note: '' };
  const ids = styleIdsForUse_();
  if (!ids.length) return { subject: draft.subject, body: draft.body, note: t('style.needEmails') };
  try {
    const r = ReplyTrackingLib.refineWithGemini(Object.assign({}, session, { subject: draft.subject, body: draft.body, instr: '', styleMsgIds: ids }), key);
    if (!r.styleUsed) return { subject: draft.subject, body: draft.body, note: t('style.unreadable') };
    const warn = refineWarningText_(r);
    return {
      subject: session.mode === 'new' ? (r.subject || draft.subject) : draft.subject,
      body: r.body || draft.body, styled: true,
      note: t('style.done', r.styleUsed) + (warn ? ' ' + t('compose.checkRewrite') + warn : '')
    };
  } catch (err) {
    const daily = ReplyTrackingLib.getAiStatus() && ReplyTrackingLib.getAiStatus().code === 'daily_limit';
    return { subject: draft.subject, body: draft.body, note: t(daily ? 'style.failDaily' : 'style.failError') };
  }
}
/** The rewrite's warnings as interface text (leading space each), or '' when there are none. */
function refineWarningText_(draft) {
  const w = draft.warnings || [];
  return (w.indexOf('placeholder') !== -1 ? ' ' + t('compose.warnPlaceholder') : '') + (w.indexOf('over_150_words') !== -1 ? ' ' + t('compose.warnLong') : '');
}

function onComposeNewStart() { return pushTo(buildNewInquiryCard_(null)); }
/** Picking another template rebuilds the card (keeping what was ticked and chosen) so its text shows underneath. */
function onTemplatePick(e) { return updateTo(buildNewInquiryCard_(newInquiryState_(e))); }
/** Step 1 of a new inquiry. `state`: null for a fresh card, or what the form held when the member picked another template. */
function buildNewInquiryCard_(state) {
  const st = state || {};
  const picked = st.targets || [];
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('compose.newTitle')));
  const section = CardService.newCardSection();
  const camp = campaignById_(st.campaignId);   // a campaign replaces the template list; recipients and topic stay editable
  const cp = camp ? { campaignId: camp.id } : null;
  if (camp) section.addWidget(row_({ icon: 'campaign', top: ui(t('camp.forCampaign')), text: userText(esc(camp.title)) }));
  recipientsField_(picked, cp).forEach(w => section.addWidget(w));
  section.addWidget(topicDropdown_('topic', st.topic));
  let tpl = null;
  if (!camp) {
    tpl = templateDropdown_(st.template);
    section.addWidget(tpl.widget.setOnChangeAction(CardService.newAction().setFunctionName('onTemplatePick')));
  }
  addStyleToggle_(section, state ? !!st.ownStyle : undefined);
  builder.addSection(section);
  if (!camp) builder.addSection(templatePreview_(tpl.selected));
  footer_(builder, button(t('btn.next'), 'onComposeNewNext', cp || undefined));
  return builder.build();
}
/**
 * "Send to" (field `targets`, values = email addresses, looked up again on submit). The Targets tab will grow past 15 people:
 * - up to RECIPIENT_CHECKBOX_MAX people: plain checkboxes (one tap each);
 * - more: a MULTI_SELECT (a field that opens a scrollable list; picked people show as chips with an x). Verified in Gmail 18 Nov 2026:
 *   picking and the chips work and the values arrive, but TYPING in the field filters nothing (static items) and search answered by the
 *   add-on (external data source) exists only for Chat apps. So the list is ordered for picking: people the member already wrote to
 *   first, then alphabetical; each shows the role in the text and the address underneath; a hint says to pick from the list.
 */
const RECIPIENT_CHECKBOX_MAX = 6;
const PERSON_ICON = 'https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/person/default/24px.svg';
function recipientsField_(picked, params) {
  const targets = cfgLib_().getTargets();
  const label = tg => ReplyTrackingLib.honorificName(tg) + (tg.position ? ' — ' + tg.position : '');
  const isPicked = tg => picked.indexOf(String(tg.email).toLowerCase()) !== -1;
  if (targets.length <= RECIPIENT_CHECKBOX_MAX) {
    const cb = CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('targets').setTitle(ui(t('compose.recipients')));
    targets.forEach(tg => cb.addItem(label(tg), tg.email, isPicked(tg)));
    return [cb];
  }
  const used = {};
  const map = getThreadMap();
  Object.keys(map).forEach(id => String(map[id].recipients || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)
    .forEach(a => { used[a] = (used[a] || 0) + 1; }));
  const n = tg => used[String(tg.email).toLowerCase()] || 0;
  const sorted = targets.slice().sort((a, b) => (n(b) - n(a)) || String(a.name).localeCompare(String(b.name), 'he'));
  // Search box (verified 18 Nov 2026): a TextInput's own suggestions DO filter as you type in Gmail (by any part: name or role, Hebrew
  // included), and picking one fires its onChange; onRecipientSearch adds that person as a chip and rebuilds the card.
  const search = CardService.newTextInput().setFieldName('targetSearch').setTitle(ui(t('compose.recipientSearch')))
    .setSuggestions(CardService.newSuggestions().addSuggestions(sorted.map(label)))
    .setOnChangeAction(params ? CardService.newAction().setFunctionName('onRecipientSearch').setParameters(params) : CardService.newAction().setFunctionName('onRecipientSearch'));
  const ms = CardService.newSelectionInput().setType(CardService.SelectionInputType.MULTI_SELECT).setFieldName('targets').setTitle(ui(t('compose.recipients')));
  sorted.forEach(tg => ms.addMultiSelectItem(label(tg), tg.email, isPicked(tg), PERSON_ICON, tg.email));
  return [search, ms, para('<i>' + t('compose.recipientsHint') + '</i>')];
}
/** What the new-inquiry form holds, so a rebuild keeps it. */
function newInquiryState_(e) {
  return {
    targets: formValues(e, 'targets').map(x => x.toLowerCase()), topic: formValue(e, 'topic'), template: formValue(e, 'template'),
    ownStyle: formValue(e, 'ownStyle') === '1', campaignId: String((e.parameters || {}).campaignId || '')
  };
}
/** A suggestion picked in the recipient search: that person joins the chips (matched by the exact suggestion text), card rebuilt. */
function onRecipientSearch(e) {
  const st = newInquiryState_(e);
  const typed = String(formValue(e, 'targetSearch') || '').trim();
  const tg = typed && cfgLib_().getTargets().find(x => ReplyTrackingLib.honorificName(x) + (x.position ? ' — ' + x.position : '') === typed);
  if (tg) {                                  // free text that is not a suggestion adds no one (the card is redrawn as it was)
    const email = String(tg.email).toLowerCase();
    if (st.targets.indexOf(email) === -1) st.targets.push(email);
  }
  return updateTo(buildNewInquiryCard_(st));
}
/** The chosen template's subject and text as the group wrote it ({{name}} shown as a marker, {{sender}} as the member's name). */
function templatePreview_(value) {
  const s = CardService.newCardSection().setHeader(ui(t('compose.previewHeader')));
  if (value === TEMPLATE_BLANK) { s.addWidget(para('<i>' + t('compose.previewBlank') + '</i>')); return s; }
  let p = null;
  try { p = cfgLib_().getNewTemplateText(String(value || 't:').replace(/^t:/, '')); } catch (err) { p = null; }
  if (!p) { s.addWidget(para('<i>' + t('compose.previewNone') + '</i>')); return s; }
  const fill = x => String(x || '').replace(/{{name}}/g, () => t('compose.namePh')).replace(/{{sender}}/g, () => mySenderName() || t('compose.senderPh'));
  if (p.subject) s.addWidget(para('<b>' + userText(esc(fill(p.subject))) + '</b>'));
  s.addWidget(contentPara(nl2br(esc(fill(p.body)))));
  if (p.hasMulti) s.addWidget(para('<i>' + t('compose.previewMulti') + '</i>'));
  return s;
}

function onComposeNewNext(e) {
  const emails = formValues(e, 'targets').map(s => s.toLowerCase());
  if (!emails.length) return note(t('compose.pickRecipient'));
  const topic = formValue(e, 'topic');
  if (!topic) return note(t('topic.pick'));
  const targets = cfgLib_().getTargets().filter(t => emails.indexOf(String(t.email).toLowerCase()) !== -1);
  if (!targets.length) return note(t('compose.noMatch'));
  const tplValue = formValue(e, 'template');
  const blank = tplValue === TEMPLATE_BLANK;
  const tplName = blank || tplValue === '' ? '' : tplValue.replace(/^t:/, '');
  const camp = campaignById_(String((e.parameters || {}).campaignId || ''));   // null for a group template
  const session = { mode: 'new', targets, topic, ownStyle: readStyleToggle_(e), template: blank ? null : tplName };
  if (camp) { session.campaignId = camp.id; session.campaignTitle = camp.title; }
  saveComposeSession(session);
  if (blank && !camp) {   // nothing to rewrite: a greeting and a sign-off, and the member writes the rest
    const body = t('compose.blankGreeting', ReplyTrackingLib.buildSalutation(targets)) + '\n\n\n\n' + t('compose.blankSignoff') + '\n' + mySenderName();
    return pushTo(buildDraftCard('', body, ''));
  }
  let base;
  if (camp) {
    base = cfgLib_().campaignDraft(camp.id, targets, mySenderName(), 'body');
    if (!base) return note(t('camp.noText'));
  } else base = cfgLib_().getTemplateDraft({ mode: 'new', targets, templateName: tplName }, mySenderName());
  const d = styleDraft_(session, base);
  setOffered_(session, d);
  return pushTo(buildDraftCard(d.subject, d.body, d.note));
}
// ---- the group's templates (Templates tab: stage | subject | body | name) ----
const TEMPLATE_BLANK = '__blank';
/** "Template" dropdown: the group's new-inquiry templates in sheet order (the first is pre-selected), then "No template". Values are
 *  "t:<name>" so an unnamed template ('' name) is still a non-empty value. */
function templateDropdown_(current) {
  const dd = CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setFieldName('template').setTitle(ui(t('compose.template')));
  let list = [];
  try { list = cfgLib_().getNewTemplates(); } catch (err) { list = []; }
  const values = list.map(tp => 't:' + tp.name).concat([TEMPLATE_BLANK]);
  const selected = current && values.indexOf(current) !== -1 ? current : values[0];
  list.forEach(tp => dd.addItem(tp.name || t('compose.templateDefault'), 't:' + tp.name, 't:' + tp.name === selected));
  dd.addItem(t('compose.templateBlank'), TEMPLATE_BLANK, selected === TEMPLATE_BLANK);
  return { widget: dd, selected: selected };
}
/** Reads the "my own style" checkbox and remembers it as the default for next time (only when the toggle was shown, i.e. a key is set). */
function readStyleToggle_(e) {
  if (!myApiKey()) return false;
  const on = formValue(e, 'ownStyle') === '1';
  UP.setProperty('styleOn', on ? '1' : '0');
  return on;
}

function buildDraftCard(subject, body, statusNote) {
  const s = loadComposeSession();
  const builder = CardService.newCardBuilder();
  // Title says WHAT is being written; a follow-up names its conversation. The one forward step is in the footer.
  const followSubject = s.mode === 'followup' ? ((getThreadMap()[s.threadId] || {}).subject || '') : '';
  builder.setHeader(header(s.mode === 'new' ? t('compose.new') : t('compose.draftFollow'), followSubject ? userText(followSubject) : ''));
  const section = CardService.newCardSection();
  if (statusNote) section.addWidget(para(esc(statusNote)));
  if (s.mode === 'new' && s.campaignId) {
    section.addWidget(row_({ icon: 'campaign', top: ui(t('camp.forCampaign')), text: userText(esc(s.campaignTitle || '')) }));
  } else if (s.mode === 'new') {   // which of the group's templates this started from (or none), so a member who picked wrong can go back
    const tplLabel = s.template === null || s.template === undefined ? ui(t('compose.noTemplate')) : s.template ? userText(esc(s.template)) : ui(t('compose.templateDefault'));
    section.addWidget(row_({ icon: 'description', top: ui(t('compose.fromTemplate')), text: tplLabel }));
  }
  const toLine = s.mode === 'new' ? (s.targets || []).map(tg => tg.email).join(', ') : (s.recipients || '');
  section.addWidget(para('<b>' + t('lbl.to') + '</b> ' + userText(esc(toLine))));
  if (s.mode === 'new') {
    section.addWidget(CardService.newTextInput().setFieldName('subject').setTitle(ui(t('lbl.subjectField'))).setValue(subject || ''));
  } else {
    section.addWidget(para('<i>' + t('compose.inThread') + '</i>'));
  }
  section.addWidget(CardService.newTextInput().setFieldName('body').setTitle(ui(t('compose.body'))).setMultiline(true).setValue(body || ''));
  section.addWidget(CardService.newTextInput().setFieldName('instr').setTitle(ui(t('compose.instr'))).setMultiline(true));
  const approved = savedStyleIds_().length;
  if (myApiKey() && s.ownStyle && !approved) section.addWidget(button(t('style.chooseBtn'), 'onStyleFromDraft'));
  section.addWidget(button(!myApiKey() ? t('compose.refineOff') : s.ownStyle && approved ? t('style.rewriteBtn') : t('compose.refine'), 'onRefineDraft'));
  if (myApiKey() && s.ownStyle && approved) section.addWidget(para('<i>' + t('style.hintChosen', approved) + '</i>'));
  if (s.mode === 'new') section.addWidget(para('<i>' + t('compose.gmailHint') + '</i>'));
  builder.addSection(section);
  if (s.mode === 'new') {
    // A new inquiry is finished and sent in Gmail's own composer (formatting, attachments, the member's signature); sending from the
    // panel stays as the second choice. The draft is remembered, and once it is sent it is tracked and logged (settleDrafts_).
    const gmail = CardService.newTextButton().setText(ui(t('compose.openGmail')))
      .setComposeAction(CardService.newAction().setFunctionName('onOpenInGmail'), CardService.ComposedEmailType.STANDALONE_DRAFT);
    footer_(builder, gmail, button(t('compose.sendHere'), 'onSendComposed'));
  } else {
    footer_(builder, button(t('compose.reviewSend'), 'onSendComposed'));
  }
  return builder.build();
}

/** "Open in Gmail": the draft as a real Gmail draft (right-to-left when the text is Hebrew), opened in Gmail's composer. */
function onOpenInGmail(e) {
  const s = loadComposeSession();
  const subject = formValue(e, 'subject').trim();
  const body = formValue(e, 'body').trim();
  const to = (s.targets || []).map(tg => tg.email).join(',');
  const opts = /[א-ת]/.test(body) ? { htmlBody: rtlHtml_(body) } : {};
  const draft = GmailApp.createDraft(to, subject, body, opts);
  const pend = getBlob('pendDrafts', []);
  pend.push({ draftId: draft.getId(), msgId: draft.getMessage().getId(), threadId: draft.getMessage().getThread().getId(), topic: s.topic || '', subject: subject, at: new Date().toISOString(),
    campaignId: s.campaignId || '', offeredHash: s.offeredHash || '', offeredBy: s.offeredBy || '' });
  putBlob('pendDrafts', pend.slice(-20));
  return CardService.newComposeActionResponseBuilder().setGmailDraft(draft).build();
}
/** Plain text as right-to-left HTML for Gmail's composer (escaped, line breaks kept). */
function rtlHtml_(text) {
  return '<div dir="rtl" style="text-align:right">' + esc(text).split('\n').join('<br>') + '</div>';
}

/**
 * Drafts opened in Gmail from the panel: once one is SENT, its conversation is tracked under the topic chosen in the panel and the
 * sent message is logged, as if it had been sent from the panel. Still a draft: kept (30 days at most). Gone (discarded): forgotten.
 * Returns how many were sent and are now tracked. Runs on the home card, "Check now" and the daily check.
 */
function settleDrafts_() {
  const pend = getBlob('pendDrafts', []);
  if (!pend.length) return 0;
  const keep = [];
  let tracked = 0;
  const young = p => Date.now() - new Date(p.at).getTime() < 30 * 86400000;
  pend.forEach(p => {
    let m = null;
    // Verified 18 Nov 2026: sending a draft gives the message a NEW ID but keeps the THREAD ID. So look in the draft's thread first:
    // a real (non-draft) message there is the sent inquiry, even if the member changed the subject or recipients in Gmail.
    if (p.threadId) {
      let th = null;
      try { th = GmailApp.getThreadById(p.threadId); } catch (err) { th = null; }
      if (th) {
        const all = th.getMessages(), sent = all.filter(x => !x.isDraft());
        if (sent.length) m = sent[0];
        else if (all.length) { if (young(p)) keep.push(p); return; }   // still a draft
      }
    }
    if (!m) { try { m = GmailApp.getMessageById(p.msgId); } catch (err) { m = null; } }
    if (m && m.isDraft()) { if (young(p)) keep.push(p); return; }
    if (!m || m.isInTrash()) m = sentLike_(p);                  // last resort: a sent message with the same subject
    if (!m) return;                                            // discarded
    try {
      const threadId = m.getThread().getId();
      let entry = getThreadMap()[threadId];
      if (!entry && !cfgLib_().unionAddressesForMessage(m).length) return;   // redirected in Gmail to someone else: not an inquiry, forgotten
      if (!entry) {                                            // a new conversation: tracked through the one registration helper
        const fresh = cfgLib_().buildThreadRegistration(threadId, p.topic);
        if (p.campaignId) fresh.campaignId = p.campaignId;
        entry = trackThread_(threadId, p.topic, fresh);
        if (!entry) { keep.push(p); return; }                  // untracked and the group log is unreachable: nothing changed, tried again next time
      }
      if (p.campaignId) entry.campaignId = p.campaignId;
      if (!isLogged(entry, m.getId())) {
        // How the sent text relates to the offered one: read from the sent message itself; '' when it cannot be read.
        let origin = '';
        try { origin = ReplyTrackingLib.textOriginOf(p.offeredHash, p.offeredBy, ReplyTrackingLib.stripQuoted(m.getPlainBody())); } catch (err) { origin = ''; }
        enqueueEvent(ReplyTrackingLib.buildSentEvent(m.getId(), myEmail(), entry, threadId, p.campaignId || '', origin));
        markLogged(entry, m.getId());
        if (p.campaignId) campMarkSent_(p.campaignId, threadId);
      }
      saveThread(threadId, entry);
      refreshTracked_(threadId, entry);
      tracked++;
    } catch (err) { keep.push(p); }                            // try again next time
  });
  putBlob('pendDrafts', keep);
  return tracked;
}
/** A sent message with the draft's subject, sent after the draft was made (null if none). */
function sentLike_(p) {
  if (!p.subject) return null;
  const day = Utilities.formatDate(new Date(p.at), Session.getScriptTimeZone(), 'yyyy/MM/dd');
  const q = 'in:sent after:' + day + ' subject:"' + p.subject.replace(/"/g, '') + '"';
  try {
    const hits = GmailApp.search(q, 0, 5);
    for (const th of hits) {
      const ms = th.getMessages().filter(x => !x.isDraft() && x.getDate() >= new Date(p.at) && x.getSubject() === p.subject);
      if (ms.length) return ms[ms.length - 1];
    }
  } catch (err) { /* nothing found */ }
  return null;
}
function pendingDraftCount_() { return getBlob('pendDrafts', []).length; }

function onRefineDraft(e) {
  return updateTo(refinedDraftCard_(formValue(e, 'subject'), formValue(e, 'body'), formValue(e, 'instr')));
}
/** The draft card after a Gemini rewrite of what it held (the template stays, with a note, when Gemini cannot). */
function refinedDraftCard_(subject, body, instr) {
  const apiKey = myApiKey();
  if (!apiKey) return buildDraftCard(subject, body, t('compose.aiOff'));
  const s = loadComposeSession();
  try {
    const styleIds = s.ownStyle ? styleIdsForUse_() : [];
    const draft = ReplyTrackingLib.refineWithGemini(Object.assign({}, s, { subject, body, instr: instr, styleMsgIds: styleIds }), apiKey);
    const warn = refineWarningText_(draft) ? t('compose.checkRewrite') + refineWarningText_(draft) : '';
    const styleNote = styleIds.length ? (draft.styleUsed ? t('style.rewritten', draft.styleUsed) + ' ' : t('style.plainFallback') + ' ') : '';
    s.offeredHash = ReplyTrackingLib.hashOffered(draft.body); s.offeredBy = 'gemini'; saveComposeSession(s);   // Gemini wrote what the card now offers
    return buildDraftCard(s.mode === 'new' ? draft.subject : subject, draft.body, (styleNote + warn).trim());
  } catch (err) {
    return buildDraftCard(subject, body, ReplyTrackingLib.getAiStatus() && ReplyTrackingLib.getAiStatus().code === 'daily_limit' ? t('compose.aiDaily') : t('compose.aiError'));
  }
}

/** Step 1 of 2: validates, stores the draft, and shows a confirmation card (nothing is sent yet). */
function onSendComposed(e) {
  const s = loadComposeSession();
  if (!s.mode) return note(t('compose.expired'));
  const subject = s.mode === 'new' ? formValue(e, 'subject').trim() : '';
  const body = formValue(e, 'body').trim();
  if (!body) return note(t('compose.bodyEmpty'));
  if (s.mode === 'new' && !subject) return note(t('compose.subjectEmpty'));
  s.subject = subject; s.body = body;
  saveComposeSession(s);

  // Follow-ups: show the exact To and Cc sendFollowup will use (Cc = everyone else on the last message).
  const route = s.mode === 'followup'
    ? ReplyTrackingLib.followupRoute(s.threadId, s.recipients ? s.recipients.split(', ') : []) : null;
  const toLine = s.mode === 'new' ? s.targets.map(tg => tg.email).join(', ') : (route ? route.to.join(', ') : s.recipients);
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('compose.sendTitle')));
  const section = CardService.newCardSection();
  section.addWidget(para('<b>' + t('lbl.to') + '</b> ' + userText(esc(toLine))));
  if (route && route.cc.length) section.addWidget(para('<b>' + t('lbl.cc') + '</b> ' + userText(esc(route.cc.join(', ')))));
  if (s.mode === 'new') section.addWidget(para('<b>' + t('lbl.subject') + '</b> ' + esc(subject)));
  else section.addWidget(para('<b>' + t('compose.followInThread') + '</b>'));
  section.addWidget(contentPara(nl2br(esc(body.length > 600 ? body.slice(0, 600) + '…' : body))));
  builder.addSection(section);
  footer_(builder, button(t('compose.yesSend'), 'onSendFinal'), button(t('compose.backEdit'), 'onBackToDraft'));
  return pushTo(builder.build());
}
/** Back to the draft card underneath (it keeps what was typed), instead of stacking a second copy of it. */
function onBackToDraft() {
  return response_().setNavigation(CardService.newNavigation().popCard()).build();
}

/** Step 2 of 2. Guarded against double-clicks; the email is logged right after it's sent. */
function onSendFinal() {
  const lock = LockService.getUserLock();
  if (!lock.tryLock(15000)) return note(t('compose.sendBusy'));   // an upload may be holding it
  let sentStatus;
  try {
    UP.refresh();   // a double-click's first execution may have set `sending` since this one read the properties
    const s = loadComposeSession();
    if (!s.mode || s.sending) return note(t('compose.alreadySent'));
    s.sending = true;
    saveComposeSession(s);

    const map = getThreadMap();
    const followEntry = s.mode === 'followup' ? map[s.threadId] : null;
    if (s.mode === 'followup' && !followEntry) { s.sending = false; saveComposeSession(s); return note(t('compose.noLongerRegistered')); }

    let result;
    try {
      result = ReplyTrackingLib.sendComposedEmail({
        mode: s.mode, targets: s.targets, threadId: s.threadId, subject: s.subject, body: s.body,
        expectedRecipients: followEntry && followEntry.recipients ? followEntry.recipients.split(', ') : []
      });
    } catch (err) {
      s.sending = false; saveComposeSession(s);
      return note(t('compose.notSent', String(err.message || err)));
    }

    // From here on the email IS sent — never leave the session in a state that allows a second send.
    clearComposeSession();
    let status = t('send.ok');
    try {
      if (result.unconfirmed) {
        status = t('send.unconfirmed');
      } else {
        let entry;
        if (s.mode === 'new') {
          entry = cfgLib_().buildThreadRegistration(result.threadId, s.topic);
          if (s.campaignId) entry.campaignId = s.campaignId;
          entry = trackThread_(result.threadId, s.topic, entry);   // a brand-new thread is never untracked: this saves it (the one registration helper)
          if (!entry) throw new Error('not tracked');             // unreachable for a new thread; the catch below says "sent, but not logged"
        } else {
          entry = followEntry;
        }
        enqueueEvent(ReplyTrackingLib.buildSentEvent(result.msgId, myEmail(), entry, result.threadId, s.mode === 'new' ? s.campaignId || '' : undefined,
          ReplyTrackingLib.textOriginOf(s.offeredHash, s.offeredBy, s.body)));
        if (s.mode === 'new' && s.campaignId) campMarkSent_(s.campaignId, result.threadId);
        markLogged(entry, result.msgId);
        saveThread(result.threadId, entry);
        refreshTracked_(result.threadId, entry);
        if (!result.recipientsOk) status = t('send.checkRecipients');
        else if (result.threaded === false) status = t('send.notThreaded');
      }
    } catch (logErr) {
      status = t('send.logFailed');
    }
    sentStatus = status;
  } finally {
    lock.releaseLock();
  }
  // Home rebuilt after the lock is released: popToRoot alone showed Gmail's cached copy (the campaign row still said "Join"; TEST, 12 Dec 2026).
  return response_()
    .setNotification(CardService.newNotification().setText(ui(sentStatus)))
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage()))
    .build();
}

// ======================= RESTORE HISTORY (after a reinstall) =======================
// The thread registry lives only in this person's own UserProperties, so a reinstall (or a new device) starts empty and every reply would be
// offered again. The gateway's log already holds what the registry needs, so "Restore" rebuilds it from there: topic, recipients, which Gmail
// messages were already logged, and which threads were closed. Not restored (never in the log): the Gemini key, the sign-off name, and events
// that were still waiting to upload when the add-on was removed.
function hasRegistry_() { return UP.getKeys().some(k => k.indexOf('t_') === 0); }
function restoreErrorText_(r) {
  const e = r && r.error;
  if (e === 'unauthorized' || e === 'not_a_member') return t('restore.errMember');
  if (e === 'rate_limited') return t('restore.errRate');
  if (e === 'update_required') return t('restore.errUpdate');
  if (e === 'bad_request') return t('restore.errGateway');
  return t('restore.errOther', e ? ' (' + e + ')' : '');
}
function onRestoreHistory() {
  try {
    const x = restoreHistory_();
    if (x.error) return note(x.error);
    return pushTo(buildRestoreCard(x));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** Rebuilds the registry from the log. Returns { added, updated, gone, messages, total, truncated } or { error }. */
function restoreHistory_() {
  {
    const r = cfgLib_().fetchHistory(identityToken(), CODE_VERSION);   // cfgLib_: personal IMA addresses count
    if (!r || !r.ok) return { error: restoreErrorText_(r) };
    const started = Date.now();
    const map = getThreadMap();
    const props = {};
    let added = 0, updated = 0, gone = 0, messages = 0;
    const untrackedNow = [], localUntracked = untrackedIds_(), campSent = [];
    (r.threads || []).forEach(t => {
      if (localUntracked.indexOf(t.threadId) !== -1) return;       // untracked here: newer than the log, whose marker may still be waiting to upload
      const have = map[t.threadId];
      if (t.untracked) {                                           // the latest marker in the log says "not an inquiry" (gateway restore, UNTRACK.md section 4)
        if (!have) untrackedNow.push(t.threadId);                  // a local entry (e.g. re-tracked while its marker still waits to upload) is left alone
        return;
      }
      if (have) {                                                  // keep what is here, add what only the log knows
        const done = (have.done || []).slice();
        (t.done || []).forEach(id => { if (done.indexOf(id) === -1) done.push(id); });
        const closed = !!have.closed || !!t.closed;
        const tags = Object.assign({}, t.tags || {}, have.tags || {});
        const camp = have.campaignId || t.campaignId || '';
        if (done.length !== (have.done || []).length || closed !== !!have.closed || Object.keys(tags).length !== Object.keys(have.tags || {}).length || camp !== (have.campaignId || '')) {
          have.done = done; have.closed = closed; have.tags = tags; if (camp) have.campaignId = camp; props['t_' + t.threadId] = JSON.stringify(have); updated++;
        }
        if (camp) campSent.push({ id: camp, threadId: t.threadId, at: t.first });
        return;
      }
      let subject = '';
      if (Date.now() - started < 15000) {                          // subjects only while there is time; a thread that is not in this mailbox is skipped
        const sub = ReplyTrackingLib.getThreadSubject(t.threadId);
        if (sub === null) { gone++; return; }
        subject = sub;
      }
      const entry = { recipients: t.recipients || '', topic: t.topic || '', closed: !!t.closed, done: t.done || [], subject: subject, tags: t.tags || {} };
      if (t.silentSince) entry.silentSince = t.silentSince;      // gateway v4: an automatic silence keeps the thread open
      if (t.campaignId) { entry.campaignId = t.campaignId; campSent.push({ id: t.campaignId, threadId: t.threadId, at: t.first }); }
      props['t_' + t.threadId] = JSON.stringify(entry);
      added++;
      messages += (t.done || []).length;
    });
    if (Object.keys(props).length) UP.setProperties(props);
    if (added || updated) {
      const sub = {};
      Object.keys(props).forEach(k => { sub[k.slice(2)] = JSON.parse(props[k]); });
      try { if (Date.now() - started < 12000) refreshInquiryStates_(sub, 8000, true); } catch (e) { /* "My inquiries" or the next check */ }
    }
    if (untrackedNow.length) {                                     // not registered, never offered again; tracking one again fetches its entry from the log
      const ids = untrackedIds_();
      untrackedNow.forEach(id => { if (ids.indexOf(id) === -1) ids.push(id); });
      putBlob('untrackedIds', ids.slice(-UNTRACKED_IDS_MAX));
      addDeclined_(untrackedNow);
    }
    restoreCampaigns_(r.campaigns || [], campSent);
    UP.setProperty('restoreDone', new Date().toISOString());
    return { added: added, updated: updated, gone: gone, messages: messages, total: r.total || 0, truncated: !!r.truncated };
  }
}
/**
 * Campaign state after a restore (blob `camp`): every joined campaign of the log (`join` rows) and every restored campaign conversation (sent:
 * its first logged time, the earliest one per campaign). Merges into what is here and never removes; a "Not for me" is local only and
 * stays lost after a reinstall (it was never logged).
 */
function restoreCampaigns_(joins, sent) {
  if (!joins.length && !sent.length) return;
  const map = campMap_();
  let changed = false;
  joins.forEach(j => { if (!map[j.campaignId]) { map[j.campaignId] = { joinedAt: j.joinedAt }; changed = true; } });
  sent.slice().sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).forEach(x => {
    const en = map[x.id] || (map[x.id] = { joinedAt: x.at });
    if (en.declined || en.sentAt) return;
    en.sentAt = x.at || new Date().toISOString(); en.threadId = x.threadId; changed = true;
  });
  if (changed) putBlob('camp', map);
}
function onDismissRestore() { UP.setProperty('restoreDone', new Date().toISOString()); return updateTo(onHomepage()); }
function buildRestoreCard(x) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('restore.title')));
  const section = CardService.newCardSection();
  if (!x.total) {
    section.addWidget(para(t('restore.nothing')));
  } else {
    section.addWidget(para(t('restore.done', x.added, x.messages)
      + (x.updated ? '<br>' + t('restore.updated', x.updated) : '')
      + (x.gone ? '<br>' + t('restore.gone', x.gone) : '')
      + (x.truncated ? '<br><i>' + t('restore.truncated') + '</i>' : '')));
  }
  section.addWidget(para('<i>' + t('restore.notRestored') + '</i>'));
  builder.addSection(section);
  return builder.build();
}

// ======================= EVIDENCE UPLOAD (docs/features/EVIDENCE_UPLOAD.md) =======================
// Everything here is invisible unless the GROUP switch is on: the gateway's config answer carries features.evidenceUpload (saved by
// refreshConfig_ in UserProperty cfgFeatures; a missing field = off). The member then opts in on the evidence card (consent recorded by
// the gateway; our copy in UserProperty evConsent) and picks conversations. The pick uploads for a few seconds at once; the rest goes in
// the BACKGROUND inside the existing light check (every 2 h) and daily check. No trigger of its own: VERIFIED 23 Nov 2026 in Gmail, the
// add-on may hold only one time-based trigger per user ("too many time-based triggers"), and add-on triggers run at most hourly.
// State kept here, never message content:
//   ev_<threadId> = index of the next message to upload ('0' at first): one UserProperty per waiting conversation. Clicks only ADD
//                   keys and an upload pass only advances or removes them, so a pick made while a pass runs is never lost.
//   blob evStats  = { done, accepted, duplicate, tooLarge, rejected, error } for the progress card (reset when a new batch starts)
//   blob evDone   = { threadId: { at: ISO date of its last complete upload, n: messages in the thread then } }
const EV_RUN_MS = 180000;          // inside the light/daily check (a trigger run stops at 6 min; the checks use up to ~2 min themselves)
// shortcut: a click may run 30 s and a request is started until the budget ends; a slow 4 MB request can overrun and fail the click.
// Nothing is lost (the stored messages answer 'duplicate' next time). Lower EV_CLICK_MS if members see timeouts.
const EV_CLICK_MS = 15000;
const EV_LIST_MAX = 100;           // conversations listed on the picker
const EV_NO_STATS = { done: 0, accepted: 0, duplicate: 0, tooLarge: 0, rejected: 0, error: '' };
function evFeatures_() { try { return JSON.parse(UP.getProperty('cfgFeatures') || '{}') || {}; } catch (e) { return {}; } }
function evidenceOn_() { return evFeatures_().evidenceUpload === true; }
function evConsent_() { try { return JSON.parse(UP.getProperty('evConsent') || 'null'); } catch (e) { return null; } }
/** Opted in under the consent version the group currently requires. */
function evOptedIn_() {
  const c = evConsent_(), f = evFeatures_();
  return f.evidenceUpload === true && !!c && c.state === 'given' && c.version === (f.evidenceConsentVersion || ReplyTrackingLib.getEvidenceConsentVersion());
}
function evDone_() { return getBlob('evDone', {}); }
function evStates_() { return (getBlob('inqState', null) || {}).states || {}; }
/** A conversation has more messages than at its last complete upload (by the saved conversation states: daily scan, light check). By count,
 *  not date: a message's Date header can be older than its arrival, so a date test misses mail delivered late. */
function evNewer_(id, done, st) { return !!done[id] && !!st[id] && (st[id].count || 0) > done[id].n; }
/** 'done' = every message so far is uploaded, 'up' = waiting or uploading (new messages go by themselves), '' = not uploaded. */
const EV_ICONS = { done: 'cloud_done', up: 'cloud_upload' };
function evState_(id, done, st, waiting, on) {
  if (on && (waiting.indexOf(id) !== -1 || evNewer_(id, done, st))) return 'up';
  return done[id] ? 'done' : '';
}
function evQueued_() {
  const all = UP.getProperties();
  return Object.keys(all).filter(k => k.indexOf('ev_') === 0).map(k => ({ id: k.slice(3), next: parseInt(all[k], 10) || 0 }));
}
function evStats_() { return Object.assign({}, EV_NO_STATS, getBlob('evStats', {})); }
function evAddStats_(add, error) {
  const s = evStats_();
  Object.keys(add).forEach(k => { s[k] += add[k]; });
  s.error = error;
  putBlob('evStats', s);
}
/** Queues the new messages of uploaded conversations (no member approval: owner, 23 Nov 2026). Called by every upload pass and Check now. */
function evQueueNew_() {
  if (!evOptedIn_()) return;
  const done = evDone_(), st = evStates_(), waiting = evQueued_().map(q => q.id), add = {};
  // shortcut: resumes at the message count of the last upload; an earlier message deleted from the thread shifts that by one and the
  // first new message is skipped. Store uploaded message ids instead if members delete mail from tracked conversations.
  // An untracked conversation has no live registry entry and must not be uploaded again (its already uploaded files stay: UNTRACK.md U-D3).
  Object.keys(done).forEach(id => { if (waiting.indexOf(id) === -1 && evNewer_(id, done, st) && UP.getProperty('t_' + id) !== null) add['ev_' + id] = String(done[id].n); });
  if (!Object.keys(add).length) return;
  if (!waiting.length) putBlob('evStats', EV_NO_STATS);
  UP.setProperties(add);
}
/**
 * One upload pass: from a click (EV_CLICK_MS) or the light/daily check (EV_RUN_MS). One pass at a time: each member runs a personal copy,
 * so the SCRIPT lock is per member (flushOutbox uses the user lock, so the two never wait for each other).
 */
function evRun_(budgetMs, firstId) {
  if (!evOptedIn_()) return;
  evQueueNew_();
  if (!evQueued_().length) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return;                     // another pass is working
  UP.refresh();                                     // the previous pass may have finished conversations since this execution read them
  try { runEvidence_(budgetMs, firstId); } finally { lock.releaseLock(); }
}
/** Stop and turn-off: forget the waiting conversations. */
function evClear_() {
  evQueued_().forEach(q => UP.deleteProperty('ev_' + q.id));
  delBlob('evStats');
}
function evErrorText_(code, consent) {
  if (code === 'not_enabled') return t('ev.errNotEnabled');
  if (consent) return t('ev.consentFailed', esc(code || 'unknown'));
  if (code === 'consent_required' || code === 'consent_outdated') return t('ev.errConsent');
  if (code === 'not_logged') return t('ev.errNotLogged');
  return t('ev.error', esc(code || 'unknown'));
}

/** Settings: one row, only while the group switch is on. */
function evidenceSettingsSection_() {
  const s = CardService.newCardSection().setHeader(ui(t('ev.section')));
  const c = evConsent_(), n = evQueued_().length;
  const state = evOptedIn_() ? t('ev.stateOn', fmtDate(c.at), Object.keys(evDone_()).length) : t('ev.stateOff');
  s.addWidget(row_({ icon: 'gavel', text: ui(t('ev.row')), bottom: ui(state + (n ? ' · ' + t('ev.stateQueued', n) : '')),
    fn: 'onEvidenceCard', endIcon: forwardIcon_() }));
  return s;
}
/** Thread card: uploaded, waiting, or not yet (with an Upload button); opted-in members only. */
function evidenceThreadSection_(threadId) {
  const done = evDone_(), on = evOptedIn_(), state = evState_(threadId, done, evStates_(), evQueued_().map(q => q.id), on);
  const s = CardService.newCardSection().setHeader(ui(t('ev.thrHeader')));
  s.addWidget(row_({ icon: EV_ICONS[state], text: ui(state === 'up' ? t('ev.thrQueued') : state ? t('ev.thrDone', fmtDate(done[threadId].at)) : t('ev.thrNot')),
    button: !state && on ? button(t('ev.thrBtn'), 'onEvidenceThread', { threadId: threadId }) : null }));
  return s;
}

function onEvidenceCard() { if (!evidenceOn_()) return note(t('ev.errNotEnabled')); return pushTo(buildEvidenceCard()); }
function buildEvidenceCard() {
  const builder = CardService.newCardBuilder();
  if (!evOptedIn_()) {
    builder.setHeader(header(t('ev.section'), ui(t('ev.stateOff'))));
    const s = CardService.newCardSection();
    s.addWidget(para('<b>' + t('ev.consentTitle') + '</b>'));
    s.addWidget(para(t('ev.consentText')));
    s.addWidget(row_({ icon: 'warning', text: ui(t('ev.patientWarn')) }));
    s.addWidget(para('<i>' + t('ev.consentWithdraw') + '</i>'));
    s.addWidget(CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('evAgree').addItem(ui(t('ev.agree')), 'yes', false));
    builder.addSection(s);
    footer_(builder, button(t('ev.turnOn'), 'onEvidenceTurnOn'), button(t('ev.notNow'), 'onEvidenceBack'));
    return builder.build();
  }
  // Listed: tracked conversations never uploaded and not waiting (owner, 23 Nov 2026: what is uploaded or waits is not offered again;
  // new messages of an uploaded conversation go by themselves, evQueueNew_).
  const done = evDone_(), map = getThreadMap(), waiting = evQueued_().map(q => q.id);
  const ids = Object.keys(map).filter(id => waiting.indexOf(id) === -1 && !done[id]).slice(0, EV_LIST_MAX);
  builder.setHeader(header(t('ev.section'), ui(t('ev.stateOn', fmtDate(evConsent_().at), Object.keys(done).length))));
  const pick = CardService.newCardSection();
  pick.addWidget(para('<i>' + t('ev.pickHint') + '</i>'));
  if (!ids.length) pick.addWidget(para(t(Object.keys(map).length ? 'ev.allDone' : 'ev.noThreads')));
  else {
    const sel = CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('evThreads').setTitle(ui(t('ev.listTitle')));
    // Selection items are PLAIN TEXT (no esc); the subject is user text with its own direction.
    // Owner decision 23 Nov 2026: everything listed is ticked; the member unticks what should not go.
    ids.forEach(id => sel.addItem(userText(map[id].subject || t('lbl.noSubject')), id, true));
    pick.addWidget(sel);
  }
  builder.addSection(pick);
  const off = CardService.newCardSection().setHeader(ui(t('ev.offHeader'))).setCollapsible(true).setNumUncollapsibleWidgets(0);
  off.addWidget(para('<i>' + t('ev.offText') + '</i>'));
  off.addWidget(button(t('ev.turnOff'), 'onEvidenceTurnOff'));
  builder.addSection(off);
  if (ids.length) footer_(builder, button(t('ev.uploadSelected'), 'onEvidenceUpload'), button(t('ev.back'), 'onEvidenceBack'));
  return builder.build();
}
function onEvidenceBack() { return response_().setNavigation(CardService.newNavigation().popCard().updateCard(buildSettingsCard())).build(); }

function onEvidenceTurnOn(e) {
  if (formValues(e, 'evAgree').indexOf('yes') === -1) return note(t('ev.mustAgree'));
  try {
    const r = ReplyTrackingLib.postEvidenceConsent(identityToken(), CODE_VERSION, true, lang_());
    if (!r || !r.ok) return note(evErrorText_(r && r.error, true));
    UP.setProperty('evConsent', JSON.stringify({ state: 'given', version: r.consentVersion || ReplyTrackingLib.getEvidenceConsentVersion(), at: r.at || new Date().toISOString() }));
    return noteAndUpdate(t('ev.turnedOn'), buildEvidenceCard());
  } catch (err) { return note(String(err.message || err)); }
}
function onEvidenceTurnOff() {
  try {
    const r = ReplyTrackingLib.postEvidenceConsent(identityToken(), CODE_VERSION, false, lang_());
    if (!r || !r.ok) return note(evErrorText_(r && r.error, true));
    UP.setProperty('evConsent', JSON.stringify({ state: 'withdrawn', at: r.at || new Date().toISOString() }));
    evClear_();
    return response_().setNotification(CardService.newNotification().setText(ui(t('ev.turnedOff'))))
      .setNavigation(CardService.newNavigation().popCard().updateCard(buildSettingsCard())).build();
  } catch (err) { return note(String(err.message || err)); }
}

/** Adds conversations to the waiting list (fresh counters when nothing was waiting). */
function evEnqueue_(ids) {
  const waiting = evQueued_().map(q => q.id), add = {};
  ids.forEach(id => { if (waiting.indexOf(id) === -1) add['ev_' + id] = '0'; });
  putBlob('evStats', waiting.length ? Object.assign(evStats_(), { error: '' }) : EV_NO_STATS);
  UP.setProperties(add);
}
function onEvidenceUpload(e) {
  const ids = formValues(e, 'evThreads');
  if (!ids.length) return note(t('ev.noneSelected'));
  evEnqueue_(ids);
  evRun_(EV_CLICK_MS);
  return pushTo(buildEvidenceProgressCard());
}
/** Thread card "Upload": this conversation goes first and the card is redrawn in place with its new state (cloud icon). */
function onEvidenceThread(e) {
  noteOpenMail_(e);
  const id = e.parameters.threadId;
  if (!evOptedIn_()) return pushTo(buildEvidenceCard());
  // Gmail's Back shows a cached thread card that may still offer Upload: an uploaded or waiting conversation is not queued again.
  if (!evState_(id, evDone_(), evStates_(), evQueued_().map(q => q.id), true)) { evEnqueue_([id]); evRun_(EV_CLICK_MS, id); }
  return updateTo(buildThreadCard(id));
}
function evBackToPicker_(text) {
  const r = response_();
  if (text) r.setNotification(CardService.newNotification().setText(ui(text)));
  return r.setNavigation(CardService.newNavigation().popCard().updateCard(buildEvidenceCard())).build();
}
function onEvidenceRefresh() { evRun_(EV_CLICK_MS); return updateTo(buildEvidenceProgressCard()); }
function onEvidenceDone() { return evBackToPicker_(''); }
function onEvidenceStop() {
  const n = evQueued_().length;
  evClear_();
  return evBackToPicker_(t('ev.stopped', n));
}

/**
 * Works through the waiting conversations for up to `budgetMs`. Counters and the last problem go to evStats. A conversation not in the
 * log yet stays waiting for a later pass. Never throws on a gateway or network problem.
 */
function runEvidence_(budgetMs, firstId) {
  if (!evOptedIn_()) { evAddStats_({}, evidenceOn_() ? 'consent_required' : 'not_enabled'); return; }
  const deadline = Date.now() + budgetMs, token = identityToken(), done = evDone_();
  const add = { done: 0, accepted: 0, duplicate: 0, tooLarge: 0, rejected: 0 };
  let error = '';
  for (const item of evQueued_().sort((a, b) => (b.id === firstId) - (a.id === firstId))) {
    const key = 'ev_' + item.id;
    if (Date.now() >= deadline) break;
    if (UP.getProperty(key) == null) continue;      // stopped meanwhile
    if (UP.getProperty('t_' + item.id) === null) { UP.deleteProperty(key); continue; }   // untracked meanwhile: never uploaded from here on
    const startedAt = new Date().toISOString();
    let r;
    try { r = cfgLib_().uploadEvidenceThread(token, CODE_VERSION, item.id, item.next, deadline); }
    catch (err) { error = String((err && err.message) || err); break; }
    ['accepted', 'duplicate', 'tooLarge', 'rejected'].forEach(k => { add[k] += r[k] || 0; });
    if (r.error === 'not_logged') { error = r.error; continue; }
    if (r.done) {
      if (r.error !== 'gone') done[item.id] = { at: startedAt, n: r.total };
      UP.deleteProperty(key); add.done++;
      continue;
    }
    // shortcut: a Stop in the milliseconds between these two calls is undone for this one conversation; rare, Stop can be pressed again
    if (UP.getProperty(key) != null) UP.setProperty(key, String(r.next));
    error = r.error || '';
    break;                                          // not done = refused, or the deadline passed inside this conversation
  }
  if (error === 'consent_required' || error === 'consent_outdated') UP.deleteProperty('evConsent');   // the server says the consent no longer counts
  putBlob('evDone', done);
  evAddStats_(add, error);
}

function buildEvidenceProgressCard() {
  const q = evStats_(), left = evQueued_().length, total = q.done + left;
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('ev.progTitle'), ui(t('ev.progSub', q.done, total))));
  const s = CardService.newCardSection();
  s.addWidget(row_({ icon: left ? 'cloud_upload' : 'cloud_done', text: ui(t('ev.progDone', q.done, total)), bottom: ui(t('ev.progCounts', q.accepted, q.duplicate)) }));
  if (q.tooLarge) s.addWidget(row_({ icon: 'warning', text: ui(t('ev.tooLarge', q.tooLarge)), bottom: ui(t('ev.tooLargeHint')) }));
  if (q.rejected) s.addWidget(row_({ icon: 'warning', text: ui(t('ev.refused', q.rejected)) }));
  if (q.error) s.addWidget(para('<b>' + evErrorText_(q.error) + '</b>'));
  s.addWidget(para('<i>' + (left ? t('ev.progHint') : t('ev.finished')) + '</i>'));
  builder.addSection(s);
  if (left) footer_(builder, button(t('ev.refresh'), 'onEvidenceRefresh'), button(t('ev.stop'), 'onEvidenceStop'));
  else footer_(builder, button(t('ev.back'), 'onEvidenceDone'));
  return builder.build();
}

// ======================= SETTINGS (redesign: five short groups) =======================
function buildSettingsCard() {
  const senderName = getProp('SENDER_NAME') || '';
  const hasKey = !!getProp('GEMINI_API_KEY');
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('home.settings')));

  const ls = CardService.newCardSection().setHeader(ui(t('settings.langHeader')));
  ls.addWidget(langRadio_().setOnChangeAction(CardService.newAction().setFunctionName('onSaveLanguage')));   // applies on selection: no Save button
  rtlHint_(ls);
  builder.addSection(ls);

  const me = CardService.newCardSection().setHeader(ui(t('set.personal')));
  me.addWidget(CardService.newTextInput().setFieldName('senderName').setTitle(ui(t('settings.nameField'))).setValue(senderName));
  me.addWidget(button(t('btn.save'), 'onSaveSettings'));
  const prof = getProfile_();
  me.addWidget(row_({ icon: 'person', text: ui(t('set.about')), bottom: ui(prof ? t('profile.savedOn', fmtDate(prof.at)) : t('profile.notSet')), fn: 'onProfileCard', params: { from: 'settings' } }));
  builder.addSection(me);

  const gm = CardService.newCardSection().setHeader('Gemini');
  gm.addWidget(row_({ icon: 'auto_awesome', text: ui(t(hasKey ? 'set.keyOn' : 'set.keyOff')), button: button(t('set.keyBtn'), 'onKeyCard') }));
  const nStyle = savedStyleIds_().length;
  gm.addWidget(row_({ icon: 'edit', text: ui(t('set.style')), bottom: ui(nStyle ? t('set.styleN', nStyle) : t('set.styleAuto')), fn: 'onStyleChooser' }));
  builder.addSection(gm);

  const dc = CardService.newCardSection().setHeader(ui(t('set.daily')));
  const scanOn = !UP.getProperty('scanOff');
  const scan = getScanState();
  dc.addWidget(row_({ icon: 'radar', text: ui(t('set.checksText', LIGHT_CHECK_HOURS)), bottom: lastCheckAt_(scan) ? ui(t('set.lastRun', whenText_(lastCheckAt_(scan)))) : '', button: button(t(scanOn ? 'btn.turnOff' : 'btn.turnOn'), 'onToggleDailyScan') }));
  const remindOn = !UP.getProperty('remindOff');
  dc.addWidget(row_({ icon: 'mail', text: ui(t('set.remindText')), bottom: ui(t(scanOn ? 'set.remindHint' : 'set.remindNeedsDaily')), button: button(t(remindOn ? 'btn.turnOff' : 'btn.turnOn'), 'onToggleReminder') }));
  if (campaignsSaved_().length || UP.getProperty('campMailOff')) {
    dc.addWidget(row_({ icon: 'campaign', text: ui(t('set.campMailText')), bottom: ui(t('set.campMailHint')), button: button(t(UP.getProperty('campMailOff') ? 'btn.turnOn' : 'btn.turnOff'), 'onToggleCampMail') }));
  }
  builder.addSection(dc);

  if (evidenceOn_()) builder.addSection(evidenceSettingsSection_());   // only while the group switch is on
  if (docsUrl_('guide')) builder.addSection(docsSection_());

  const adv = CardService.newCardSection().setHeader(ui(t('set.advanced'))).setCollapsible(true).setNumUncollapsibleWidgets(0);
  const st = getUploadStatus();
  adv.addWidget(para(
    '<b>' + t('settings.waiting') + '</b> ' + outboxCount() + '<br><b>' + t('settings.rejected') + '</b> ' + rejectedCount() +
    '<br><b>' + t('settings.lastUpload') + '</b> ' + (st ? esc(fmtDate(st.at)) + (st.ok ? ' — ' + t('settings.ok') : ' — ' + esc(st.error || t('up.failed'))) : t('settings.never')) +
    '<br>' + t('set.version', esc(CODE_VERSION), esc(ReplyTrackingLib.getLibraryVersion()))));
  adv.addWidget(buttonPair(button(t('btn.uploadNow'), 'onUploadNowFromSettings'), button(t('settings.restore'), 'onRestoreHistory')));
  builder.addSection(adv);
  return builder.build();
}
function onSettingsHome() { return pushTo(buildSettingsCard()); }
function langRadio_() {
  const sel = CardService.newSelectionInput().setType(CardService.SelectionInputType.RADIO_BUTTON).setFieldName('lang');
  const chosen = lang_();
  sel.addItem('עברית', 'he', chosen === 'he');
  sel.addItem('English', 'en', chosen === 'en');
  return sel;
}

/** The Gemini key and its privacy note, on their own card (not shown on every visit to Settings). */
function onKeyCard() { return pushTo(buildKeyCard()); }
function buildKeyCard() {
  const hasKey = !!getProp('GEMINI_API_KEY');
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('set.keyCard')));
  const s = CardService.newCardSection();
  s.addWidget(para(t('wel.aiText')));
  s.addWidget(para(t('settings.privacy')));
  s.addWidget(CardService.newTextInput().setFieldName('geminiKey').setTitle(ui(t('settings.keyField'))).setHint(ui(hasKey ? t('settings.keyHintSet') : t('settings.keyHintEmpty'))));
  s.addWidget(CardService.newTextButton().setText(ui(t('settings.getKey'))).setOpenLink(CardService.newOpenLink().setUrl('https://aistudio.google.com/apikey')));
  if (hasKey && DEV_TOOLS) s.addWidget(button('Test Gemini on sample cases', 'onAiSelfTest'));   // development only, not translated
  if (hasKey) s.addWidget(button(t('settings.removeKey'), 'onRemoveGeminiKey'));
  builder.addSection(s);
  footer_(builder, button(t('btn.save'), 'onSaveKey'));
  return builder.build();
}
function onSaveKey(e) {
  const key = formValue(e, 'geminiKey').trim();
  if (key) PropertiesService.getScriptProperties().setProperty('GEMINI_API_KEY', key);
  return response_().setNotification(CardService.newNotification().setText(ui(t('saved'))))
    .setNavigation(CardService.newNavigation().popCard().updateCard(buildSettingsCard())).build();
}

// ======================= WELCOME (first install: 4 steps) =======================
// 1 what is recorded + language + name · 2 about you (optional) · 3 Gemini (optional) · 4 restore history or start fresh.
// Existing members (anything already tracked) never see it. debugShowWelcome() shows it again in a test account.
function welcomeDone_() { return !UP.getProperty('forceWelcome') && (!!UP.getProperty('welcomeDone') || hasRegistry_()); }
function buildWelcomeCard(step) {
  const builder = CardService.newCardBuilder();
  const s = CardService.newCardSection();
  if (step === 1) {
    builder.setHeader(header(t('wel.title'), ui(t('wel.step', 1))));
    s.addWidget(para(t('wel.intro')));
    s.addWidget(row_({ icon: 'shield', text: ui(t('wel.uploaded')), bottom: ui(t('wel.uploadedText')) }));
    const dataUrl = docsUrl_('data');
    if (dataUrl) s.addWidget(CardService.newTextButton().setText(ui(t('wel.dataLink'))).setOpenLink(CardService.newOpenLink().setUrl(dataUrl)));
    builder.addSection(s);
    const s2 = CardService.newCardSection();
    s2.addWidget(langRadio_().setTitle(ui(t('wel.lang'))));
    if (gmailLocale_() && !gmailIsHebrew_()) s2.addWidget(para('<i>' + t('wel.rtlNote') + '</i>'));
    s2.addWidget(CardService.newTextInput().setFieldName('senderName').setTitle(ui(t('wel.name'))).setValue(getProp('SENDER_NAME') || ''));
    builder.addSection(s2);
    footer_(builder, button(t('btn.continue'), 'onWelcomeNext', { step: '1' }));
  } else if (step === 2) {
    builder.setHeader(header(t('profile.header'), ui(t('wel.step', 2))));
    addProfileFields_(builder, s);
    footer_(builder, button(t('triage.save'), 'onWelcomeNext', { step: '2' }), button(t('btn.skip2'), 'onWelcomeSkip', { step: '2' }));
  } else if (step === 3) {
    builder.setHeader(header(t('wel.aiTitle'), ui(t('wel.step', 3))));
    s.addWidget(para(t('wel.aiText')));
    s.addWidget(para(t('settings.privacy')));
    s.addWidget(CardService.newTextInput().setFieldName('geminiKey').setTitle(ui(t('settings.keyField'))).setHint(ui(t('wel.keyHint'))));
    s.addWidget(CardService.newTextButton().setText(ui(t('settings.getKey'))).setOpenLink(CardService.newOpenLink().setUrl('https://aistudio.google.com/apikey')));
    builder.addSection(s);
    footer_(builder, button(t('btn.continue'), 'onWelcomeNext', { step: '3' }), button(t('btn.skip2'), 'onWelcomeSkip', { step: '3' }));
  } else {
    builder.setHeader(header(t('wel.histTitle'), ui(t('wel.step', 4))));
    s.addWidget(para(t('wel.histText')));
    builder.addSection(s);
    footer_(builder, button(t('wel.fresh'), 'onWelcomeFresh'), button(t('wel.restore'), 'onWelcomeRestore'));
  }
  return builder.build();
}
function onWelcomeNext(e) {
  const step = parseInt(e.parameters.step, 10);
  try {
    if (step === 1) {
      const l = formValue(e, 'lang');
      if (l === 'he' || l === 'en') { UP.setProperty('lang', l); _str = null; }
      const name = formValue(e, 'senderName').trim();
      if (name) PropertiesService.getScriptProperties().setProperty('SENDER_NAME', name);
    } else if (step === 2) {
      saveProfileFromForm_(e);
    } else if (step === 3) {
      const key = formValue(e, 'geminiKey').trim();
      if (key) PropertiesService.getScriptProperties().setProperty('GEMINI_API_KEY', key);
    }
    return updateTo(buildWelcomeCard(step + 1));
  } catch (err) { return note(String(err.message || err)); }
}
function onWelcomeSkip(e) { return updateTo(buildWelcomeCard(parseInt(e.parameters.step, 10) + 1)); }
function finishWelcome_() { UP.setProperty('welcomeDone', new Date().toISOString()); UP.setProperty('restoreDone', new Date().toISOString()); UP.deleteProperty('forceWelcome'); }
function onWelcomeFresh() {
  finishWelcome_();
  try { runDailyScan_('home'); } catch (err) { /* the home card scans again */ }
  return updateTo(onHomepage());
}
function onWelcomeRestore() {
  finishWelcome_();
  const r = restoreHistory_();
  return noteAndUpdate(r.error ? r.error : t('restore.done', r.added, r.messages).replace(/<\/?b>/g, ''), onHomepage());
}
/** Test accounts only: show the welcome again on the next home card. */
function debugShowWelcome() { UP.setProperty('forceWelcome', '1'); Logger.log('The welcome shows on the next home card.'); }

// ---- "Your writing style": the member picks up to 5 emails THEY wrote; only their message IDs are stored ----
const STYLE_DEFAULT_QUERY = 'in:sent newer_than:1y';
/** ticked: IDs to show ticked (the saved choice, or what was ticked before a new search); query: the Gmail search shown below them. */
function buildStyleCard(ticked, query, from) {
  const origin = { from: from || 'settings' };
  const max = ReplyTrackingLib.getStyleMaxSamples();
  const c = ReplyTrackingLib.getStyleChoices(query || STYLE_DEFAULT_QUERY, ticked);
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('style.cardTitle'), ui(t('style.cardSub', max))));
  const intro = CardService.newCardSection();
  intro.addWidget(para(t('style.intro')));
  intro.addWidget(para(t('style.privacy')));
  builder.addSection(intro);

  const pick = CardService.newCardSection();
  if (!c.chosen.length && !c.found.length) pick.addWidget(para('<i>' + t('style.none') + '</i>'));
  if (c.chosen.length || c.found.length) {
    const sel = CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX).setFieldName('styleIds').setTitle(ui(t('style.listTitle')));
    // Selection items are PLAIN TEXT: no escaping. Email text gets its own direction (FSI isolate), like other user text.
    c.chosen.forEach(x => sel.addItem(userText(x.label), x.msgId, true));
    c.found.forEach(x => sel.addItem(userText(x.label), x.msgId, false));
    pick.addWidget(sel);
  }
  builder.addSection(pick);

  const search = CardService.newCardSection().setHeader(ui(t('style.findHeader')));
  search.addWidget(CardService.newTextInput().setFieldName('styleQuery').setTitle(ui(t('style.searchField'))).setValue(query || STYLE_DEFAULT_QUERY)
    .setHint(ui(t('style.searchHint'))));
  search.addWidget(button(t('style.searchBtn'), 'onStyleSearch', origin));
  builder.addSection(search);
  footer_(builder, button(t('style.saveBtn'), 'onStyleSave', origin));   // always in view, however long the list
  return builder.build();
}
function onStyleChooser() {
  try {
    const saved = savedStyleIds_();
    return pushTo(buildStyleCard(saved.length ? saved : suggestedStyleIds_(), STYLE_DEFAULT_QUERY));   // before the first approval: suggestions pre-ticked
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
/** "Choose my style emails" on the draft card: the same chooser; approving comes back to the draft, rewritten. */
function onStyleFromDraft(e) {
  try {
    const s = loadComposeSession();
    s.beforeStyle = { subject: formValue(e, 'subject'), body: formValue(e, 'body'), instr: formValue(e, 'instr') };
    saveComposeSession(s);
    return pushTo(buildStyleCard(suggestedStyleIds_(), STYLE_DEFAULT_QUERY, 'draft'));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
function onStyleSearch(e) {
  try { return updateTo(buildStyleCard(formValues(e, 'styleIds'), formValue(e, 'styleQuery').trim(), (e.parameters || {}).from)); }
  catch (err) { return note(String(err.message || err)); }
}
function onStyleSave(e) {
  const ids = formValues(e, 'styleIds');
  const max = ReplyTrackingLib.getStyleMaxSamples();
  if (ids.length > max) return note(t('style.tooMany', max, ids.length));
  UP.setProperty('styleIds', JSON.stringify(ids));
  if ((e.parameters || {}).from === 'draft') {
    const d = loadComposeSession().beforeStyle || { subject: '', body: '', instr: '' };
    const card = ids.length ? refinedDraftCard_(d.subject, d.body, d.instr) : buildDraftCard(d.subject, d.body, t('style.cleared'));
    return response_().setNavigation(CardService.newNavigation().popCard().updateCard(card)).build();
  }
  return response_()
    .setNotification(CardService.newNotification().setText(ui(ids.length ? t('style.saved', ids.length) : t('style.cleared'))))
    .setNavigation(CardService.newNavigation().popCard().updateCard(buildSettingsCard()))
    .build();
}
function onSaveLanguage(e) {
  const l = formValue(e, 'lang');
  if (l === 'he' || l === 'en') UP.setProperty('lang', l);
  _str = null;   // reload the texts in the new language for this response
  // The whole stack is rebuilt: Back showed Gmail's saved home card in the old language (clicked 25 Dec 2026).
  return response_().setNotification(CardService.newNotification().setText(ui(t('saved'))))
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(onHomepage()).pushCard(buildSettingsCard())).build();
}

function onUploadNowFromSettings() {
  const r = flushOutbox({ maxMs: 25000 });
  return noteAndUpdate(uploadResultText_(r), buildSettingsCard());
}
function onToggleDailyScan() {
  let msg;
  try {
    if (UP.getProperty('scanOff')) { UP.deleteProperty('scanOff'); msg = t('settings.scanTurnedOn'); }
    else { UP.setProperty('scanOff', '1'); msg = t('settings.checksOff'); }
    installScanTrigger(); UP.setProperty('syncTriggerSet', new Date().toISOString());   // it keeps running either way
  } catch (err) { msg = t('settings.bgError', String(err.message || err)); }
  return noteAndUpdate(msg, buildSettingsCard());
}
/** Weekly reminder email on/off. Turning it off forgets `needsSince`, so turning it back on starts a fresh week. */
function onToggleReminder() {
  let msg;
  try {
    if (UP.getProperty('remindOff')) { UP.deleteProperty('remindOff'); msg = t('settings.remindTurnedOn'); }
    else { UP.setProperty('remindOff', '1'); UP.deleteProperty('needsSince'); msg = t('settings.remindTurnedOff'); }
  } catch (err) { msg = t('settings.bgError', String(err.message || err)); }
  return noteAndUpdate(msg, buildSettingsCard());
}

/** Campaign emails on/off (nudges and group messages); the rows on the home card stay either way. */
function onToggleCampMail() {
  let msg;
  try {
    if (UP.getProperty('campMailOff')) { UP.deleteProperty('campMailOff'); msg = t('settings.campMailTurnedOn'); }
    else { UP.setProperty('campMailOff', '1'); msg = t('settings.campMailTurnedOff'); }
  } catch (err) { msg = t('settings.bgError', String(err.message || err)); }
  return noteAndUpdate(msg, buildSettingsCard());
}

function onSaveSettings(e) {
  const props = PropertiesService.getScriptProperties();
  const name = formValue(e, 'senderName').trim();
  if (name) props.setProperty('SENDER_NAME', name); else props.deleteProperty('SENDER_NAME');
  return noteAndUpdate(t('saved'), buildSettingsCard());
}

// ======================= OPTIONAL PROFILE =======================
// Lets the analysis compare groups (e.g. residents vs seniors). Every field is a pick-list with "prefer not to say"; nothing is required.
// Saved as a dated kind=profile event (latest one per member wins), plus a local copy so the form can show what was chosen.
function getProfile_() { try { return JSON.parse(UP.getProperty('profile') || 'null'); } catch (e) { return null; } }
function onDismissProfile() { UP.setProperty('profileAsked', new Date().toISOString()); return updateTo(onHomepage()); }
/**
 * The profile questions (redesign): career stage FIRST, as a one-tap radio list (the answer the junior/senior comparison needs), then the
 * other three as dropdowns under "More, if you like". Used by the welcome (step 2) and by the profile card.
 */
function addProfileFields_(builder, section) {
  const opts = ReplyTrackingLib.getProfileOptions();   // { stage: [...], specialty: [...], hospitalType: [...], imaRole: [...] }
  const prof = getProfile_() || {};
  section.addWidget(para('<i>' + t('profile.why') + '</i>'));
  const stage = CardService.newSelectionInput().setType(CardService.SelectionInputType.RADIO_BUTTON).setFieldName('stage').setTitle(ui(t('profile.f.stage')));
  const order = opts.stage.filter(v => v !== 'na').concat(['na']);   // "I'd rather not say" last
  order.forEach(v => stage.addItem(t('profile.stage.' + v), v, v === (prof.stage || 'na')));
  section.addWidget(stage);
  builder.addSection(section);
  const more = CardService.newCardSection().setHeader(ui(t('about.more')));
  Object.keys(opts).filter(f => f !== 'stage').forEach(field => {
    const dd = CardService.newSelectionInput().setType(CardService.SelectionInputType.DROPDOWN).setFieldName(field).setTitle(ui(t('profile.f.' + field)));
    const cur = prof[field] || 'na';
    opts[field].forEach(v => dd.addItem(t('profile.' + field + '.' + v), v, v === cur));
    more.addWidget(dd);
  });
  builder.addSection(more);
}
/** Saves the profile form as a dated kind=profile event (plus a local copy). Nothing is sent when every answer is "na" and none was saved before. */
function saveProfileFromForm_(e) {
  const opts = ReplyTrackingLib.getProfileOptions();
  const prof = {};
  Object.keys(opts).forEach(field => { const v = formValue(e, field); prof[field] = opts[field].indexOf(v) !== -1 ? v : 'na'; });
  UP.setProperty('profileAsked', new Date().toISOString());
  if (!getProfile_() && Object.keys(prof).every(k => prof[k] === 'na')) return false;
  enqueueEvent(ReplyTrackingLib.buildProfileEvent(myEmail(), prof));
  UP.setProperty('profile', JSON.stringify(Object.assign({ at: new Date().toISOString() }, prof)));
  return true;
}
function onProfileCard(e) {
  const from = (e && e.parameters && e.parameters.from) || 'fin';
  const builder = CardService.newCardBuilder();
  builder.setHeader(header(t('profile.header')));
  addProfileFields_(builder, CardService.newCardSection());
  footer_(builder, button(t('btn.save'), 'onSaveProfile', { from: from }));
  return pushTo(builder.build());
}
function onSaveProfile(e) {
  try {
    saveProfileFromForm_(e);
    const back = e.parameters && e.parameters.from === 'settings' ? buildSettingsCard() : buildFinishedCard();
    return response_().setNotification(CardService.newNotification().setText(ui(t('profile.saved'))))
      .setNavigation(CardService.newNavigation().popCard().updateCard(back)).build();
  } catch (err) { return note(String(err.message || err)); }
}
// ---- "Test Gemini": runs the real prompts on synthetic cases and shows what the model answered ----
const AI_TEST_UPLOADS_RESULTS = DEV_TOOLS;   // development only: also queue the results as kind=test rows so the maintainers can read them in the log
function onAiSelfTest(e) {
  if (!DEV_TOOLS) return note('Not available.');
  try {
    const key = myApiKey();
    if (!key) return note('Add a Gemini key in Settings first.');
    const round = (e && e.parameters && e.parameters.round) ? parseInt(e.parameters.round, 10) : 1;
    const r = cfgLib_().selfTestAI(key, cfgLib_().getRubric(), round);
    r.round = round;
    if (AI_TEST_UPLOADS_RESULTS) {
      const me = myEmail();
      enqueueEvent(ReplyTrackingLib.buildAiTestEvent(me, 'r' + round + '_summary', JSON.stringify({ model: r.model, tier: r.tier, trace: r.trace, candidates: r.candidates, tokens: r.tokens, calls: r.calls, ms: r.ms, format: r.format, rubricChars: r.rubricChars, rubricStart: r.rubricStart, error: r.error, aiStatus: r.aiStatus })));
      r.items.forEach(c => enqueueEvent(ReplyTrackingLib.buildAiTestEvent(me, 'r' + round + '_' + c.ref, JSON.stringify(c))));
      r.refine.forEach(c => enqueueEvent(ReplyTrackingLib.buildAiTestEvent(me, 'r' + round + '_' + c.id, JSON.stringify(c))));
    }
    return round === 1 ? pushTo(buildAiTestCard(r)) : updateTo(buildAiTestCard(r));
  } catch (err) { return pushTo(buildErrorCard(err)); }
}
function buildAiTestCard(r) {
  const builder = CardService.newCardBuilder();
  builder.setHeader(CardService.newCardHeader().setTitle('Gemini check, round ' + r.round).setSubtitle(String(r.model || 'no model answered') + (r.tier ? ' (' + r.tier + ' tier)' : '')));
  const section = CardService.newCardSection();
  const firm = r.items.filter(c => !c.borderline), soft = r.items.filter(c => c.borderline);
  if (r.error) section.addWidget(para('<b>Error:</b> ' + esc(r.error.message)));
  if ((r.trace || []).length) section.addWidget(para('<b>Attempts:</b> ' + esc(r.trace.join('; '))));
  section.addWidget(para('<b>As expected:</b> ' + firm.filter(c => c.ok).length + ' of ' + firm.length + ' clear cases, ' + soft.filter(c => c.ok).length + ' of ' + soft.length + ' borderline<br><b>Requests used:</b> ' + r.calls + '<br><b>Prompt tokens:</b> ' + (r.tokens === null ? '?' : r.tokens) + '<br><b>Time:</b> ' + Math.round(r.ms / 100) / 10 + ' s<br><b>Rubric:</b> ' + r.rubricChars + ' characters'));
  section.addWidget(para(r.items.map(c => (c.ok ? '✓ ' : '✗ ') + esc(c.id) + ': expected ' + esc(c.expected) + (c.ok ? '' : ', got ' + esc(String(c.got)))).join('<br>')));
  section.addWidget(para(Object.keys(r.format).map(k => esc(k) + ': lost lines ' + r.format[k].lostLines + ', chars ' + esc(r.format[k].chars) + (r.format[k].keptReplyBelowQuote !== undefined ? ', kept reply below quote ' + r.format[k].keptReplyBelowQuote + ', dropped quoted copy ' + r.format[k].droppedQuotedCopy : '')).join('<br>')));
  if (r.refine.length) section.addWidget(para(r.refine.map(c => c.error ? esc(c.id) + ': ERROR ' + esc(c.error) : esc(c.id) + ': ' + c.words + ' words' + (c.keeps ? '' : ', lost a required detail') + (c.mentionsRole ? ', MENTIONS ROLE' : '') + (c.addedSignoff ? ', ADDED A SIGN-OFF' : '') + ((c.warnings || []).length ? ', warnings: ' + esc(c.warnings.join(',')) : '')).join('<br>')));
  if (AI_TEST_UPLOADS_RESULTS) section.addWidget(para('<i>Results were also queued for upload (development build). Press Upload now.</i>'));
  if (r.round === 1) section.addWidget(button('Run again (consistency, 1 request)', 'onAiSelfTest', { round: '2' }));
  if (r.round !== 3) section.addWidget(button('Test the rewrite (2 requests)', 'onAiSelfTest', { round: '3' }));
  if (r.round === 1 || r.round === 2) section.addWidget(button('Judge with the everyday model instead (comparison, 1 request)', 'onAiSelfTest', { round: '4' }));
  section.addWidget(button('Upload now', 'onUploadNowFromSettings'));
  builder.addSection(section);
  return builder.build();
}
function onRemoveGeminiKey() {
  PropertiesService.getScriptProperties().deleteProperty('GEMINI_API_KEY');
  return response_().setNotification(CardService.newNotification().setText(ui(t('settings.keyRemoved'))))
    .setNavigation(CardService.newNavigation().popCard().updateCard(buildSettingsCard())).build();
}

// ======================= TEST / DEBUG HELPERS =======================
// Not wired to any card — run from the Apps Script editor (function dropdown → Run).

/** RUN THIS FIRST. Verifies scopes, address detection, aliases, and that the group settings arrive from the gateway. */
function debugCheckSetup() {
  ensureConfig_({ refresh: true });
  const saved = getBlob('cfg', null);
  Logger.log(JSON.stringify(Object.assign(ReplyTrackingLib.selfCheck(), {
    settingsSource: 'gateway (config action); saved copy used when it is down',
    savedVersion: saved ? saved.version : null,
    lastConfirmed: UP.getProperty('cfgCheckedAt') ? new Date(parseInt(UP.getProperty('cfgCheckedAt'), 10)).toISOString() : null,
    lastRefresh: getConfigStatus()
  }), null, 2));
}

/** Queues one 'test' event and uploads the outbox. Logs what the gateway answered. Check the gateway's Log tab for the row. */
function debugTestGateway() {
  enqueueEvent(ReplyTrackingLib.buildTestEvent(myEmail()));
  const r = flushOutbox({ maxMs: 30000 });
  Logger.log('Upload result: ' + JSON.stringify(r) + '\nStill waiting: ' + outboxCount() + '   Rejected: ' + rejectedCount() +
    '\nIf sent is 1 the gateway accepted it: open the gateway\'s Log tab and look for the kind=test row.');
}
/** Uploads whatever is queued, right now. */
function debugFlushOutbox() { Logger.log(JSON.stringify(flushOutbox({ maxMs: 60000 }))); }
/** Prints the queued events (outbox) and the ones the gateway rejected. */
function debugShowOutbox() {
  const all = UP.getProperties();
  Logger.log('QUEUED (' + outboxCount() + '):\n' + outboxKeys().map(k => all[k]).join('\n') +
    '\nREJECTED (' + rejectedCount() + '):\n' + Object.keys(all).filter(k => k.indexOf('x_') === 0).map(k => all[k]).join('\n') +
    '\nLAST STATUS: ' + JSON.stringify(getUploadStatus()));
}
/** Throws away every queued/rejected event. Test account only. */
function debugClearOutbox() {
  Object.keys(UP.getProperties()).forEach(k => { if (k.indexOf('o_') === 0 || k.indexOf('x_') === 0) UP.deleteProperty(k); });
  UP.deleteProperty('updateRequired'); UP.deleteProperty('uploadStatus'); UP.deleteProperty('outboxN');
  Logger.log('Outbox cleared.');
}

function debugListThreadMap() { Logger.log(JSON.stringify(getThreadMap(), null, 2)); }

/** Forgets ONE thread so scan/search offers it again. NOTE: it will be re-logged (new events, same eventIds are dropped by the gateway only within ~6 h) — analysis reads the Clean tab, which dedupes on eventId. */
function debugForgetThread() {
  const threadId = 'PASTE_THREAD_ID_HERE';
  UP.deleteProperty('t_' + threadId);
  Logger.log('Forgot thread ' + threadId + '. Remaining: ' + Object.keys(getThreadMap()).length);
}

/** Wipes your ENTIRE private thread registry. Only for a test account. */
function debugResetAllThreads() {
  Object.keys(UP.getProperties()).forEach(k => { if (k.indexOf('t_') === 0) UP.deleteProperty(k); });
  UP.deleteProperty('threadMap');
  Logger.log('Thread registry cleared.');
}

/** Clears the "already logged" list on one thread so all its messages are offered again by "Check for replies". */
function debugRerunLatestReply() {
  const threadId = 'PASTE_THREAD_ID_HERE';
  const entry = getThreadMap()[threadId];
  if (!entry) { Logger.log('Thread not registered.'); return; }
  entry.done = [];
  delete entry.lastReported;
  saveThread(threadId, entry);
  Logger.log('Cleared logged-message list for ' + threadId + '. Duplicate events are possible; the Clean tab dedupes on eventId.');
}

function debugPrintSession() { Logger.log(JSON.stringify(loadSession(), null, 2)); }
function debugClearSession() { clearSession(); delBlob('flagged'); clearComposeSession(); Logger.log('Session cleared.'); }
