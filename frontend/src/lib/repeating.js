// The Repeating list in groups, by how often: every day, every week, every
// month, every year, and the ones counted from the last time they were done.
// The engine's answer (GET /api/lists/repeating) is one run sorted by the next
// date; it stays that, so the answers recorded from the Python still hold, and
// each app sorts it into groups the same way (mac/Native/AppModel.swift too).
// By its path rather than '@engine', so the tests can load it in plain Node.
import { parseRule } from '../../../engine/src/repeat.js';

export const REPEAT_GROUPS = [
  ['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly'], ['year', 'Yearly'],
  ['done', 'After Completion'], ['other', 'Other']
];

/** The group a rule belongs in: its period, or 'done' for "… when done". */
export function repeatGroup(text) {
  try {
    const r = parseRule(text);
    return r.whenDone ? 'done' : r.freq;
  } catch {
    return 'other';                    // a rule written by hand that cannot be read
  }
}

/** [{id, name, items, projects}] in REPEAT_GROUPS order, empty groups left out.
 *  Each keeps the order it came in: by the next date, then the title. */
export function repeatGroups(items, projects = []) {
  const by = new Map(REPEAT_GROUPS.map(([id, name]) => [id, { id, name, items: [], projects: [] }]));
  for (const t of items) by.get(repeatGroup(t.repeat)).items.push(t);
  for (const p of projects) by.get(repeatGroup(p.repeat)).projects.push(p);
  return [...by.values()].filter((g) => g.items.length || g.projects.length);
}
