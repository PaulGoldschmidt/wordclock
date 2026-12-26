import { WordCore, berlinFields, berlinToMs, cetFields, commands, fieldsToMs, now, two } from './wordcore.js';
import { flash, parseHex } from './flash.js';
import { FACTORY, WordClockModel, fillFrame, isNight, logoFrame, phrase, temperatureDue } from './wordclock.js';
import { Plate, miniPlate, rgb } from './plate.js';

const $ = (id) => document.getElementById(id);
const plate = new Plate($('plate'));

// USB vendor IDs of the serial chips on common Arduino Nano / Pro Mini boards (Arduino, CH340, FTDI, CP210x, Prolific)
const USB_FILTERS = [0x2341, 0x2a03, 0x1a86, 0x0403, 0x10c4, 0x067b].map((usbVendorId) => ({ usbVendorId }));

const SWATCHES = [
  ['Eisblau (Werkseinstellung)', FACTORY.color],
  ['Warmweiß', [255, 147, 41]],
  ['Weiß', [255, 255, 255]],
  ['Rot', [255, 0, 0]],
  ['Orange', [255, 72, 0]],
  ['Gelb', [255, 190, 0]],
  ['Grün', [0, 255, 50]],
  ['Türkis', [0, 255, 170]],
  ['Blau', [0, 40, 255]],
  ['Violett', [140, 0, 255]],
  ['Pink', [255, 0, 130]],
];

const MODE_NOTES = [
  'Alle Buchstaben in einer Farbe.',
  'Die Farbe wandert langsam durch den Regenbogen: jede Minute ein kleiner Schritt, einmal ganz herum in knapp 13 Stunden.',
  'Jeder Buchstabe eine Farbe weiter, wie ein Farbverlauf durch den Satz.',
  'Ein Regenbogen von oben nach unten, eine Farbe pro Zeile.',
  'Die Farbe folgt der Tageszeit: mittags kühles Weiß, abends warmes Weiß, nachts tiefes Orange.',
  'Die Stunde leuchtet in einer eigenen Farbe.',
  'Ein Verlauf von oben nach unten zwischen zwei Farben deiner Wahl.',
  'Die Farbe zeigt die Temperatur: kalt ist blau, um 20 °C grün, warm ist rot. Die Korrektur stellst du unter „Temperatur“ ein.',
];

// Setting keys as used in ui.draft and ui.known
const BRIGHT_KEYS = ['dayMin', 'dayMax', 'nightMin', 'nightMax', 'nightBegin', 'nightEnd'];
const SLIDERS = ['dayMin', 'dayMax', 'nightMin', 'nightMax', 'ldr', 'tempOffset'];
const TEMP_KEYS = ['tempShow', 'tempOffset'];
const LIGHT_KEYS = ['lightDark', 'lightBright'];
const BIRTH_KEYS = ['birthDay', 'birthMonth'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const SETTINGS = [...BRIGHT_KEYS, ...TEMP_KEYS, ...BIRTH_KEYS, ...LIGHT_KEYS, 'smooth', 'ldr', 'timechange', 'mode'];

const clone = (s) => ({ ...s, color: [...s.color], second: [...s.second] });
const COLOR_PARTS = { 5: ['Text', 'Stunde'], 6: ['Oben', 'Unten'] }; // modes with two colours
const usesColor = (mode) => mode === 0 || mode in COLOR_PARTS;
const hm = (h, mi) => `${two(h)}:${two(mi)}`;
const hms = (f) => `${hm(f.h, f.mi)}:${two(f.s)}`;

const ui = {
  core: null,
  state: 'closed',
  draft: clone(FACTORY), // settings as edited in the UI
  known: null, // settings stored on the clock; a null value could not be read
  scrubMin: null, // preview time in minutes since midnight, null = live
  room: 'hell',
  colorPart: 'color', // colour being edited: 'color' or 'second'
  measuring: false, // a light sensor measurement is running
  tempPreview: false, // the temperature settings are hovered or focused
  overlay: null, // status display the clock is showing: { kind, start }
  timeMsg: null, // { text, cls, until }
};

const usable = () => Boolean(ui.core) && (ui.state === 'ready' || ui.state === 'limited');
const hasTemp = () => ui.core?.status?.tempShow !== undefined; // firmware 6.3 or later
const hasMode = (mode) => mode < 4 || Boolean(ui.core?.status?.second); // modes 4-7: firmware 6.5 or later
const hasLight = () => ui.core?.status?.lightDark !== undefined; // firmware 6.5 or later
const hasFire = () => ui.core?.status?.birthDay !== undefined; // firmware 6.4 or later
const busy = () => Boolean(ui.core?.busy);
const nightAt = (h) => isNight(h, ui.draft.nightBegin, ui.draft.nightEnd, ui.core?.legacy);
// Time the clock should show: German local time with DST switching on, otherwise CET all year
const wallFields = () => (ui.draft.timechange ? berlinFields : cetFields)(Date.now());
const clockDst = () => ui.known?.timechange ?? ui.draft.timechange;

let model = new WordClockModel(ui.draft.color, ui.draft.mode, ui.draft.second);
let frameCache = { key: '', leds: null };
let lastPlateKey = '';

// ---------- Preview ----------
function modelChanged() {
  if (!(ui.draft.mode in COLOR_PARTS)) ui.colorPart = 'color';
  model = new WordClockModel(ui.draft.color, ui.draft.mode, ui.draft.second);
  frameCache.key = '';
  updateMinis();
  syncControls();
}

function displayTime() {
  if (ui.scrubMin !== null) return { h: Math.floor(ui.scrubMin / 60), mi: ui.scrubMin % 60, source: 'scrub' };
  const c = ui.core?.clock;
  return c ? { ...c, source: 'clock' } : { ...wallFields(), source: 'computer' };
}

// Temperature as the clock shows it, including the correction; 21 °C while unknown
const temperature = () => (ui.core?.telemetry.temperature ?? 21) + ui.draft.tempOffset;

function previewBrightness(h) {
  const d = ui.draft;
  const night = nightAt(h);
  const hell = ui.room === 'hell';
  return { night, b: night ? (hell ? d.nightMax : d.nightMin) : (hell ? d.dayMax : d.dayMin) };
}

const visual = (b) => (b <= 0 ? 0 : 0.18 + 0.82 * Math.sqrt(Math.min(255, b) / 255));

// Status displays the real clock is showing right now (effects.ino), with a caption.
// smooth: cross-fade; otherwise the preview switches instantly, like the clock.
function overlayFrame(t) {
  const o = ui.overlay;
  if (o) {
    const dt = t - o.start;
    switch (o.kind) {
      case 'connecting':
        return { leds: logoFrame(), level: 0.55 + 0.45 * Math.sin(dt / 260), smooth: true, caption: 'Verbinde mit der Uhr …' };
      case 'reading':
        return { leds: logoFrame([0, 0, 255]), level: 1, caption: `Die Uhr empfängt: <b>${ui.core?.busyLabel || 'Befehl'}</b>` };
      case 'selftest': {
        const caption = 'Selbsttest läuft: alle LEDs weiß, dann zählt die Uhr einmal durch';
        if (dt < 2600 || dt >= 30100) return { leds: logoFrame([0, 0, 255]), level: 1, caption };
        if (dt < 17600) return { leds: fillFrame([255, 255, 255]), level: visual(100), caption };
        return { leds: fillFrame([255, 255, 255], Math.floor((dt - 17600) / 100) + 1), level: visual(50), caption };
      }
      case 'init':
        return { leds: logoFrame([255, 255, 0]), level: Math.floor(dt / 500) % 2 ? 0.15 : 1, caption: 'Die Uhr richtet sich ein …' };
      default: break;
    }
  }
  if (ui.state === 'setup') { // LED test a new clock loops until it is set up: red, green, blue, white, logo
    const step = Math.floor(t / 1000) % 5;
    const caption = 'Neue Uhr: sie testet ihre LEDs und wartet auf die Uhrzeit';
    return step < 4
      ? { leds: fillFrame([[255, 0, 0], [0, 128, 0], [0, 0, 255], [255, 255, 255]][step]), level: visual(20), caption }
      : { leds: logoFrame(), level: 1, caption };
  }
  if (ui.state === 'ready' && ui.core?.rtcError && !busy()) {
    return { leds: logoFrame([0, 255, 0]), level: Math.floor(t / 1000) % 2 ? 0 : 1, caption: 'Die Uhr kennt die Uhrzeit nicht: sie blinkt grün' };
  }
  return null;
}

// The temperature display, while its settings are being edited or the connected clock is showing it
function temperatureFrame(tm) {
  const onClock = tm.source === 'clock' && ui.known?.tempShow && temperatureDue(tm.mi, tm.s);
  if (!ui.tempPreview && !onClock) return null;
  const value = temperature();
  const leds = model.renderTemperature(value, tm.h, tm.mi);
  return leds && { leds, level: visual(previewBrightness(tm.h).b), smooth: true, caption: `<b>${value} °C</b> ${onClock ? 'auf deiner Uhr' : 'in der Vorschau'}` };
}

function render() {
  const t = now();
  const tm = displayTime();
  const o = overlayFrame(t) ?? temperatureFrame(tm);
  let leds;
  let level;
  let hardSwitch = Boolean(o) && !o.smooth;
  if (o) {
    ({ leds, level } = o);
  } else {
    const key = `${tm.h}:${tm.mi}:${ui.draft.mode === 7 ? temperature() : ''}`;
    if (frameCache.key && key !== frameCache.key && ui.scrubMin === null) hardSwitch = !ui.draft.smooth; // minute change
    if (key !== frameCache.key) frameCache = { key, leds: model.render(tm.h, tm.mi, temperature()) };
    leds = frameCache.leds;
    level = visual(previewBrightness(tm.h).b);
  }
  const svg = $('plate');
  const plateKey = `${level.toFixed(2)}|${leds.map((v) => (v ? v.join(',') : '')).join(';')}`;
  if (plateKey !== lastPlateKey) {
    lastPlateKey = plateKey;
    svg.classList.toggle('is-instant', hardSwitch);
    const glow = plate.set(leds, level);
    const wall = $('wall');
    if (glow) {
      wall.style.setProperty('--led-soft', `rgba(${glow.color.join(',')}, 0.24)`);
      wall.style.setProperty('--glow-amount', String(0.25 + 0.75 * glow.amount));
    } else {
      wall.style.setProperty('--glow-amount', '0');
    }
  }
  const label = o ? 'Statusanzeige der Uhr' : phrase(tm.h, tm.mi);
  if (svg.getAttribute('aria-label') !== label) svg.setAttribute('aria-label', label);
  renderCaption(tm, o);
  showScrub(tm.h * 60 + tm.mi);
  renderTimes();
  renderHours(tm);
  renderLdr();
  renderTemp();
}

function renderTemp() {
  const raw = ui.state === 'ready' ? ui.core?.telemetry.temperature : undefined;
  $('tempLive').hidden = raw === undefined;
  const text = `Sensor jetzt: ${raw} °C, Anzeige: ${raw + ui.draft.tempOffset} °C`;
  if (raw !== undefined && $('tempLive').textContent !== text) $('tempLive').textContent = text;
}

function renderLdr() {
  const tel = ui.state === 'ready' ? ui.core?.telemetry : null;
  const box = $('ldrLive');
  box.hidden = !tel || tel.ldr === undefined;
  if (!box.hidden) {
    const { lightDark: dark, lightBright: bright } = ui.draft;
    const share = dark !== null && bright > dark ? Math.round((Math.min(Math.max(tel.light, dark), bright) - dark) / (bright - dark) * 100) : null;
    const text = tel.light === undefined ? `Sensor jetzt: ${tel.ldr}, Helligkeit: ${tel.brightness}`
      : `Sensor jetzt: ${tel.light} von 1023${share === null ? '' : ` = ${share} % hell`}`;
    if (box.textContent !== text) box.textContent = text;
  }
}

function renderCaption(tm, o) {
  let text = o?.caption;
  if (!text) {
    const { night, b } = previewBrightness(tm.h);
    const src = tm.source === 'clock' ? 'auf deiner Uhr' : 'in der Vorschau';
    const p = phrase(tm.h, tm.mi).replace(/ \(\+\d\)$/, '');
    text = `<b>${p}</b> ${src}, ${night ? 'nachts' : 'tagsüber'} mit Helligkeit ${b}`;
  }
  if ($('caption').innerHTML !== text) $('caption').innerHTML = text;
}

function showScrub(min) {
  const s = $('scrub');
  if (s.value !== String(min)) {
    s.value = String(min);
    setFill(s);
  }
  $('scrubLabel').textContent = hm(Math.floor(min / 60), min % 60);
  $('liveBtn').setAttribute('aria-pressed', String(ui.scrubMin === null));
}

function renderTimes() {
  const wall = wallFields();
  $('wallTime').textContent = hms(wall);
  const c = ui.core?.clock;
  $('clockTime').textContent = c ? hms(c) : '--:--:--';
  let msg = { text: 'Verbinde die Uhr, um ihre Uhrzeit zu sehen.', cls: '' };
  if (ui.timeMsg && now() < ui.timeMsg.until) msg = ui.timeMsg;
  else if (ui.state === 'setup') msg = { text: 'Wird beim Einrichten gestellt.', cls: '' };
  else if (ui.state === 'limited') msg = { text: 'Die Uhr meldet im eingeschränkten Modus keine Uhrzeit. Stellen geht trotzdem.', cls: '' };
  else if (ui.core?.rtcError) msg = { text: 'Die Uhr kennt die Uhrzeit nicht (Knopfzelle leer?). Bitte Uhrzeit übernehmen.', cls: 'warn' };
  else if (c) {
    let diff = (fieldsToMs(c) - fieldsToMs(wall)) / 1000;
    if (Math.abs(diff) < 2) msg = { text: 'Die Uhr geht genau.', cls: 'good' };
    else {
      const dir = diff > 0 ? 'vor' : 'nach';
      diff = Math.abs(diff);
      const parts = [];
      if (diff >= 86400) parts.push(`${Math.floor(diff / 86400)} Tage`);
      if (diff >= 3600) parts.push(`${Math.floor(diff / 3600) % 24} h`);
      if (diff >= 60) parts.push(`${Math.floor(diff / 60) % 60} min`);
      if (diff < 3600) parts.push(`${Math.round(diff % 60)} s`);
      msg = { text: `Die Uhr geht ${parts.join(' ')} ${dir}.`, cls: 'warn' };
    }
  } else if (ui.state === 'ready') msg = { text: 'Warte auf die Uhrzeit der Uhr …', cls: '' };
  const n = $('timeNote');
  if (n.textContent !== msg.text) n.textContent = msg.text;
  n.className = `note ${msg.cls}`;
}

function renderHours(tm) {
  const box = $('hours');
  if (!box.children.length) {
    for (let h = 0; h < 24; h++) {
      const s = document.createElement('span');
      s.textContent = h;
      box.appendChild(s);
    }
  }
  [...box.children].forEach((s, h) => {
    s.classList.toggle('night', nightAt(h));
    s.classList.toggle('now', h === tm.h);
  });
}

function updateMinis() {
  document.querySelectorAll('.mode').forEach((btn) => {
    const mode = Number(btn.dataset.mode);
    const svg = btn.querySelector('svg');
    if (usesColor(mode) || !svg.childNodes.length) {
      miniPlate(svg, new WordClockModel(ui.draft.color, mode, ui.draft.second).render(10, 23)); // ES IST ZWANZIG NACH ZEHN + 3 dots
    }
    btn.setAttribute('aria-checked', String(mode === ui.draft.mode));
  });
  // Page accent colour = clock colour, scaled to full brightness so dark colours stay visible
  const c = usesColor(ui.draft.mode) ? ui.draft.color : [255, 120, 60];
  const max = Math.max(...c, 1);
  document.documentElement.style.setProperty('--led', rgb(c.map((v) => Math.round((v * 255) / max))));
}

// ---------- Controls ----------
function setFill(input) {
  const pct = ((input.value - input.min) / (input.max - input.min)) * 100;
  input.style.setProperty('--fill', `${pct}%`);
}

function syncControls() {
  const d = ui.draft;
  for (const id of SLIDERS) {
    $(id).value = d[id];
    $(id).nextElementSibling.textContent = d[id];
    setFill($(id));
  }
  $('nightBegin').value = d.nightBegin;
  $('nightEnd').value = d.nightEnd;
  $('birthDay').value = d.birthDay;
  $('birthMonth').value = d.birthMonth;
  const value = (v) => v ?? 'noch nicht gemessen';
  const measured = d.lightDark !== null || d.lightBright !== null;
  $('lightState').textContent = ui.measuring ? 'Messe, etwa 5 Sekunden …' : `Hell: ${value(d.lightBright)}, dunkel: ${value(d.lightDark)}.`;
  $('divider').hidden = measured;
  $('clearLight').hidden = !measured;
  $('smooth').checked = Boolean(d.smooth);
  $('dst').checked = Boolean(d.timechange);
  $('tempShow').checked = Boolean(d.tempShow);
  const edited = d[ui.colorPart];
  $('colorPick').value = `#${edited.map((v) => two(v.toString(16))).join('')}`;
  $('rgbLabel').textContent = edited.join(' / ');
  $('colors').hidden = !usesColor(d.mode);
  $('colorPart').hidden = !(d.mode in COLOR_PARTS);
  $('colorPart').querySelectorAll('button').forEach((b, i) => {
    b.textContent = COLOR_PARTS[d.mode]?.[i] ?? '';
    b.setAttribute('aria-pressed', String(b.dataset.part === ui.colorPart));
  });
  $('modeNote').textContent = MODE_NOTES[d.mode];
  document.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s.dataset.c === edited.join())));
  updateButtons();
  updateDirty();
  updateBrightNote();
}

function updateDirty() {
  const d = ui.draft;
  const k = ui.known;
  const differs = (keys) => !k || keys.some((x) => d[x] !== k[x]);
  const dirty = {
    applyColor: differs(['mode']) || (usesColor(d.mode) && d.color.join() !== k.color.join())
      || (d.mode in COLOR_PARTS && d.second.join() !== k.second.join()),
    applyBright: differs(BRIGHT_KEYS),
    applyLdr: differs(['ldr']) || (hasLight() && differs(LIGHT_KEYS)),
    applyTemp: hasTemp() && differs(TEMP_KEYS),
    applyBirth: hasFire() && differs(BIRTH_KEYS),
  };
  for (const [id, v] of Object.entries(dirty)) $(id).classList.toggle('is-dirty', usable() && v);
}

function updateBrightNote() {
  const d = ui.draft;
  const notes = [];
  if (ui.core?.legacy && d.nightBegin <= d.nightEnd) {
    notes.push('Mit der Original-Firmware 6.1 klappt nur ein Nachtzeitraum über Mitternacht (Beginn später als Ende).');
  }
  if (ui.known?.nightMax === null) {
    notes.push('Diese Firmware verrät die gespeicherte Nacht-Helligkeit nicht. Angezeigt sind die Werkseinstellungen.');
  }
  if (d.dayMax === 0 || d.nightMax === 0) notes.push('Mit Maximum 0 bleibt die Uhr dunkel.');
  $('brightNote').hidden = !notes.length;
  $('brightNote').textContent = notes.join(' ');
}

function buildControls() {
  const sw = $('swatches');
  for (const [name, c] of SWATCHES) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.title = name;
    b.setAttribute('aria-label', name);
    b.dataset.c = c.join();
    b.style.setProperty('--c', rgb(c));
    b.addEventListener('click', () => { ui.draft[ui.colorPart] = [...c]; modelChanged(); });
    sw.appendChild(b);
  }
  for (const sel of [$('nightBegin'), $('nightEnd')]) {
    for (let h = 0; h < 24; h++) sel.add(new Option(String(h), String(h)));
  }
  for (let d = 0; d <= 31; d++) $('birthDay').add(new Option(d ? `${d}.` : '–', d));
  ['–', ...MONTHS].forEach((name, m) => $('birthMonth').add(new Option(name, m)));
  $('colorPick').addEventListener('input', (e) => {
    const v = e.target.value;
    ui.draft[ui.colorPart] = [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
    modelChanged();
  });
  document.querySelectorAll('.mode').forEach((btn) => btn.addEventListener('click', () => {
    ui.draft.mode = Number(btn.dataset.mode);
    modelChanged();
  }));
  // Min/max pairs: moving one slider drags the other along so that min never exceeds max
  const pairs = { dayMin: 'dayMax', dayMax: 'dayMin', nightMin: 'nightMax', nightMax: 'nightMin' };
  for (const id of SLIDERS) {
    $(id).addEventListener('input', (e) => {
      const v = Number(e.target.value);
      ui.draft[id] = v;
      const other = pairs[id];
      if (other) {
        if (id.endsWith('Min') && ui.draft[other] < v) ui.draft[other] = v;
        if (id.endsWith('Max') && ui.draft[other] > v) ui.draft[other] = v;
        // Make the preview show the value being dragged: min = dark room, night = jump to a night hour
        ui.room = id.endsWith('Min') ? 'dunkel' : 'hell';
        const wantNight = id.startsWith('night');
        if (wantNight !== nightAt(displayTime().h)) {
          const h = [...Array(24).keys()].map((x) => (x + 12) % 24).find((x) => nightAt(x) === wantNight);
          if (h !== undefined) previewAt(h * 60);
        }
      }
      syncRoom();
      syncControls();
    });
  }
  for (const id of ['nightBegin', 'nightEnd', ...BIRTH_KEYS]) {
    $(id).addEventListener('change', (e) => { ui.draft[id] = Number(e.target.value); syncControls(); });
  }
  $('tempShow').addEventListener('change', (e) => { ui.draft.tempShow = Number(e.target.checked); syncControls(); });
  for (const [type, on] of [['pointerenter', true], ['pointerleave', false], ['focusin', true], ['focusout', false]]) {
    $('cardTemp').addEventListener(type, () => { ui.tempPreview = on; render(); });
  }
  $('scrub').addEventListener('input', (e) => previewAt(Number(e.target.value)));
  $('liveBtn').addEventListener('click', () => previewAt(null));
  $('colorPart').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { ui.colorPart = b.dataset.part; syncControls(); }));
  document.querySelectorAll('[data-room]').forEach((b) => b.addEventListener('click', () => { ui.room = b.dataset.room; syncRoom(); }));

  // Hovering or focusing a section highlights its word on the plate (UHR, TAG, NACHT)
  document.querySelectorAll('[data-words]').forEach((elm) => {
    const cells = elm.dataset.words.split(' ').map((x) => x.split('/').map(Number));
    const on = () => plate.hint(cells);
    const off = () => plate.hint([]);
    elm.addEventListener('pointerenter', on);
    elm.addEventListener('pointerleave', off);
    elm.addEventListener('focusin', on);
    elm.addEventListener('focusout', off);
  });
}

// minutes: preview time in minutes since midnight, null = live
function previewAt(minutes) {
  ui.scrubMin = minutes;
  render();
}

function syncRoom() {
  document.querySelectorAll('[data-room]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.room === ui.room)));
}

// ---------- Connection ----------
let bannerId = 0;
function banner(html, kind = 'info', actions = []) {
  const b = $('banner');
  b.innerHTML = html;
  b.className = `banner ${kind === 'error' ? 'is-error' : ''}`;
  for (const [label, fn] of actions) {
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.style.marginLeft = '12px';
    btn.textContent = label;
    btn.addEventListener('click', fn);
    b.appendChild(btn);
  }
  b.hidden = false;
  return ++bannerId;
}

// With an id from banner(), hides that banner only if no newer one has replaced it
function hideBanner(id = bannerId) {
  if (id === bannerId) $('banner').hidden = true;
}

function setState(s) {
  ui.state = s;
  if (s === 'connecting') ui.overlay = { kind: 'connecting', start: now() };
  else if (ui.overlay?.kind === 'connecting') ui.overlay = null;
  if (s === 'closed') {
    ui.known = null;
    ui.overlay = null;
  }
  $('cardSetup').hidden = s !== 'setup';
  renderConn();
  updateButtons();
  updateDirty();
}

function renderConn() {
  const s = ui.state;
  const body = document.body.classList;
  body.toggle('is-connected', s === 'ready' || s === 'limited' || s === 'setup');
  body.toggle('is-connecting', s === 'connecting' || s === 'flashing');
  const nr = ui.core?.status?.number;
  $('connStatus').textContent = {
    closed: 'Nicht verbunden',
    connecting: 'Verbinde …',
    flashing: 'Firmware wird übertragen …',
    setup: 'Neue Uhr',
    ready: nr !== undefined ? `Verbunden mit Uhr Nr. ${nr}` : 'Verbunden',
    limited: 'Verbunden (eingeschränkt)',
  }[s];
  $('connectBtn').textContent = s === 'closed' ? 'Verbinden' : 'Trennen';
  $('connectBtn').classList.toggle('btn-primary', s === 'closed');
}

function updateButtons() {
  document.querySelectorAll('.needs-conn').forEach((b) => { b.disabled = !usable() || busy(); });
  $('applyColor').disabled ||= !hasMode(ui.draft.mode);
  $('modeOld').hidden = !usable() || !ui.core.status || hasMode(ui.draft.mode);
  for (const id of ['measureBright', 'measureDark']) $(id).disabled ||= !hasLight() || ui.state !== 'ready' || ui.measuring;
  $('applyLdr').disabled ||= ui.measuring;
  $('lightOld').hidden = !usable() || !ui.core.status || hasLight();
  $('applyTemp').disabled ||= !hasTemp();
  $('tempOld').hidden = !usable() || !ui.core.status || hasTemp();
  for (const id of ['applyBirth', 'testFire']) $(id).disabled ||= !hasFire();
  for (const id of ['fireOld', 'smoothOld']) $(id).hidden = !usable() || !ui.core.status || hasFire();
  $('smooth').disabled = usable() && !hasFire();
  $('setupBtn').disabled = ui.state !== 'setup' || busy();
  const locked = !('serial' in navigator) || ui.state === 'connecting' || ui.state === 'flashing';
  $('connectBtn').disabled = locked;
  for (const id of ['flashBtn', 'flashYes']) $(id).disabled = locked || busy();
}

function loadFromClock(s) {
  const d = clone(ui.draft);
  for (const k of SETTINGS) d[k] = s[k] ?? FACTORY[k]; // unreadable values (6.1: night brightness) show the factory default
  if (s.second) d.second = [...s.second];
  if (s.color) d.color = [...s.color]; // null on 6.1 in a colour-cycling mode: the fixed colour cannot be read
  ui.known = clone(d);
  for (const k of SETTINGS) ui.known[k] = s[k] ?? null; // unknown values keep the apply button marked as unsent
  ui.draft = d;
  $('infoNr').textContent = s.number ?? '–';
  $('infoFw').textContent = ui.core.legacy ? '6.1 (Original)' : ui.core.firmware;
  $('infoStarts').textContent = s.startups;
  const hours = s.runtime * 12;
  $('infoRuntime').textContent = hours >= 48 ? `${Math.round(hours / 24).toLocaleString('de-DE')} Tage` : `${hours} h`;
  modelChanged();
  renderConn(); // clock number in the header
}

// After a successful send the clock holds these draft values
function markSent(keys) {
  if (ui.known) for (const k of keys) ui.known[k] = structuredClone(ui.draft[k]);
  updateDirty();
  updateBrightNote();
}

async function connect(port) {
  hideBanner();
  const core = new WordCore(port);
  ui.core = core;
  core.addEventListener('state', (e) => {
    if (ui.core !== core) return; // detached: no longer drives the page
    if (e.detail === 'closed') ui.core = null;
    setState(e.detail);
  });
  core.addEventListener('status', (e) => loadFromClock(e.detail));
  core.addEventListener('busy', () => {
    if (!core.busy && (ui.overlay?.kind === 'reading' || ui.overlay?.kind === 'selftest')) ui.overlay = null;
    updateButtons();
  });
  core.addEventListener('reading', (e) => {
    ui.overlay = { kind: e.detail.cmd === commands.selftest() ? 'selftest' : 'reading', start: e.detail.at };
  });
  core.addEventListener('log', (e) => logLine(e.detail));
  core.addEventListener('lost', () => {
    banner('Die Verbindung zur Uhr wurde unterbrochen. Ist das USB-Kabel noch eingesteckt?', 'error');
  });
  core.addEventListener('timeset', (e) => {
    const err = e.detail.errorMs === null ? null : Math.abs(e.detail.errorMs);
    let text = 'Uhrzeit gesendet.';
    if (err !== null) text = `Gestellt, Abweichung ${err < 1000 ? `${err} ms` : `${(err / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} s`}.`;
    ui.timeMsg = {
      text,
      cls: 'good',
      until: now() + 8000,
    };
  });
  try {
    await core.open();
    if (core.state === 'ready') {
      const id = banner('Verbunden. Solange die Uhr am Computer hängt, leuchtet sie gedimmt. Beim Trennen startet sie neu und läuft normal weiter.');
      setTimeout(() => hideBanner(id), 9000);
    } else if (core.state === 'limited') {
      banner('Verbunden, aber die Uhr hat beim Start den Computer nicht erkannt. Einstellen geht, nur ihre Uhrzeit wird nicht angezeigt.');
    }
  } catch (e) {
    ui.core = null;
    setState('closed');
    banner(e.message, 'error');
  }
}

async function disconnect() {
  const core = ui.core;
  if (!core) return;
  ui.core = null;
  await core.close().catch(() => {});
  setState('closed');
}

// Calls use(port) with the port the user picks
async function choosePort(use, all = false) {
  if (!('serial' in navigator)) return;
  let port;
  try {
    const granted = all ? [] : await navigator.serial.getPorts();
    port = granted.length === 1 ? granted[0] : await navigator.serial.requestPort(all ? {} : { filters: USB_FILTERS });
  } catch (e) {
    if (e.name === 'NotFoundError') {
      if (!all) {
        banner('Keine Uhr ausgewählt. Taucht sie nicht in der Liste auf?', 'info', [['Alle Geräte anzeigen', () => choosePort(use, true)]]);
      }
      return;
    }
    banner(e.message, 'error');
    return;
  }
  use(port);
}

async function updateFirmware(port) {
  let started = false;
  const bar = $('flashProgress');
  try {
    setState('flashing');
    const res = await fetch('firmware/WordCore.hex', { cache: 'no-cache' });
    if (!res.ok) throw new Error('Die Firmware-Datei konnte nicht geladen werden.');
    const image = parseHex(await res.text());
    const core = ui.core;
    ui.core = null;
    await core?.close(false);
    banner('Die Firmware wird übertragen. Bitte das USB-Kabel nicht abziehen.');
    await flash(port, image, (p) => {
      started = true;
      bar.hidden = false;
      bar.value = p;
    });
  } catch (e) {
    setState(ui.core?.state ?? 'closed'); // still connected if only the download failed
    banner(started
      ? `${e.message} Die Aktualisierung ist unvollständig und die Uhr läuft erst wieder, wenn sie gelungen ist. Bitte noch einmal auf „Firmware aktualisieren“ klicken.`
      : e.message, 'error');
    return;
  } finally {
    bar.hidden = true;
  }
  await connect(port);
  if (ui.core) banner(`Die Firmware wurde aktualisiert${ui.core.firmware ? ` (Version ${ui.core.firmware})` : ''}.`);
}

async function run(fn) {
  try {
    return await fn();
  } catch (e) {
    banner(e.message, 'error');
    return undefined;
  }
}

function bindActions() {
  $('connectBtn').addEventListener('click', () => (ui.core ? disconnect() : choosePort(connect)));
  $('setupBtn').addEventListener('click', () => run(async () => {
    ui.overlay = { kind: 'init', start: now() };
    try {
      await ui.core.initialSetup();
    } finally {
      ui.overlay = null;
    }
  }));
  $('syncTime').addEventListener('click', () => run(() => ui.core.setTime({ timechange: clockDst() })));
  $('setManual').addEventListener('click', () => run(async () => {
    const v = $('manualTime').value;
    const m = v.match(/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?/);
    if (!m) throw new Error('Bitte Datum und Uhrzeit eingeben.');
    const target = berlinToMs(...m.slice(1).map((x) => Number(x || 0)));
    await ui.core.setTime({ offsetMs: target - Date.now(), timechange: clockDst() });
  }));
  $('dst').addEventListener('change', (e) => run(async () => {
    ui.draft.timechange = e.target.checked ? 1 : 0;
    if (usable()) {
      await ui.core.setTimechange(e.target.checked);
      markSent(['timechange']);
    }
  }));
  $('smooth').addEventListener('change', (e) => run(async () => {
    ui.draft.smooth = Number(e.target.checked);
    if (usable()) {
      await ui.core.setSmooth(e.target.checked);
      markSent(['smooth']);
    }
  }));
  $('applyColor').addEventListener('click', () => run(async () => {
    const d = ui.draft;
    if (d.mode === 0) await ui.core.setColor(d.color);
    else if (d.mode in COLOR_PARTS) await ui.core.setTwoColors(d.mode, d.color, d.second);
    else await ui.core.setMode(d.mode);
    markSent(['mode', 'color', 'second']);
  }));
  $('applyBright').addEventListener('click', () => run(async () => {
    await ui.core.setBrightness(ui.draft);
    markSent(BRIGHT_KEYS);
  }));
  for (const [id, key] of [['measureBright', 'lightBright'], ['measureDark', 'lightDark']]) {
    $(id).addEventListener('click', () => run(async () => {
      ui.measuring = true;
      syncControls();
      try {
        ui.draft[key] = await ui.core.measureLight();
      } finally {
        ui.measuring = false;
        syncControls();
      }
    }));
  }
  $('clearLight').addEventListener('click', () => {
    for (const k of LIGHT_KEYS) ui.draft[k] = null;
    syncControls();
  });
  $('applyLdr').addEventListener('click', () => run(async () => {
    const { lightDark: dark, lightBright: bright, ldr } = ui.draft;
    if ((dark === null) !== (bright === null)) throw new Error(`Bitte auch im ${dark === null ? 'dunklen' : 'hellen'} Raum messen.`);
    if (dark !== null && bright < dark + 20) throw new Error('Hell und dunkel liegen zu nah beieinander. Bitte mit deutlicherem Unterschied neu messen.');
    hideBanner();
    if (hasLight() && LIGHT_KEYS.some((k) => ui.draft[k] !== ui.known[k])) {
      await ui.core.setLight(dark, bright);
      markSent(LIGHT_KEYS);
    }
    if (ldr !== ui.known?.ldr) {
      await ui.core.setLdr(ldr);
      markSent(['ldr']);
    }
  }));
  $('applyTemp').addEventListener('click', () => run(async () => {
    await ui.core.setTemperature(ui.draft);
    markSent(TEMP_KEYS);
  }));
  $('applyBirth').addEventListener('click', () => run(async () => {
    const { birthDay: d, birthMonth: m } = ui.draft;
    // 2024 is a leap year, so 29 February is accepted
    if (Boolean(d) !== Boolean(m) || d > new Date(2024, m, 0).getDate()) throw new Error('Bitte einen gültigen Tag und Monat wählen, oder beide auf „–“ stellen.');
    hideBanner();
    await ui.core.setBirthday(ui.draft);
    markSent(BIRTH_KEYS);
  }));
  $('testFire').addEventListener('click', () => run(() => ui.core.testFireworks()));
  $('selftestBtn').addEventListener('click', () => run(async () => {
    const box = $('selftestResult');
    box.hidden = false;
    box.innerHTML = '<span class="tag">Läuft, etwa 30 Sekunden …</span>';
    const r = await ui.core.selftest();
    const ldr = { LDROK: ['Lichtsensor OK', 'ok'], LDRTH: ['Lichtsensor: sehr hell / Kurzschluss?', 'bad'], LDRTL: ['Lichtsensor: sehr dunkel / nicht angeschlossen?', 'bad'], PROBLEM: ['Lichtsensor: Problem', 'bad'] }[r.ldr] ?? ['Lichtsensor: keine Antwort', 'bad'];
    const rtc = r.rtc === 'RTCOK' ? ['Echtzeituhr OK', 'ok'] : ['Echtzeituhr nicht gestellt', 'bad'];
    box.innerHTML = [ldr, rtc].map(([t, c]) => `<span class="tag ${c}">${t}</span>`).join('');
  }));
  $('factoryBtn').addEventListener('click', () => { $('confirmReset').hidden = false; });
  $('confirmNo').addEventListener('click', () => { $('confirmReset').hidden = true; });
  $('confirmYes').addEventListener('click', () => run(async () => {
    $('confirmReset').hidden = true;
    await ui.core.factoryReset();
  }));
  $('flashBtn').addEventListener('click', () => { $('confirmFlash').hidden = false; });
  $('flashNo').addEventListener('click', () => { $('confirmFlash').hidden = true; });
  $('flashYes').addEventListener('click', () => {
    $('confirmFlash').hidden = true;
    if (ui.core) updateFirmware(ui.core.port);
    else choosePort(updateFirmware);
  });
  $('rawForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('raw').value.trim();
    if (!v) return;
    $('raw').value = '';
    run(() => ui.core.command(v, { label: 'Befehl' }));
  });
  window.addEventListener('beforeunload', (e) => { if (ui.state === 'flashing') e.preventDefault(); });
  window.addEventListener('pagehide', () => { ui.core?.close(); });
}

// ---------- Console ----------
// Log lines are added in batches because the clock prints many at once when it starts
const LOG_MAX = 400;
const logQueue = [];
function logLine({ text, dir }) {
  if (!logQueue.length) setTimeout(flushLog, 50);
  logQueue.push({ text, dir });
}

function flushLog() {
  const pre = $('log');
  const nearBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 30;
  const frag = document.createDocumentFragment();
  for (const { text, dir } of logQueue.splice(0).slice(-LOG_MAX)) {
    const span = document.createElement('span');
    span.className = dir === 'out' ? 'out' : dir === 'error' ? 'err' : '';
    span.textContent = `${dir === 'out' ? '→ ' : ''}${text}\n`;
    frag.appendChild(span);
  }
  pre.appendChild(frag);
  while (pre.childNodes.length > LOG_MAX) pre.firstChild.remove();
  if (nearBottom) pre.scrollTop = pre.scrollHeight;
}

// ---------- Start ----------
buildControls();
bindActions();
modelChanged();
setState('closed');
{
  const f = berlinFields(Date.now());
  $('manualTime').value = `${f.y}-${two(f.mo)}-${two(f.d)}T${hm(f.h, f.mi)}`;
}
if (!('serial' in navigator)) {
  banner(window.isSecureContext
    ? 'Dieser Browser kann nicht per USB mit der Uhr sprechen. Nimm Chrome, Edge oder Firefox (ab Version 151) am Computer. Die Vorschau funktioniert trotzdem.'
    : 'Web Serial braucht eine sichere Verbindung (https). Die Vorschau funktioniert trotzdem.');
}
render();
setInterval(render, 200);
