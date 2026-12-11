// To-dos with a time, on a calendar (src/timesync.js): written at their time,
// dragged and deleted over there, made there, and never shown back as events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Day } from '../../engine/src/day.js';
import { Store } from '../../engine/src/store.js';
import { NodeStorage } from '../../engine/src/storage-node.js';
import { TimeSync, TIMES_COLLECTION, readEvent } from '../src/timesync.js';
import { CalDAV, calendarServices } from '../src/caldav.js';

const TODAY = '2026-09-19';
const PHX = 'America/Phoenix';                     // UTC−7 all year: 15:00 there is 22:00Z
const HOME = `/dav/${TIMES_COLLECTION}/`;

/** The stand-in: a collection in a map, etags that change on every write. As
 *  Radicale does, the collection is a URL and its items are listed by path. */
const P = (href) => href.replace('http://cal.test', '');
class FakeCal {
  constructor() { this.items = new Map(); this.etags = new Map(); this.n = 0; this.made = null; }
  async ensureCollection(name, display, component, color) { this.made = [name, display, component, color]; return `http://cal.test/dav/${name}/`; }
  async listEtags() { return Object.fromEntries(this.etags); }
  async getText(href) { return this.items.get(P(href)); }
  async putIcs(href, body) { this.n += 1; this.items.set(P(href), body); this.etags.set(P(href), `e${this.n}`); return `e${this.n}`; }
  async delete(href) { this.items.delete(P(href)); this.etags.delete(P(href)); }
  /** a change made in a calendar app */
  edit(href, fn) { this.n += 1; this.items.set(href, fn(this.items.get(href))); this.etags.set(href, `x${this.n}`); }
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dv-times-'));
  const store = await Store.open(new NodeStorage(root), { today: () => Day.fromISO(TODAY) });
  await store.flush();
  const cal = new FakeCal();
  return { root, store, cal, sync: new TimeSync(store, cal, { root, tz: PHX }) };
}
const todo = (store, id) => { const [f, , t] = store.getTodo(id); return store.todoJson(t, f); };
const eventOf = (cal, id) => cal.items.get(`${HOME}${id}.ics`);
/** a start as Apple's Calendar writes one: the wall time in its zone */
const startAt = (day, hhmm) => (text) => text
  .replace(/^DTSTART:.*$/mu, `DTSTART;TZID=${PHX}:${day.replace(/-/gu, '')}T${hhmm.replace(':', '')}00`)
  .replace(/^DTEND:.*\r\n/mu, '');

test('a to-do with a reminder is an event at its time; one with no time is not, and a done one goes', async () => {
  const { root, store, cal, sync } = await setup();
  const call = store.createTodo({ title: 'Call the bank', when: TODAY, reminder: '15:00', notes: 'Ask about the fee' });
  const plain = store.createTodo({ title: 'Just today', when: TODAY });
  const noDay = store.createTodo({ title: 'No day yet', reminder: '08:00' });
  const parked = store.createTodo({ title: 'Parked', when: TODAY, reminder: '09:00', someday: true });
  let r = await sync.sync();
  assert.equal(r.pushed, 1);
  assert.deepEqual(cal.made, [TIMES_COLLECTION, 'Dvarim to-dos', 'VEVENT', '#668250']);
  const ics = eventOf(cal, call.id);
  for (const line of ['DTSTART:20260919T220000Z', 'DTEND:20260919T221500Z', 'SUMMARY:Call the bank', 'DESCRIPTION:Ask about the fee',
    'TRANSP:TRANSPARENT', `UID:${call.id}-time@dvarim`]) assert.ok(ics.includes(line + '\r\n'), line);
  assert.ok(!ics.includes('VALARM'), 'the reminder already rings: no second alarm');
  for (const t of [plain, noDay, parked]) assert.equal(eventOf(cal, t.id), undefined);
  r = await sync.sync();
  assert.equal(r.pushed, 0, 'nothing moved, nothing written');

  store.updateTodo(call.id, { title: 'Call the bank back' });
  r = await sync.sync();
  assert.equal(r.pushed, 1);
  assert.ok(eventOf(cal, call.id).includes('SUMMARY:Call the bank back'));
  store.completeTodo(call.id);
  r = await sync.sync();
  assert.equal(r.pruned, 1);
  assert.equal(cal.items.size, 0);
  rmSync(root, { recursive: true, force: true });
});

test('an event dragged to another time moves the reminder; anything else changed there is put back', async () => {
  const { root, store, cal, sync } = await setup();
  const call = store.createTodo({ title: 'Call the bank', when: TODAY, reminder: '15:00' });
  await sync.sync();
  cal.edit(`${HOME}${call.id}.ics`, (x) => startAt('2026-09-20', '16:30')(x).replace('SUMMARY:Call the bank', 'SUMMARY:Renamed in Calendar'));
  const r = await sync.sync();
  await store.flush();
  assert.equal(r.moved, 1);
  const t = todo(store, call.id);
  assert.equal(t.when, '2026-09-20');
  assert.equal(t.reminder, '16:30');
  assert.equal(t.title, 'Call the bank', 'only the time is read back');
  const ics = eventOf(cal, call.id);
  assert.ok(ics.includes('DTSTART:20260920T233000Z\r\n') && ics.includes('SUMMARY:Call the bank\r\n'), 'written again as Dvarim has it');
  assert.equal((await sync.sync()).pushed, 0);
  rmSync(root, { recursive: true, force: true });
});

test('moved in Dvarim and dragged in the calendar in the same round: Dvarim wins', async () => {
  const { root, store, cal, sync } = await setup();
  const call = store.createTodo({ title: 'Call the bank', when: TODAY, reminder: '15:00' });
  await sync.sync();
  store.updateTodo(call.id, { reminder: '10:00' });
  cal.edit(`${HOME}${call.id}.ics`, startAt('2026-09-20', '16:30'));
  await sync.sync();
  await store.flush();
  assert.equal(todo(store, call.id).reminder, '10:00');
  assert.equal(todo(store, call.id).when, TODAY);
  assert.ok(eventOf(cal, call.id).includes('DTSTART:20260919T170000Z\r\n'));
  rmSync(root, { recursive: true, force: true });
});

test('an event deleted there takes the time off the to-do, which keeps its day', async () => {
  const { root, store, cal, sync } = await setup();
  const call = store.createTodo({ title: 'Call the bank', when: TODAY, reminder: '15:00' });
  const form = store.createTodo({ title: 'Send the form', when: TODAY, reminder: '09:30' });
  await sync.sync();
  await cal.delete(`${HOME}${call.id}.ics`);
  const r = await sync.sync();
  await store.flush();
  assert.equal(r.cleared, 1);
  assert.equal(todo(store, call.id).reminder, null);
  assert.equal(todo(store, call.id).when, TODAY);
  assert.equal(todo(store, form.id).reminder, '09:30');
  assert.equal(eventOf(cal, call.id), undefined, 'and it is not put back');
  rmSync(root, { recursive: true, force: true });
});

test('the calendar gone as a whole takes nothing: it is written again', async () => {
  const { root, store, cal, sync } = await setup();
  const a = store.createTodo({ title: 'One', when: TODAY, reminder: '15:00' });
  const b = store.createTodo({ title: 'Two', when: TODAY, reminder: '16:00' });
  await sync.sync();
  cal.items.clear();
  cal.etags.clear();
  const r = await sync.sync();
  await store.flush();
  assert.equal(r.cleared, 0);
  assert.equal(r.pushed, 2);
  assert.equal(todo(store, a.id).reminder, '15:00');
  assert.equal(todo(store, b.id).reminder, '16:00');
  rmSync(root, { recursive: true, force: true });
});

test('with its state lost, Dvarim knows its own events: nothing made twice, nothing taken off', async () => {
  const { root, store, cal, sync } = await setup();
  const a = store.createTodo({ title: 'One', when: TODAY, reminder: '15:00' });
  const b = store.createTodo({ title: 'Two', when: TODAY, reminder: '16:00' });
  await sync.sync();
  store.completeTodo(b.id);
  rmSync(join(root, '.dvarim', 'vevent.json'));
  const fresh = new TimeSync(store, cal, { root, tz: PHX });
  const r = await fresh.sync();
  await store.flush();
  assert.equal(r.adopted + r.cleared, 0);
  assert.equal([...store.openTodos()].length, 1);
  assert.equal(todo(store, a.id).reminder, '15:00');
  assert.deepEqual([...cal.items.keys()], [`${HOME}${a.id}.ics`], 'the done one taken off');
  assert.equal((await fresh.sync()).pushed, 0);
  rmSync(root, { recursive: true, force: true });
});

test('a timed event made in the calendar becomes a to-do with that reminder; all-day and repeating ones are left alone', async () => {
  const { root, store, cal, sync } = await setup();
  const ev = (uid, start, extra = '') => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Apple Inc.//macOS 27.2//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\n`
    + `DTSTAMP:20260919T120000Z\r\n${start}\r\nSUMMARY:${uid === 'A1' ? 'Pick up the suit' : 'Other'}\r\nDESCRIPTION:Ticket 44\r\n${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;
  await cal.putIcs(`${HOME}A1.ics`, ev('A1', `DTSTART;TZID=${PHX}:20260921T113000`));
  await cal.putIcs(`${HOME}B2.ics`, ev('B2', 'DTSTART;VALUE=DATE:20260921'));
  await cal.putIcs(`${HOME}C3.ics`, ev('C3', `DTSTART;TZID=${PHX}:20260921T080000`, 'RRULE:FREQ=WEEKLY\r\n'));
  const r = await sync.sync();
  await store.flush();
  assert.equal(r.adopted, 1);
  const made = [...store.openTodos()].map(([f, t]) => store.todoJson(t, f));
  assert.equal(made.length, 1);
  assert.equal(made[0].title, 'Pick up the suit');
  assert.equal(made[0].notes, 'Ticket 44');
  assert.equal(made[0].when, '2026-09-21');
  assert.equal(made[0].reminder, '11:30');
  const a1 = cal.items.get(`${HOME}A1.ics`);
  assert.ok(a1.includes('UID:A1\r\n') && a1.includes('DTSTART:20260921T183000Z\r\n'), 'the same event, now written by Dvarim');
  assert.ok(cal.items.has(`${HOME}B2.ics`) && cal.items.has(`${HOME}C3.ics`), 'the others stay as they were');
  const again = await sync.sync();
  assert.equal(again.adopted + again.pushed + again.pruned, 0);
  rmSync(root, { recursive: true, force: true });
});

test('readEvent reads a start written in UTC or in a zone the same way', () => {
  const utc = readEvent('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART:20260919T220000Z\r\nSUMMARY:A\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n', PHX);
  const zoned = readEvent(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nDTSTART;TZID=${PHX}:20260919T150000\r\nSUMMARY:A\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`, PHX);
  for (const e of [utc, zoned]) {
    assert.equal(e.at, '20260919T220000Z');
    assert.equal(e.when, '2026-09-19');
    assert.equal(e.reminder, '15:00');
  }
});

test('the calendar of to-dos is never shown back as events', async () => {
  const propfind = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
    + ['work', TIMES_COLLECTION].map((n) => `<d:response><d:href>/me/${n}/</d:href><d:propstat><d:prop><d:displayname>${n}</d:displayname>`
      + '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/>'
      + '</c:supported-calendar-component-set></d:prop></d:propstat></d:response>').join('') + '</d:multistatus>';
  const asked = [];
  const fetchFn = async (url, init) => {
    asked.push(`${init.method} ${url}`);
    const body = init.method === 'PROPFIND' ? propfind : '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>';
    return new Response(body, { status: 207 });
  };
  const { client, services } = calendarServices({ DVARIM_CALDAV_URL: 'http://cal.test/me/', TZ: PHX }, { fetchFn });
  assert.ok(client instanceof CalDAV);
  client.hidden.add(TIMES_COLLECTION);
  assert.deepEqual((await services.calendars()).calendars.map((c) => c.name), ['work']);
  await services.events('2026-09-19', '2026-09-19', null);
  assert.deepEqual(asked.filter((a) => a.startsWith('REPORT')), ['REPORT http://cal.test/me/work/']);
});
