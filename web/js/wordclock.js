// Re-implements the firmware's display (WordCore/LED_Routine.ino + LED_Layout.ino) LED by LED.
// Colour modes 1-3 depend on the order in which the LEDs are set, so this is deliberately a literal
// translation, not a cleaner rewrite.

export const NUM_LEDS = 125;

// The rows are wired as a serpentine: even rows run left to right, odd rows right to left.
export function cellLed(row, col) {
  return row * 11 + (row % 2 === 0 ? col : 10 - col);
}

// Minute dots in the corners. The firmware lights them in the order 123, 122, 124, 121.
// Their positions are assumed (the chain continues from LED 120, bottom right, anticlockwise round the plate):
export const CORNER_LEDS = { tl: 123, tr: 122, bl: 124, br: 121 };

// "WORDCLOCK" as a diagonal: the logo the clock shows at startup and as a status display (effects.ino)
export const LOGO_LEDS = [20, 24, 40, 48, 60, 72, 80, 96, 100];
const LOGO_RAINBOW = [
  [0, 255, 0], [0, 168, 87], [0, 81, 174], [0, 0, 255], [87, 0, 168],
  [174, 0, 81], [255, 0, 0], [174, 87, 0], [81, 174, 0],
];

const ROW_COLORS = [
  [255, 0, 0], [186, 69, 0], [117, 138, 0], [48, 207, 0], [0, 234, 21], [0, 165, 90],
  [0, 96, 159], [0, 27, 228], [42, 0, 213], [111, 0, 144], [180, 0, 75],
];

// Mode 4: colours at certain times [hour, r, g, b], blended in between (LED_Routine.ino)
export const DAYLIGHT = [
  [0, 255, 60, 0], [5, 255, 60, 0], [8, 255, 170, 90], [12, 200, 220, 255],
  [16, 200, 220, 255], [19, 255, 147, 41], [22, 255, 60, 0], [24, 255, 60, 0],
];

// Mode 7: colours at certain temperatures [degrees, r, g, b], blended in between (LED_Routine.ino)
export const TEMPERATURES = [
  [5, 0, 0, 255], [16, 0, 180, 255], [20, 0, 255, 100], [23, 255, 180, 0], [27, 255, 50, 0], [32, 255, 0, 0],
];

const HOUR_WORDS = [
  [66, 70], [86, 83], [109, 106], [64, 61], [73, 76], [51, 54],
  [94, 98], [111, 116], [58, 55], [88, 91], [104, 101], [79, 77],
];

export const FACTORY = {
  color: [0, 204, 255], second: [255, 147, 41], mode: 0, dayMax: 255, dayMin: 35, nightMax: 60, nightMin: 7,
  nightBegin: 23, nightEnd: 6, timechange: 1, ldr: 3,
  tempShow: 0, tempOffset: 0, birthDay: 0, birthMonth: 0, smooth: 0, lightDark: null, lightBright: null,
};

// Digits as 5x7 pixels (Temperature.ino); the lowest bit is the rightmost column
export const DIGITS = [
  [14, 17, 17, 17, 17, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [14, 17, 1, 6, 1, 17, 14],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14],
  [14, 16, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 1, 14],
];

// When the clock shows the temperature (Temperature_Routine)
export const temperatureDue = (minute, second) => minute % 10 === 0 && second >= 30 && second < 40;

// Night window (LDR_EEPROM.ino). The original firmware 6.1 (legacy) only handles a window across
// midnight correctly; 6.2 also handles one within a single day.
export function isNight(h, begin, end, legacy = false) {
  if (legacy) return begin <= h || end > h;
  return begin > end ? h >= begin || h < end : h >= begin && h < end;
}

export class WordClockModel {
  // State right after the matching command: '#/' sets the colour, '#%', '#=' and '#!' start at red.
  // Modes 4-7 choose the colour while drawing.
  constructor(color = FACTORY.color, mode = 0, second = FACTORY.second) {
    this.mode = mode;
    this.first = color;
    this.second = second;
    [this.R, this.G, this.B] = mode === 0 ? color : [255, 0, 0];
  }

  // LED_Routine(): returns 125 entries, each [r, g, b] or null (off).
  render(stunde, minute, temperature = 21) {
    const leds = new Array(NUM_LEDS).fill(null);
    this._leds = leds;
    const modMinute = minute % 5;
    const cMinute = minute - modMinute;
    let cStunde = stunde;
    if (minute >= 25) {
      cStunde = (stunde === 0 || stunde === 12 || stunde === 24) ? 1 : stunde + 1;
    }
    if (this.mode === 1 && minute !== this._lastMinute) this._colorCycle();
    this._lastMinute = minute;
    this._startColor(stunde, minute, temperature);

    this._esist();
    if ([5, 25, 35, 55].includes(cMinute)) this._word(7, 10); // FUENF
    if ([20, 40].includes(cMinute)) this._word(21, 15); // ZWANZIG
    if ([10, 50].includes(cMinute)) this._word(14, 11); // ZEHN
    if ([15, 45].includes(cMinute)) this._word(25, 31); // VIERTEL
    if ([25, 40, 45, 50, 55].includes(cMinute)) this._word(39, 37); // VOR
    if ([5, 10, 15, 20, 35].includes(cMinute)) this._word(36, 33); // NACH
    if ([25, 30, 35].includes(cMinute)) this._word(44, 47); // HALB
    if (cStunde % 12 === 1 && cMinute === 0) {
      this._word(86, 84); // EIN without the S: "ES IST EIN UHR"
    } else {
      const [a, b] = HOUR_WORDS[cStunde % 12];
      this._word(a, b);
    }
    if (cMinute === 0) this._word(118, 120); // UHR
    if (modMinute >= 1) this._rand(modMinute);
    return leds;
  }

  _startColor(stunde, minute, temperature) { // startColor()
    if (this.mode === 2) { this.R = 255; this.G = 0; this.B = 0; }
    if (this.mode === 4) this._tableColor(DAYLIGHT, stunde * 60 + minute, 60);
    if (this.mode === 7) this._tableColor(TEMPERATURES, temperature, 1);
  }

  _tableColor(table, value, scale) { // tableColor()
    const v = Math.min(Math.max(value, table[0][0] * scale), table.at(-1)[0] * scale);
    let k = 1;
    while (k < table.length - 1 && v >= table[k][0] * scale) k++;
    const [from, ...a] = table[k - 1];
    const [to, ...b] = table[k];
    [this.R, this.G, this.B] = a.map((c, i) => c + Math.trunc(((v - from * scale) * (b[i] - c)) / ((to - from) * scale)));
  }

  // drawTemperature(): value in whole degrees; null if the clock would keep showing the time
  renderTemperature(value, stunde = 12, minute = 0) {
    if (value < -9 || value > 99) return null;
    const leds = new Array(NUM_LEDS).fill(null);
    this._leds = leds;
    const rows = new Array(11).fill(0);
    rows[0] = 3;
    rows[1] = 3;
    for (let k = 0; k < 7; k++) {
      rows[k + 3] = DIGITS[Math.abs(value) % 10][k] | (value >= 10 ? DIGITS[Math.floor(value / 10)][k] << 6 : 0);
    }
    if (value < 0) rows[6] |= 14 << 6;
    this._startColor(stunde, minute, value);
    for (let row = 0; row < 11; row++) {
      for (let col = 0; col < 11; col++) {
        if (!(rows[row] & (1 << (10 - col)))) continue;
        this._colorLED(this.mode === 5 ? 0 : cellLed(row, col));
        this._set(cellLed(row, col));
      }
    }
    return leds;
  }

  _set(k) {
    this._leds[k] = [this.R & 0xff, this.G & 0xff, this.B & 0xff]; // setRGB() takes uint8_t
  }

  _word(from, to) {
    let k = from;
    for (;;) {
      this._colorLED(k);
      this._set(k);
      if (k === to) break;
      k += from < to ? 1 : -1;
    }
  }

  _esist() {
    const letters = [0, 1, 3, 4, 5];
    letters.forEach((led, k) => {
      if (k > 0 || this.mode !== 2) this._colorLED(led);
      this._set(led);
    });
  }

  _colorCycle() { // ColorCycle(): mode 1, one step per minute
    if (this.R > 0 && this.B === 0) { this.R -= 1; this.G += 1; }
    if (this.G > 0 && this.R === 0) { this.G -= 1; this.B += 1; }
    if (this.B > 0 && this.G === 0) { this.R += 1; this.B -= 1; }
  }

  _colorLED(pos) { // ColorLEDCycle()
    if (this.mode === 2) {
      if (this.R > 0 && this.B === 0) { this.R -= 64; this.G += 64; }
      if (this.G > 0 && this.R === 0) { this.G -= 64; this.B += 64; }
      if (this.B > 0 && this.G === 0) { this.R += 64; this.B -= 64; }
      if (this.R > 255) { this.G = this.R - 255; this.R = 255; }
      if (this.G > 255) { this.B = this.G - 255; this.G = 255; }
      if (this.B > 255) { this.R = this.B - 255; this.B = 255; }
      if (this.R < 0) { this.G = 255 + this.R; this.R = 0; }
      if (this.G < 0) { this.B = 255 + this.G; this.G = 0; }
      if (this.B < 0) { this.R = 255 + this.B; this.B = 0; }
    } else if (this.mode === 3 && pos <= 120) {
      [this.R, this.G, this.B] = ROW_COLORS[Math.floor(pos / 11)];
    } else if (this.mode === 5 || this.mode === 6) {
      let tenths = 0; // share of the second colour
      if (this.mode === 5) tenths = pos >= 48 && pos <= 117 ? 10 : 0; // LEDs of the hour words
      else if (pos <= 120) tenths = Math.floor(pos / 11);
      else if (pos === 121 || pos === 124) tenths = 10; // bottom corners
      [this.R, this.G, this.B] = this.first.map((v, i) => v + Math.trunc(((this.second[i] - v) * tenths) / 10));
    }
  }

  _corner(k) { // lightCorner()
    if (this.mode === 5 || this.mode === 6) this._colorLED(k);
    this._set(k);
  }

  _rand(n) { // RAND1()..RAND4(): each level calls the previous one first
    const m = this.mode;
    if (m === 2 || m === 3) { this.R = 255; this.G = 0; this.B = 0; }
    this._corner(123);
    if (n === 1) return;
    if (m === 2) { this.R = 64; this.G = 191; this.B = 0; }
    this._corner(122);
    if (n === 2) return;
    if (m === 2) { this.R = 0; this.G = 147; this.B = 127; } else if (m === 3) { this.R = 180; this.G = 0; this.B = 75; }
    this._corner(124);
    if (n === 3) return;
    if (m === 2) { this.R = 63; this.G = 0; this.B = 192; } else if (m === 3) { this.R = 180; this.G = 0; this.B = 75; }
    this._corner(121);
    if (m === 3) { this.R = 255; this.G = 0; this.B = 0; }
  }
}

// Status displays of the clock (effects.ino)
export function logoFrame(color) { // no colour: WordClock() rainbow logo, otherwise WordClock_color()
  const leds = new Array(NUM_LEDS).fill(null);
  LOGO_LEDS.forEach((k, i) => { leds[k] = color ? [...color] : [...LOGO_RAINBOW[i]]; });
  return leds;
}

export function fillFrame(color, count = NUM_LEDS) {
  const leds = new Array(NUM_LEDS).fill(null);
  for (let k = 0; k < count; k++) leds[k] = [...color];
  return leds;
}

// The time in words as the plate shows it, for screen readers and the caption
export function phrase(stunde, minute) {
  const names = ['zwölf', 'eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf'];
  const c = minute - (minute % 5);
  const h = minute >= 25 ? (stunde + 1) % 12 : stunde % 12;
  const pre = {
    0: '', 5: 'fünf nach ', 10: 'zehn nach ', 15: 'viertel nach ', 20: 'zwanzig nach ', 25: 'fünf vor halb ',
    30: 'halb ', 35: 'fünf nach halb ', 40: 'zwanzig vor ', 45: 'viertel vor ', 50: 'zehn vor ', 55: 'fünf vor ',
  }[c];
  const hour = c === 0 ? (h === 1 ? 'ein' : names[h]) + ' Uhr' : names[h];
  const dots = minute % 5 ? ` (+${minute % 5})` : '';
  return `Es ist ${pre}${hour}${dots}`;
}
