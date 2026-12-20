// List model tests.  Run: node --test tests/
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../ui/model.js');

let n = 0;
const it = (level, text, done = false, tags = []) => ({ id: 'x' + n++, level, text, done, tags });
const shape = (items) => items.map((i) => [i.level, i.text]);

test('Enter splits at the caret and keeps sub-points with their parent', () => {
  const items = [it(0, 'Schedule team review')];
  const r = M.split(items, items[0].id, 9, 9);
  assert.deepEqual(shape(r.items), [[0, 'Schedule '], [0, 'team review']]);
  assert.equal(r.focus.id, r.items[1].id);
  assert.deepEqual(shape(items), [[0, 'Schedule team review']], 'input untouched');

  const parent = [it(0, 'Release doc'), it(1, 'run tests')];
  const r2 = M.split(parent, parent[0].id, 11, 11);
  assert.deepEqual(shape(r2.items), [[0, 'Release doc'], [1, ''], [1, 'run tests']]);
});

test('Enter at the start of a line opens an empty line above', () => {
  const items = [it(0, 'Task', true, ['urgent'])];
  const r = M.split(items, items[0].id, 0, 0);
  assert.deepEqual(shape(r.items), [[0, ''], [0, 'Task']]);
  assert.equal(r.items[1].done, true, 'the line keeps its state');
  assert.equal(r.focus.id, items[0].id);
});

test('Tab and Shift+Tab move the item with its sub-points', () => {
  const items = [it(0, 'A'), it(0, 'B'), it(1, 'b1'), it(0, 'C')];
  assert.equal(M.indent(items, items[0].id), null, 'first line cannot indent');
  const indented = M.indent(items, items[1].id);
  assert.deepEqual(shape(indented), [[0, 'A'], [1, 'B'], [2, 'b1'], [0, 'C']]);
  assert.equal(M.indent(indented, indented[1].id), null, 'cannot skip a level');
  assert.deepEqual(shape(M.outdent(indented, indented[1].id)), shape(items));
  assert.equal(M.outdent(items, items[0].id), null);
});

test('indent stops at the deepest level', () => {
  const items = [0, 1, 2, 3, 4].map((l) => it(l, 'l' + l)).concat(it(4, 'deep'));
  assert.equal(M.indent(items, items[5].id), null);
});

test('Backspace merge and Delete merge', () => {
  const items = [it(0, 'Schedule '), it(0, 'team review')];
  const up = M.mergeUp(items, items[1].id);
  assert.deepEqual(shape(up.items), [[0, 'Schedule team review']]);
  assert.deepEqual(up.focus, { id: items[0].id, offset: 9 });

  const blankAbove = [it(0, ''), it(0, 'Reports', false, ['dropped'])];
  const r = M.mergeUp(blankAbove, blankAbove[1].id);
  assert.deepEqual(r.items[0].tags, ['dropped'], 'removing a blank line above keeps this line intact');

  const down = M.mergeDown(items, items[0].id);
  assert.deepEqual(shape(down.items), [[0, 'Schedule team review']]);
  assert.equal(M.mergeDown(items, items[1].id), null);

  const orphan = [it(0, 'A'), it(1, 'child'), it(2, 'grandchild')];
  assert.deepEqual(shape(M.mergeUp(orphan.slice(1).map((x) => ({ ...x, level: x.level - 1 })), orphan[2].id).items), [[0, 'childgrandchild']]);
});

test('checking a parent checks its sub-points; unchecking leaves them', () => {
  const items = [it(0, 'P'), it(1, 'c1'), it(2, 'g1'), it(0, 'Q')];
  const checked = M.toggleDone(items, items[0].id);
  assert.deepEqual(checked.map((i) => i.done), [true, true, true, false]);
  const unchecked = M.toggleDone(checked, items[0].id);
  assert.deepEqual(unchecked.map((i) => i.done), [false, true, true, false]);
});

test('checking the last open sub-point completes the parent, up the tree', () => {
  let items = [it(0, 'Planning task'), it(1, 'a'), it(1, 'b', true), it(2, 'b1', true), it(1, 'c', true), it(0, 'Other')];
  items = M.toggleDone(items, items[1].id);
  assert.deepEqual(items.map((i) => i.done), [true, true, true, true, true, false]);

  const nested = [it(0, 'G'), it(1, 'P'), it(2, 'x'), it(2, 'y', true)];
  assert.deepEqual(M.toggleDone(nested, nested[2].id).map((i) => i.done), [true, true, true, true]);
});

test('unchecking a sub-point reopens its parents', () => {
  const items = [it(0, 'G', true), it(1, 'P', true), it(2, 'x', true), it(2, 'y', true), it(1, 'Q', true)];
  assert.deepEqual(M.toggleDone(items, items[3].id).map((i) => i.done), [false, false, true, false, true]);
});

test('dropped and blank sub-points do not hold a parent open', () => {
  let items = [it(0, 'P'), it(1, 'a', true), it(1, 'b'), it(1, '  ')];
  items = M.toggleTag(items, items[2].id, 'dropped');
  assert.equal(items[0].done, true, 'dropping the last open sub-point completes the parent');
  items = M.toggleTag(items, items[2].id, 'dropped');
  assert.equal(items[0].done, false, 'restoring it reopens the parent');
  assert.equal(M.toggleTag(items, items[2].id, 'urgent')[0].done, false, 'other tags change nothing');

  const allDropped = [it(0, 'P'), it(1, 'a', false, ['dropped'])];
  assert.equal(M.toggleDone(allDropped, allDropped[1].id)[0].done, false, 'nothing counted, parent left alone');
});

test('completeParents brings older lists in line', () => {
  const items = [it(0, 'Planning task'), it(1, 'a', true), it(1, 'b', true), it(2, 'b1', true), it(0, 'Q'), it(1, 'open')];
  assert.equal(M.completeParents(items), true);
  assert.deepEqual(items.map((i) => i.done), [true, true, true, true, false, false]);
  assert.equal(M.completeParents(items), false, 'nothing left to change');
});

test('dropped tag applies to the branch and is left out of the percentage', () => {
  let items = [it(0, 'Reports'), it(1, 'sub'), it(0, 'Done', true)];
  items = M.toggleTag(items, items[0].id, 'Dropped');
  assert.deepEqual(items[0].tags, ['dropped']);
  assert.deepEqual(M.droppedFlags(items), [true, true, false]);
  assert.deepEqual(M.stats(items), { total: 1, done: 1, open: 0, dropped: 2, percent: 100 });
  assert.deepEqual(M.toggleTag(items, items[0].id, '#dropped')[0].tags, []);
  assert.equal(M.toggleTag(items, items[0].id, '  '), null);
});

test('stats ignore blank lines and round down', () => {
  const items = [it(0, 'a', true), it(0, 'b', true), it(0, 'c'), it(0, '  ')];
  assert.deepEqual(M.stats(items), { total: 3, done: 2, open: 1, dropped: 0, percent: 66 });
  assert.equal(M.stats([]).percent, 0);
});

test('Alt+Shift+Up/Down swap siblings with their sub-points', () => {
  const items = [it(0, 'X'), it(1, 'x1'), it(0, 'Y'), it(1, 'y1'), it(0, 'Z')];
  assert.deepEqual(shape(M.moveDown(items, items[0].id)), [[0, 'Y'], [1, 'y1'], [0, 'X'], [1, 'x1'], [0, 'Z']]);
  assert.deepEqual(shape(M.moveUp(items, items[2].id)), [[0, 'Y'], [1, 'y1'], [0, 'X'], [1, 'x1'], [0, 'Z']]);
  assert.equal(M.moveUp(items, items[1].id), null, 'first child has no sibling above');
  assert.equal(M.moveDown(items, items[4].id), null);
});

test('pasting several lines makes items, reading bullets, checkboxes and indentation', () => {
  const items = [it(0, 'start  end')];
  const text = '- [ ] one\n    - [x] two\n\n* three\n1. four';
  const r = M.paste(items, items[0].id, 6, 6, text);
  assert.deepEqual(shape(r.items), [[0, 'start one'], [1, 'two'], [0, 'three'], [0, 'four end']]);
  assert.deepEqual(r.items.map((i) => i.done), [false, true, false, false]);
  assert.deepEqual(r.focus, { id: r.items[3].id, offset: 4 });
});

test('pasted line breaks at the start or end behave like Enter', () => {
  const items = [it(0, 'AB')];
  const lead = M.paste(items, items[0].id, 2, 2, '\none\ntwo');
  assert.deepEqual(shape(lead.items), [[0, 'AB'], [0, 'one'], [0, 'two']]);
  const trail = M.paste(items, items[0].id, 1, 1, 'x\n');
  assert.deepEqual(shape(trail.items), [[0, 'Ax'], [0, 'B']]);
  assert.deepEqual(trail.focus, { id: trail.items[1].id, offset: 0 });
  assert.equal(M.paste(items, items[0].id, 0, 0, 'no line break'), null);
});

test('normalizeTag', () => {
  assert.equal(M.normalizeTag('  #Follow Up '), 'follow-up');
  assert.equal(M.normalizeTag('blocked!!'), 'blocked');
  assert.equal(M.normalizeTag('x'.repeat(40)).length, 24);
});
