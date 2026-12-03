// The Repeating list's groups (lib/repeating.js): by how often, the rules
// counted from the last time apart, and what cannot be read kept, not lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatGroup, repeatGroups } from '../src/lib/repeating.js';

test('each rule goes in the group of how often it comes', () => {
  const cases = {
    'every day': 'day', 'every 3 days': 'day', 'every week': 'week', 'every 2 weeks on Monday, Thursday': 'week',
    'every weekday': 'week', 'every Sunday': 'week', 'every Mon and Wed': 'week', 'every month on the last Friday': 'month',
    'every year on January 5th': 'year', 'every 3 days when done': 'done', 'every week when done until 2027-01-01': 'done',
    'every day for 12 times': 'day', 'whenever': 'other', 'every blue moon': 'other'
  };
  for (const [rule, group] of Object.entries(cases)) assert.equal(repeatGroup(rule), group, rule);
});

test('the groups come in their order, empty ones left out, each in the order it was given', () => {
  const t = (id, repeat) => ({ id, title: id, repeat });
  const items = [t('a', 'every week'), t('b', 'every day'), t('c', 'every 2 days when done'), t('d', 'every day'), t('e', 'odd')];
  const projects = [{ id: 'p', name: 'p', repeat: 'every month' }];
  const g = repeatGroups(items, projects);
  assert.deepEqual(g.map((x) => [x.name, x.items.map((i) => i.id), x.projects.map((p) => p.id)]), [
    ['Daily', ['b', 'd'], []], ['Weekly', ['a'], []], ['Monthly', [], ['p']], ['After Completion', ['c'], []], ['Other', ['e'], []]
  ]);
  assert.deepEqual(repeatGroups([], []), []);
});
