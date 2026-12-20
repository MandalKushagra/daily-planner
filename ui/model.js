/*
 * Daily Planner: list model. Keep the rules in step with daily_planner/model.py.
 *
 * A list is a flat array of items, each with an indentation `level`. An item's
 * children are the items right after it with a greater level, the way Google
 * Docs lists work. Operations never mutate their input: they return a new
 * array, or { items, focus } when the caret should move, or null for "no change".
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Model = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_LEVEL = 4;
  const DROPPED = 'dropped';

  let counter = 0;
  function uid() {
    counter = (counter + 1) % 1296;
    return Date.now().toString(36) + counter.toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 6);
  }

  function newItem(text, level) {
    return { id: uid(), text: text || '', level: level || 0, done: false, tags: [] };
  }

  function clone(items) {
    return items.map((it) => ({ id: it.id, text: it.text, level: it.level, done: it.done, tags: it.tags.slice() }));
  }

  function indexOf(items, id) {
    for (let i = 0; i < items.length; i++) if (items[i].id === id) return i;
    return -1;
  }

  /** Index just past the last descendant of items[i]. */
  function subtreeEnd(items, i) {
    const level = items[i].level;
    let j = i + 1;
    while (j < items.length && items[j].level > level) j++;
    return j;
  }

  function hasChildren(items, i) {
    return i + 1 < items.length && items[i + 1].level > items[i].level;
  }

  /** Clamp levels so the first item is top level and no item skips a level. Mutates. */
  function normalize(items) {
    let prev = -1;
    for (const it of items) {
      it.level = Math.max(0, Math.min(it.level | 0, MAX_LEVEL, prev + 1));
      prev = it.level;
    }
    return items;
  }

  function normalizeTag(value) {
    return String(value == null ? '' : value)
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^\p{L}\p{N}_-]+/gu, '')
      .slice(0, 24)
      .replace(/^-+|-+$/g, '');
  }

  /** Per item: dropped itself, or inside a dropped branch. */
  function droppedFlags(items) {
    const flags = new Array(items.length);
    const stack = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      while (stack.length && stack[stack.length - 1].level >= it.level) stack.pop();
      const inherited = stack.length > 0 && stack[stack.length - 1].dropped;
      flags[i] = inherited || it.tags.indexOf(DROPPED) !== -1;
      stack.push({ level: it.level, dropped: flags[i] });
    }
    return flags;
  }

  /** Blank lines are ignored; dropped tasks are counted apart and leave the percentage alone. */
  function stats(items) {
    const dropped = droppedFlags(items);
    let total = 0;
    let done = 0;
    let droppedCount = 0;
    for (let i = 0; i < items.length; i++) {
      if (!items[i].text.trim()) continue;
      if (dropped[i]) {
        droppedCount++;
        continue;
      }
      total++;
      if (items[i].done) done++;
    }
    return { total, done, open: total - done, dropped: droppedCount, percent: total ? Math.floor((done * 100) / total) : 0 };
  }

  /** Enter. Splits at the selection; Enter at the very start opens a line above. */
  function split(items, id, start, end) {
    const out = clone(items);
    const i = indexOf(out, id);
    if (i < 0) return null;
    const it = out[i];
    if (start === 0 && end === 0 && it.text !== '') {
      out.splice(i, 0, newItem('', it.level));
      return { items: out, focus: { id: it.id, offset: 0 } };
    }
    const tail = it.text.slice(end);
    it.text = it.text.slice(0, start);
    // On a line that has sub-points, the new line becomes the first sub-point, so the
    // existing sub-points stay with their parent.
    const level = hasChildren(out, i) ? it.level + 1 : it.level;
    const created = newItem(tail, Math.min(level, MAX_LEVEL));
    out.splice(i + 1, 0, created);
    return { items: out, focus: { id: created.id, offset: 0 } };
  }

  /** Tab. Moves the item and its sub-points one level in. */
  function indent(items, id) {
    const i = indexOf(items, id);
    if (i <= 0 || items[i].level > items[i - 1].level) return null;
    const end = subtreeEnd(items, i);
    for (let k = i; k < end; k++) if (items[k].level + 1 > MAX_LEVEL) return null;
    const out = clone(items);
    for (let k = i; k < end; k++) out[k].level += 1;
    return out;
  }

  /** Shift+Tab. Moves the item and its sub-points one level out. */
  function outdent(items, id) {
    const i = indexOf(items, id);
    if (i < 0 || items[i].level === 0) return null;
    const end = subtreeEnd(items, i);
    const out = clone(items);
    for (let k = i; k < end; k++) out[k].level -= 1;
    return out;
  }

  /** Backspace at the start of a top-level line: join it onto the line above. */
  function mergeUp(items, id) {
    const i = indexOf(items, id);
    if (i <= 0) return null;
    const out = clone(items);
    const prev = out[i - 1];
    const cur = out[i];
    if (prev.text === '') {
      out.splice(i - 1, 1);
      return { items: normalize(out), focus: { id: cur.id, offset: 0 } };
    }
    const offset = prev.text.length;
    prev.text += cur.text;
    out.splice(i, 1);
    return { items: normalize(out), focus: { id: prev.id, offset } };
  }

  /** Delete at the end of a line: pull the next line up into it. */
  function mergeDown(items, id) {
    const i = indexOf(items, id);
    if (i < 0 || i >= items.length - 1) return null;
    const out = clone(items);
    const cur = out[i];
    const next = out[i + 1];
    if (cur.text === '') {
      out.splice(i, 1);
      return { items: normalize(out), focus: { id: next.id, offset: 0 } };
    }
    const offset = cur.text.length;
    cur.text += next.text;
    out.splice(i + 1, 1);
    return { items: normalize(out), focus: { id: cur.id, offset } };
  }

  function parentOf(items, i) {
    for (let j = i - 1; j >= 0; j--) if (items[j].level < items[i].level) return j;
    return -1;
  }

  /** Direct sub-points that count towards their parent: not blank, not dropped. */
  function countedChildren(items, p) {
    const out = [];
    for (let k = p + 1, end = subtreeEnd(items, p); k < end; k++) {
      const it = items[k];
      if (it.level === items[p].level + 1 && it.text.trim() && it.tags.indexOf(DROPPED) === -1) out.push(it);
    }
    return out;
  }

  /** After items[i] changed: each parent above it is done exactly when all its counted sub-points are. Mutates. */
  function settleParents(items, i) {
    for (let p = parentOf(items, i); p !== -1; p = parentOf(items, p)) {
      const kids = countedChildren(items, p);
      if (kids.length) items[p].done = kids.every((k) => k.done);
    }
    return items;
  }

  /**
   * Mark every parent whose counted sub-points are all done as done (deepest first). Used when a
   * day is opened, for lists saved before this rule existed. Mutates; returns whether anything changed.
   */
  function completeParents(items) {
    let changed = false;
    for (let p = items.length - 1; p >= 0; p--) {
      const kids = countedChildren(items, p);
      if (kids.length && !items[p].done && kids.every((k) => k.done)) {
        items[p].done = true;
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Checking an item also checks its sub-points; unchecking only touches the item. Either way the
   * parents follow: a parent is done when all its sub-points are, and reopens when one reopens.
   */
  function toggleDone(items, id) {
    const i = indexOf(items, id);
    if (i < 0) return null;
    const out = clone(items);
    const value = !out[i].done;
    out[i].done = value;
    if (value) for (let k = i + 1, end = subtreeEnd(out, i); k < end; k++) out[k].done = true;
    return settleParents(out, i);
  }

  function toggleTag(items, id, tag) {
    const name = normalizeTag(tag);
    const i = indexOf(items, id);
    if (!name || i < 0) return null;
    const out = clone(items);
    const tags = out[i].tags;
    const at = tags.indexOf(name);
    if (at === -1) tags.push(name);
    else tags.splice(at, 1);
    // Dropping the last open sub-point completes the parent; restoring it reopens the parent.
    return name === DROPPED ? settleParents(out, i) : out;
  }

  /** Alt+Shift+Up. Swaps the item (with its sub-points) with the sibling above. */
  function moveUp(items, id) {
    const i = indexOf(items, id);
    if (i <= 0) return null;
    const level = items[i].level;
    let j = i - 1;
    while (j >= 0 && items[j].level > level) j--;
    if (j < 0 || items[j].level !== level) return null;
    const out = clone(items);
    const block = out.splice(i, subtreeEnd(items, i) - i);
    out.splice(j, 0, ...block);
    return out;
  }

  /** Alt+Shift+Down. Swaps the item (with its sub-points) with the sibling below. */
  function moveDown(items, id) {
    const i = indexOf(items, id);
    if (i < 0) return null;
    const level = items[i].level;
    const end = subtreeEnd(items, i);
    if (end >= items.length || items[end].level !== level) return null;
    const nextEnd = subtreeEnd(items, end);
    const out = clone(items);
    const block = out.splice(i, end - i);
    out.splice(i + (nextEnd - end), 0, ...block);
    return out;
  }

  const BULLET = /^(?:[-*+\u2022\u25E6\u25AA\u2023]|\d{1,3}[.)])\s+/;
  const CHECKBOX = /^\[([ xX])\]\s*/;

  /** One pasted line: bullet and "[ ]" / "[x]" removed, leading whitespace measured. */
  function parseLine(line) {
    const lead = line.match(/^[ \t]*/)[0];
    let body = line.slice(lead.length).replace(BULLET, '');
    let done = false;
    const box = body.match(CHECKBOX);
    if (box) {
      done = box[1] !== ' ';
      body = body.slice(box[0].length);
    }
    return { width: lead.replace(/\t/g, '    ').length, text: body.trimEnd(), done, blank: !line.trim() };
  }

  /**
   * Pasting several lines works like a text editor: the first line joins the text
   * before the caret, the last joins the text after it, and the lines in between
   * become items. Blank lines in between are skipped; indentation becomes depth.
   */
  function paste(items, id, start, end, text) {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n').map(parseLine);
    const i = indexOf(items, id);
    if (lines.length < 2 || i < 0) return null;
    const rows = lines.filter((r, k) => !r.blank || k === lines.length - 1);
    if (lines[0].blank) rows.unshift(lines[0]);
    const filled = rows.filter((r) => !r.blank);
    const widths = Array.from(new Set(filled.map((r) => r.width))).sort((a, b) => a - b);
    const base = filled.length ? widths.indexOf(filled[0].width) : 0;

    const out = clone(items);
    const cur = out[i];
    const tail = cur.text.slice(end);
    cur.text = cur.text.slice(0, start) + rows[0].text;
    const created = rows.slice(1).map((row) => {
      const depth = row.blank ? base : widths.indexOf(row.width);
      const it = newItem(row.text, Math.min(MAX_LEVEL, cur.level + Math.max(0, depth - base)));
      it.done = row.done;
      return it;
    });
    out.splice(i + 1, 0, ...created);
    const last = created.length ? created[created.length - 1] : cur;
    const offset = last.text.length;
    last.text += tail;
    return { items: normalize(out), focus: { id: last.id, offset } };
  }

  return {
    MAX_LEVEL, DROPPED,
    uid, newItem, clone, indexOf, subtreeEnd, normalize, normalizeTag, droppedFlags, stats,
    split, indent, outdent, mergeUp, mergeDown, toggleDone, toggleTag, completeParents, moveUp, moveDown, paste,
  };
});
