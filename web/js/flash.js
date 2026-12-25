// Firmware update over USB through the Arduino Nano's old bootloader (ATmegaBOOT: STK500v1, 57600 baud).
// The bootloader cannot overwrite itself, so a failed update can always be repeated. It leaves the EEPROM alone.
// No DOM access, so the module also runs outside the browser (test/flash.test.mjs).

import { now, openPort, resetBoard, sleep, writePort } from './wordcore.js';

const BAUD = 57600;
const PAGE = 128; // flash page size of the ATmega328P, bytes
const MAX_SIZE = 30720; // the old bootloader occupies the last 2 KB
const SIGNATURE = [0x1e, 0x95, 0x0f]; // ATmega328P
const INSYNC = 0x14;
const OK = 0x10;
const SPACE = 0x20; // ends every command
const FLASH = 0x46; // memory type 'F'

// Intel HEX -> flash image, padded with 0xFF to whole pages
export function parseHex(text) {
  const bad = () => new Error('Die Firmware-Datei ist beschädigt.');
  const image = new Uint8Array(MAX_SIZE).fill(0xff);
  let size = 0;
  for (const line of text.trim().split(/\r?\n/)) {
    if (!/^:([0-9a-f]{2}){5,}$/i.test(line)) throw bad();
    const b = line.slice(1).match(/../g).map((x) => parseInt(x, 16));
    if (b.length !== b[0] + 5 || b.reduce((sum, v) => sum + v) & 0xff) throw bad();
    const addr = b[1] * 256 + b[2];
    if (b[3] === 1) { // end of file
      if (!size) throw bad();
      return image.slice(0, Math.ceil(size / PAGE) * PAGE);
    }
    if (b[3] !== 0) throw bad(); // other record types only occur above 64 KB
    if (addr + b[0] > MAX_SIZE) throw new Error('Die Firmware ist zu groß für den Arduino Nano.');
    image.set(b.slice(4, -1), addr);
    size = Math.max(size, addr + b[0]);
  }
  throw bad(); // no end record: file is truncated
}

// Writes the image and reads every page back. onProgress(0..1) is first called once the clock is being changed.
// Opens and closes the port itself.
export async function flash(port, image, onProgress = () => {}) {
  await openPort(port, BAUD);
  let rx = [];
  let wake = () => {};
  let reader = null;
  let closing = false;
  const pump = (async () => {
    // Firmware output at the wrong baud rate causes framing errors; the port then provides a new stream
    while (port.readable && !closing) {
      reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          rx.push(...value);
          wake();
        }
      } catch { /* continue with the new stream, or end if the port is gone */ } finally {
        reader.releaseLock();
      }
    }
  })();

  const send = async (bytes) => {
    if (!port.writable) throw new Error('Die Verbindung zur Uhr wurde unterbrochen.');
    await writePort(port, new Uint8Array(bytes));
  };

  // Sends a command and returns the n data bytes of its reply
  const command = async (bytes, n = 0) => {
    await send([...bytes, SPACE]);
    const end = now() + 1000;
    while (rx.length < n + 2) {
      if (now() >= end) throw new Error('Die Uhr antwortet nicht mehr.');
      await Promise.race([sleep(end - now()), new Promise((r) => { wake = r; })]);
    }
    const reply = rx.splice(0, n + 2);
    if (reply[0] !== INSYNC || reply[n + 1] !== OK) throw new Error('Die Uhr hat unverständlich geantwortet.');
    return reply.slice(1, -1);
  };

  const enterBootloader = async () => {
    for (let resets = 0; resets < 3; resets++) {
      await resetBoard(port);
      rx = [];
      for (let tries = 0; tries < 10; tries++) {
        await send([0x30, SPACE]);
        await sleep(100);
        if (rx.at(-2) === INSYNC && rx.at(-1) === OK) {
          await sleep(100); // replies to earlier attempts may still arrive
          rx = [];
          return;
        }
      }
    }
    throw new Error('Der Bootloader der Uhr antwortet nicht. Unterstützt wird der Arduino Nano mit altem Bootloader.');
  };

  const setAddress = (addr) => command([0x55, (addr >> 1) & 0xff, addr >> 9]); // counted in words
  const writePage = async (addr, data) => {
    await setAddress(addr);
    await command([0x64, 0, PAGE, FLASH, ...data]);
    await setAddress(addr);
    const back = await command([0x74, 0, PAGE, FLASH], PAGE);
    if (back.some((v, i) => v !== data[i])) throw new Error('Die Firmware wurde nicht richtig gespeichert.');
  };

  try {
    await enterBootloader();
    const signature = await command([0x75], 3);
    if (signature.some((v, i) => v !== SIGNATURE[i])) throw new Error('Das ist kein Arduino Nano mit ATmega328P.');
    onProgress(0);
    // Page 0 holds an endless loop (rjmp .-2) until everything else is written: after an interrupted
    // update the clock then stands still instead of running mixed code that could damage its settings.
    await writePage(0, Uint8Array.from({ length: PAGE }, (_, i) => (i % 2 ? 0xcf : 0xff)));
    for (let addr = PAGE; addr < image.length; addr += PAGE) {
      await writePage(addr, image.subarray(addr, addr + PAGE));
      onProgress(addr / image.length);
    }
    await writePage(0, image.subarray(0, PAGE));
    onProgress(1);
  } finally {
    closing = true;
    await reader?.cancel().catch(() => {});
    await pump;
    await port.close().catch(() => {});
  }
}
