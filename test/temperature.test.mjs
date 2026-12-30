// Run with: node --test test/temperature.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { DIGITS, WordClockModel, cellLed } from '../web/js/wordclock.js';

const picture = (value) => {
  const leds = new WordClockModel([1, 2, 3], 0).renderTemperature(value);
  return [...Array(11).keys()].map((r) => [...Array(11).keys()].map((c) => (leds[cellLed(r, c)] ? '#' : '.')).join(''));
};

test('the preview uses the same digits as the firmware', () => {
  const ino = fs.readFileSync(new URL('../WordCore/Temperature.ino', import.meta.url), 'utf8');
  const table = ino.match(/DIGITS\[10\]\[7\] PROGMEM = \{([\s\S]*?)\};/)[1];
  assert.deepEqual(table.match(/\d+/g).map(Number), DIGITS.flat());
});

test('degree sign and digits keep their place', () => {
  assert.deepEqual(picture(-4), [
    '.........##', '.........##', '...........',
    '.........#.', '........##.', '.......#.#.', '.###..#..#.', '......#####', '.........#.', '.........#.',
    '...........',
  ]);
  for (let v = -9; v <= 99; v++) {
    const p = picture(v);
    assert.deepEqual(p.slice(0, 2), ['.........##', '.........##']);
    assert.deepEqual(p.map((row) => row.slice(6)), picture(Math.abs(v) % 10).map((row) => row.slice(6)));
  }
});

test('other values keep the time on display', () => {
  const m = new WordClockModel();
  assert.equal(m.renderTemperature(-10), null);
  assert.equal(m.renderTemperature(100), null);
});

test('one colour: the chosen one in modes 0 and 5, otherwise white', () => {
  for (let mode = 0; mode <= 7; mode++) {
    const model = new WordClockModel([1, 2, 3], mode, [4, 5, 6]);
    model.render(10, 23);
    const colors = new Set(model.renderTemperature(28).filter(Boolean).map(String));
    assert.deepEqual([...colors], [mode === 0 || mode === 5 ? '1,2,3' : '255,255,255']);
  }
});
