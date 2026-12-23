import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthGrid, addMonths, daysBetween, upcoming, localToday } from '../shared/calendar.js';
import { clusterPhrases } from '../shared/keywords.js';

test('month grids start on Monday and cover the whole month', () => {
  const feb = monthGrid(2027, 2); // 1 Feb 2027 is a Monday
  assert.equal(feb.length, 4);
  assert.equal(feb[0][0].day, '2027-02-01');
  assert.equal(feb[3][6].day, '2027-02-28');
  const dec = monthGrid(2026, 12); // 1 Dec 2026 is a Tuesday
  assert.deepEqual(dec[0][0], { day: '2026-11-30', inMonth: false });
  assert.deepEqual(dec[0][1], { day: '2026-12-01', inMonth: true });
  assert.ok(dec.every((w) => w.length === 7));
  assert.equal(dec.flat().filter((d) => d.inMonth).length, 31);
});

test('month steps and day differences cross year boundaries', () => {
  assert.deepEqual(addMonths(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(addMonths(2027, 1, -1), { year: 2026, month: 12 });
  assert.equal(daysBetween('2026-12-30', '2027-01-02'), 3);
  assert.equal(daysBetween('2027-01-02', '2026-12-30'), -3);
  assert.match(localToday(new Date(2027, 0, 5, 23, 30)), /^2027-01-05$/);
});

test('coming up lists overdue and soon-due projects that are not exported yet', () => {
  const p = (title, plannedFor, stage = 'brief') => ({ title, plannedFor, stage });
  const list = upcoming([p('Late', '2026-12-20'), p('Soon', '2026-12-25', 'packaging'), p('Far', '2027-03-01'), p('Done', '2026-12-24', 'exported'), p('No date', null)], '2026-12-23');
  assert.deepEqual(list.map((x) => [x.project.title, x.days]), [['Late', -3], ['Soon', 2]]);
});

test('keyword phrasings are grouped by intent, then by what they add to the topic', () => {
  const groups = clusterPhrases('budget microphone', [
    'budget microphone for podcasting', 'budget microphone for podcast beginners', 'best budget microphone', 'budget microphone vs condenser',
    'how to set up a budget microphone', 'budget microphone not working', 'budget microphone for streaming', 'budget microphone for streaming setup',
    'budget microphone usb', 'Best Budget Microphone'
  ]);
  const by = Object.fromEntries(groups.map((g) => [g.label, g.phrases]));
  assert.deepEqual(by['Comparisons'], ['budget microphone vs condenser']);
  assert.deepEqual(by['Choosing and buying'], ['best budget microphone'], 'duplicates are dropped case-insensitively');
  assert.ok(by['Learning how'].includes('how to set up a budget microphone'));
  assert.ok(by['Learning how'].includes('budget microphone for podcast beginners'));
  assert.deepEqual(by['Fixing a problem'], ['budget microphone not working']);
  assert.deepEqual(by['…stream'], ['budget microphone for streaming', 'budget microphone for streaming setup']);
  assert.deepEqual(by['Other phrasings'].sort(), ['budget microphone for podcasting', 'budget microphone usb']);
});
