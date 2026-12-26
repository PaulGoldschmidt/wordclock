// Run with: node --test test/colors.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { DAYLIGHT, TEMPERATURES, WordClockModel } from '../web/js/wordclock.js';

test('the preview uses the same daylight and temperature colours as the firmware', () => {
  const ino = fs.readFileSync(new URL('../WordCore/LED_Routine.ino', import.meta.url), 'utf8');
  for (const [name, colors] of Object.entries({ DAYLIGHT, TEMPERATURES })) {
    const table = ino.match(new RegExp(`${name}\\[\\]\\[4\\] = \\{([\\s\\S]*?)\\};`))[1];
    assert.deepEqual(table.match(/\d+/g).map(Number), colors.flat());
  }
});

test('two colours: only the hour word uses the second colour', () => {
  const [a, b] = [[1, 2, 3], [200, 100, 50]];
  for (let h = 0; h < 24; h++) {
    const leds = new WordClockModel(a, 5, b).render(h, 24); // ZWANZIG NACH + hour + 4 dots
    const second = leds.flatMap((v, k) => (v && v.join() === b.join() ? [k] : []));
    assert.ok(second.length >= 3 && second.every((k) => k >= 48 && k <= 117), `hour ${h}: ${second}`);
    assert.deepEqual(leds[0], a);
    assert.deepEqual(leds[121], a);
  }
});
