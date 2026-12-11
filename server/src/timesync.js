// To-dos with a time, on a calendar: every open to-do with a reminder on a ⏳
// date is also an event at that moment, in a calendar of its own (Dvarim
// to-dos), so any calendar app shows what the day holds. The files stay
// canonical, as in the to-do mirror (tasksync.js), and three things are read
// back: an event dragged to another time moves the reminder with it, an event
// deleted takes the time off the to-do (it keeps its day), and a timed event
// made in that calendar becomes a to-do with that reminder. Anything else
// changed over there is put back as Dvarim has it.
//
// State lives in <root>/.dvarim/vevent.json: { to-do id: { href, etag, key, at, uid? } },
// `at` being the start last written, as iCalendar's UTC time.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NotFound } from '../../engine/src/errors.js';
import { parseVevents, unescapeText, unfold, parseProp } from './ical.js';
import { localZone, wallToUtc } from './tz.js';
import { alarmAt, esc, fold, publishable } from './vtodo.js';

export const TIMES_COLLECTION = 'dvarim-times';
export const TIMES_DISPLAY = 'Dvarim to-dos';
export const TIMES_COLOR = '#668250';
export const PRODID = '-//Dvarim//Times//EN';
const LENGTH = 15 * 60000;

const hash = (text) => createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16);
const stampOf = (ms) => new Date(ms).toISOString().replace(/[-:]/gu, '').replace(/\.\d+/u, '');
const msOf = (at) => Date.UTC(+at.slice(0, 4), +at.slice(4, 6) - 1, +at.slice(6, 8), +at.slice(9, 11), +at.slice(11, 13), +at.slice(13, 15));
const short = (s) => [...(s || '')].slice(0, 40).join('');
// one spelling for an item: a server lists paths (/me/dvarim-times/x.ics), the collection is a URL
const pathOf = (href) => href.replace(/^https?:\/\/[^/]+/u, '');

/** One VCALENDAR holding the to-do's event: `at` (UTC) for a quarter of an
 *  hour, free time, no alarm (the reminder already rings). */
export function toVevent(todo, at, { uid = null, now = new Date() } = {}) {
  const L = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'BEGIN:VEVENT',
    `UID:${uid || `${todo.id}-time@dvarim`}`, `DTSTAMP:${stampOf(now.getTime())}`,
    `DTSTART:${at}`, `DTEND:${stampOf(msOf(at) + LENGTH)}`, `SUMMARY:${esc(todo.title || '')}`,
  ];
  if (todo.notes) L.push(`DESCRIPTION:${esc(todo.notes)}`);
  L.push('TRANSP:TRANSPARENT', `X-DVARIM-TODO:${todo.id}`, 'END:VEVENT', 'END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

/** An event as it is over there: its start, as `at` and as the to-do's day
 *  and HH:MM in `tz`; null when there is none to read. */
export function readEvent(text, tz) {
  const ev = parseVevents(text, tz)[0];
  if (!ev) return null;
  let notes = '';
  for (const line of unfold(text)) {
    const p = parseProp(line);
    if (p && p[0] === 'DESCRIPTION') { notes = unescapeText(p[2]); break; }
  }
  // whose event it is, if Dvarim wrote it: said twice, in case an app drops its own fields
  const own = /^X-DVARIM-TODO:(.+)$/mu.exec(unfold(text).join('\n'));
  const fromUid = /^(.+)-time@dvarim$/u.exec(ev.uid || '');
  const out = { uid: ev.uid, todo: own ? own[1].trim() : fromUid ? fromUid[1] : null, title: ev.summary.trim(), notes, allDay: ev.start.date, repeats: !!ev.rrule || ev.recurrenceId !== null };
  if (ev.start.date) return out;
  const wallIso = new Date(ev.start.ms).toISOString();
  return { ...out, at: stampOf(wallToUtc(ev.start.ms, tz)), when: wallIso.slice(0, 10), reminder: wallIso.slice(11, 16) };
}

const clock = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return { time: `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`,
    stamp: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` };
};

export class TimeSync {
  /**
   * @param {import('../../engine/src/store.js').Store} store
   * @param {import('./caldav.js').CalDAV} client
   * @param {{tz?: string, adoptNew?: boolean, root?: string}} [opts]
   */
  constructor(store, client, opts = {}) {
    this.store = store;
    this.client = client;
    this.tz = opts.tz || localZone();
    this.adoptNew = opts.adoptNew ?? true;
    this.root = opts.root || store.storage.root;
    this.collection = null;
    this.log = [];
    this.lastRun = null;
    this.lastError = null;
    this._chain = Promise.resolve();
  }

  _statePath() { return join(this.root, '.dvarim', 'vevent.json'); }

  _loadState() {
    try { return JSON.parse(readFileSync(this._statePath(), 'utf8')); } catch { return {}; }
  }

  _saveState(state) {
    const p = this._statePath();
    mkdirSync(dirname(p), { recursive: true });
    const tmp = p.replace(/\.json$/u, '.tmp');
    writeFileSync(tmp, JSON.stringify(state, null, 1), 'utf8');
    renameSync(tmp, p);
  }

  _note(line) {
    this.log.push(`${clock().time} ${line}`);
    if (this.log.length > 200) this.log.splice(0, this.log.length - 200);
  }

  status() {
    return { enabled: true, collection: this.collection, lastRun: this.lastRun, lastError: this.lastError, log: this.log.slice(-30) };
  }

  /** One cycle; never two at once. */
  sync() {
    const run = this._chain.then(async () => {
      try {
        return await this._sync();
      } catch (e) {
        this.lastError = e && e.message ? e.message : String(e);
        this.collection = null;                            // made again next time, if it was deleted
        this._note(`failed: ${this.lastError}`);
        return { ok: false, error: this.lastError };
      } finally {
        await this.store.flush();
      }
    });
    this._chain = run.catch(() => {});
    return run;
  }

  _ours(tid) {
    try {
      const [f, , t] = this.store.getTodo(tid);
      return this.store.todoJson(t, f);
    } catch (e) {
      if (e instanceof NotFound) return null;
      throw e;
    }
  }

  async _sync() {
    const s = this.store, tz = this.tz;
    if (this.collection === null) this.collection = await this.client.ensureCollection(TIMES_COLLECTION, TIMES_DISPLAY, 'VEVENT', TIMES_COLOR);
    const state = this._loadState();
    const byHref = {};
    for (const [k, v] of Object.entries(state)) if (v && v.href) byHref[v.href] = k;
    const remote = {};
    for (const [href, etag] of Object.entries(await this.client.listEtags(this.collection))) remote[pathOf(href)] = etag;
    const counts = { moved: 0, cleared: 0, adopted: 0, pushed: 0, pruned: 0 };

    // the calendar gone as a whole (deleted, a new server) is not every event
    // deleted by hand: nothing is taken from it, and it is written again
    if (Object.keys(remote).length === 0 && Object.values(state).filter((r) => r.href).length > 1) {
      for (const k of Object.keys(state)) delete state[k];
      this._note('the calendar came back empty: writing it again');
    }

    // ---- read back: moved, or made, over there
    for (const [href, etag] of Object.entries(remote)) {
      const tid = byHref[href];
      const rec = tid ? state[tid] : null;
      if (rec && rec.etag === etag) continue;
      let ev;
      try {
        ev = readEvent(await this.client.getText(href), tz);
      } catch (e) {
        this._note(`could not read ${href}: ${e && e.message ? e.message : e}`);
        continue;
      }
      if (!rec && ev && ev.todo) {
        // written by Dvarim and not in the state (lost, or from before it): that
        // to-do's again, written over by the push, or taken off by the prune
        if (state[ev.todo] && state[ev.todo].href && state[ev.todo].href !== href) {
          await this.client.delete(href).catch(() => {});  // a second copy
          continue;
        }
        state[ev.todo] = { href, etag, ...(ev.uid && ev.uid !== `${ev.todo}-time@dvarim` ? { uid: ev.uid } : {}) };
        byHref[href] = ev.todo;
        continue;
      }
      if (!rec) {
        // a timed, one-off event made in this calendar: a to-do with that reminder,
        // and from now on the event is that to-do's (written over by the push)
        if (!this.adoptNew || !ev || !ev.at || ev.repeats || !ev.title) continue;
        const made = s.createTodo({ title: ev.title, notes: ev.notes, when: ev.when, reminder: ev.reminder });
        state[made.id] = { href, etag, ...(ev.uid ? { uid: ev.uid } : {}) };
        byHref[href] = made.id;
        counts.adopted += 1;
        this._note(`made a to-do from the calendar: ${short(ev.title)}`);
        continue;
      }
      rec.etag = etag;
      delete rec.key;                                      // whatever else changed there is put back
      const ours = this._ours(tid);
      if (!ours || !ev || !ev.at || ev.at === rec.at) continue;
      if (ours.status !== 'open' || alarmAt(ours, tz) !== rec.at) continue;   // moved here too: here wins
      s.updateTodo(tid, { when: ev.when, reminder: ev.reminder });
      counts.moved += 1;
      this._note(`moved to ${ev.when} ${ev.reminder} from the calendar: ${short(ours.title)}`);
    }

    // ---- deleted over there: the to-do keeps its day and loses its time
    for (const [tid, rec] of Object.entries(state)) {
      if (!rec.href || rec.href in remote) continue;
      const ours = this._ours(tid);
      if (ours && ours.status === 'open' && rec.at && alarmAt(ours, tz) === rec.at) {
        s.updateTodo(tid, { reminder: null });
        counts.cleared += 1;
        this._note(`time taken off in the calendar: ${short(ours.title)}`);
      }
      delete state[tid];
    }

    // ---- push
    const wanted = new Map();
    for (const [f, t] of s.openTodos()) {
      const j = s.todoJson(t, f);
      const at = alarmAt(j, tz);
      if (at && publishable(j)) wanted.set(j.id, [j, at]);
    }
    for (const [tid, [todo, at]] of wanted) {
      const key = hash(JSON.stringify([todo.title || '', todo.notes || '', at]));
      const rec = state[tid] || {};
      if (rec.key === key && rec.href) continue;
      const href = rec.href || pathOf(`${this.collection}${tid}.ics`);
      let etag;
      try {
        etag = await this.client.putIcs(href, toVevent(todo, at, { uid: rec.uid }));
      } catch (e) {
        this._note(`could not write ${short(todo.title)}: ${e && e.message ? e.message : e}`);
        continue;
      }
      state[tid] = { href, etag: etag || '', key, at, ...(rec.uid ? { uid: rec.uid } : {}) };
      counts.pushed += 1;
    }

    // ---- prune: done, deleted, or no longer at a time
    for (const tid of Object.keys(state).filter((k) => !wanted.has(k))) {
      try {
        await this.client.delete(state[tid].href);
        counts.pruned += 1;
      } catch (e) {
        this._note(`could not remove ${state[tid].href}: ${e && e.message ? e.message : e}`);
        continue;
      }
      delete state[tid];
    }

    this._saveState(state);
    this.lastRun = clock().stamp;
    this.lastError = null;
    const moved = Object.entries(counts).filter(([, v]) => v);
    if (moved.length) this._note('cycle: ' + moved.map(([k, v]) => `${v} ${k}`).join(', '));
    return { ok: true, ...counts, tracked: Object.keys(state).length };
  }
}
