// Run with: node --test test/flash.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { flash, parseHex } from '../web/js/flash.js';

// Serial port with a simulated ATmegaBOOT behind it. failAt: number of the page write that is stored wrongly.
class FakeNano {
  constructor({ failAt = 0, signature = [0x1e, 0x95, 0x0f], silent = false } = {}) {
    Object.assign(this, { failAt, signature, silent, flash: new Uint8Array(32768).fill(0xff), addr: 0, writes: 0 });
  }

  async open({ baudRate }) {
    assert.equal(baudRate, 57600);
    this.readable = new ReadableStream({ start: (c) => { this.out = c; } });
    this.writable = new WritableStream({ write: (b) => this.receive(b) });
  }

  async setSignals() {}
  async close() { this.closed = true; }

  receive(b) {
    if (this.silent) return;
    assert.equal(b.at(-1), 0x20);
    let data = [];
    const at = this.addr * 2;
    if (b[0] === 0x75) data = this.signature;
    if (b[0] === 0x55) this.addr = b[1] + b[2] * 256;
    if (b[0] === 0x64) {
      this.flash.set(b.subarray(4, -1), at);
      if (++this.writes === this.failAt) this.flash[at] ^= 1;
    }
    if (b[0] === 0x74) data = this.flash.slice(at, at + b[2]);
    for (const v of [0x14, ...data, 0x10]) this.out.enqueue(new Uint8Array([v])); // replies arrive in pieces
  }
}

const record = (addr, data) => {
  const b = [data.length, addr >> 8, addr & 0xff, 0, ...data];
  b.push(-b.reduce((x, y) => x + y) & 0xff);
  return `:${Buffer.from(b).toString('hex')}\n`;
};
const END = ':00000001FF\n';
const image = Uint8Array.from({ length: 1280 }, (_, i) => (i * 7) & 0xff);

test('parseHex pads to whole pages and rejects damaged files', () => {
  const hex = record(0, [1, 2, 3]) + record(128, [4]);
  const img = parseHex(hex + END);
  assert.equal(img.length, 256);
  assert.deepEqual([img[0], img[2], img[3], img[128], img[129]], [1, 3, 0xff, 4, 0xff]);
  assert.throws(() => parseHex(hex), /beschädigt/); // truncated
  assert.throws(() => parseHex(hex.replace('01', '02') + END), /beschädigt/); // checksum
  assert.throws(() => parseHex('<!doctype html>'), /beschädigt/);
  assert.throws(() => parseHex(record(30720, [1]) + END), /zu groß/); // would hit the bootloader
});

test('writes the whole image', async () => {
  const nano = new FakeNano();
  const progress = [];
  await flash(nano, image, (p) => progress.push(p));
  assert.deepEqual(nano.flash.slice(0, image.length), image);
  assert.equal(progress.at(-1), 1);
  assert.ok(nano.closed);
});

test('a failed update leaves the endless loop in page 0 and can be repeated', async () => {
  const nano = new FakeNano({ failAt: 4 });
  await assert.rejects(flash(nano, image), /nicht richtig gespeichert/);
  assert.deepEqual([...nano.flash.slice(0, 2)], [0xff, 0xcf]);
  assert.ok(nano.closed);
  await flash(nano, image);
  assert.deepEqual(nano.flash.slice(0, image.length), image);
});

test('changes nothing on a wrong chip or without a bootloader', async () => {
  for (const nano of [new FakeNano({ signature: [0x1e, 0x94, 0x06] }), new FakeNano({ silent: true })]) {
    await assert.rejects(flash(nano, image), /kein Arduino Nano|antwortet nicht/);
    assert.equal(nano.writes, 0);
    assert.ok(nano.closed);
  }
});
