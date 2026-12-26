// Mode 1 walks around the colour wheel starting at red (R + G + B stays 255). ColorCycle() only works
// from a point on that wheel, so the cycle always starts here.
void startColorCycle() {
  R = 255;
  G = 0;
  B = 0;
}

void ColorCycle() {
  if (R > 0 && B == 0) {
    R -= 1;
    G += 1;
  }
  if (G > 0 && R == 0) {
    G -= 1;
    B += 1;
  }
  if (B > 0 && G == 0) {
    R += 1;
    B -= 1;
  }
}

// Mode 3 rainbow, top to bottom: one colour per matrix row (row = LED index / 11)
const byte ROW_COLORS[11][3] = {
  {255, 0, 0},
  {186, 69, 0},
  {117, 138, 0},
  {48, 207, 0},
  {0, 234, 21},
  {0, 165, 90},
  {0, 96, 159},
  {0, 27, 228},
  {42, 0, 213},
  {111, 0, 144},
  {180, 0, 75}
};

// Mode 4 daylight: colours at certain times {hour, R, G, B}, blended in between
const byte DAYLIGHT[][4] = {
  {0, 255, 60, 0},
  {5, 255, 60, 0},
  {8, 255, 170, 90},
  {12, 200, 220, 255},
  {16, 200, 220, 255},
  {19, 255, 147, 41},
  {22, 255, 60, 0},
  {24, 255, 60, 0}
};

// Mode 7 temperature: colours at certain degrees {degrees, R, G, B}, blended in between
const byte TEMPERATURES[][4] = {
  {5, 0, 0, 255},
  {16, 0, 180, 255},
  {20, 0, 255, 100},
  {23, 255, 180, 0},
  {27, 255, 50, 0},
  {32, 255, 0, 0}
};

// Sets R, G and B from a colour table. value is in units of the first column divided by scale;
// outside the table the first or last colour applies.
void tableColor(const byte table[][4], byte rows, int value, byte scale) {
  value = constrain(value, table[0][0] * scale, table[rows - 1][0] * scale);
  byte k = 1;
  while (k < rows - 1 && value >= table[k][0] * scale) {
    k++;
  }
  int from = table[k - 1][0] * scale, to = table[k][0] * scale;
  R = map(value, from, to, table[k - 1][1], table[k][1]);
  G = map(value, from, to, table[k - 1][2], table[k][2]);
  B = map(value, from, to, table[k - 1][3], table[k][3]);
}

void startColor() { // Before drawing: colour of the first LED in mode 2, of all LEDs in modes 4 and 7
  if (enableColorCycle == 2) {
    R = 255;
    G = 0;
    B = 0;
  }
  else if (enableColorCycle == 4) {
    tableColor(DAYLIGHT, sizeof(DAYLIGHT) / 4, stunde * 60 + minute, 60);
  }
  else if (enableColorCycle == 7) {
    tableColor(TEMPERATURES, sizeof(TEMPERATURES) / 4, readTemperature() + temperatureOffset, 1);
  }
}

int mixColor(byte channel, byte tenths) { // Fixed colour with the given share of the second colour
  int first = EEPROM.read(EE_RED + channel);
  return first + (EEPROM.read(EE_SECOND_RED + channel) - first) * tenths / 10;
}

// Colour for LED pos: mode 2 steps the colour per LED, mode 3 uses the colour of its row,
// modes 5 and 6 mix the fixed and the second colour
void ColorLEDCycle(byte pos) {
  if (enableColorCycle == 2) {
    if (R > 0 && B == 0) {
      R = R - 64;
      G = G + 64;
    }
    if (G > 0 && R == 0) {
      G = G - 64;
      B = B + 64;
    }
    if (B > 0 && G == 0) {
      R = R + 64;
      B = B - 64;
    }
    if (R > 255) {
      G = R - 255;
      R = 255;
    }
    if (G > 255) {
      B = G - 255;
      G = 255;
    }
    if (B > 255) {
      R = B - 255;
      B = 255;
    }

    if (0 > R) {
      G = 255 - (R * -1);
      R = 0;
    }
    if (0 > G) {
      B = 255 - (G * -1);
      G = 0;
    }
    if (0 > B) {
      R = 255 - (B * -1);
      B = 0;
    }
  }
  
  else if (enableColorCycle == 3) {
    if (pos <= 120) {
      R = ROW_COLORS[pos / 11][0];
      G = ROW_COLORS[pos / 11][1];
      B = ROW_COLORS[pos / 11][2];
    }
  }

  else if (enableColorCycle == 5 || enableColorCycle == 6) {
    byte tenths = 0;
    if (enableColorCycle == 5) {
      tenths = (pos >= 48 && pos <= 117) ? 10 : 0; // LEDs of the hour words
    }
    else if (pos <= 120) {
      tenths = pos / 11; // Row
    }
    else if (pos == 121 || pos == 124) { // Bottom corners
      tenths = 10;
    }
    R = mixColor(0, tenths);
    G = mixColor(1, tenths);
    B = mixColor(2, tenths);
  }
}

void LED_Routine() {
  if (minute != lastminute || update_leds == true) {
    bool smooth = smoothMinutes && !update_leds; // Redraws after commands stay immediate
    update_leds = false;
    lupdate_leds = true; // Only for the debug output
    if (smooth) {
      blendToTime(500, applied_value);
    }
    else {
      drawTime();
      FastLED.show();
    }
  }
}

// Dissolves the current picture into the time, and the brightness from fromBrightness into applied_value
void blendToTime(int duration, int fromBrightness) {
  CRGB target[NUM_LEDS];
  byte steps = duration / 20;
  memcpy(target, leds, sizeof(leds));
  drawTime();
  for (byte k = 0; k < NUM_LEDS; k++) {
    CRGB old = target[k];
    target[k] = leds[k];
    leds[k] = old;
  }
  unsigned long start = millis();
  for (byte k = 1; k <= steps; k++) {
    for (byte led = 0; led < NUM_LEDS; led++) { // Not with nblend(): it overflows on the ATmega328P
      for (byte c = 0; c < 3; c++) {
        leds[led][c] += (target[led][c] - leds[led][c]) / (steps + 1 - k); // The last step reaches the target exactly
      }
    }
    FastLED.setBrightness(fromBrightness + (applied_value - fromBrightness) * k / steps);
    FastLED.show();
    while (millis() - start < k * 20UL) {} // 20 ms per step including the calculation
  }
}

void drawTime() { // Puts the time into leds without showing it
  FastLED.clear();
  int modMinute = minute % 5; // 0-4 extra minutes, shown by the corner LEDs
  int cMinute = minute - modMinute;
  // From :25 on, the next hour is shown ("FUENF VOR HALB ZWEI" at 1:25)
  int cStunde = stunde;
  if (minute >= 25) {
    if (stunde == 0 || stunde == 12 || stunde == 24) {
      cStunde = 1;
    }
    else {
      cStunde = stunde + 1;
    }
  }
  if (enableColorCycle == 1 && minute != lastminute) {
    ColorCycle(); // One step per minute; a redraw after a command does not advance the cycle
  }
  startColor();
  ESIST();
  if (cMinute == 5 || cMinute == 25 || cMinute == 35 || cMinute == 55) {
    FUENF();
  }
  if (cMinute == 20 || cMinute == 40) {
    ZWANZIG();
  }
  if (cMinute == 10 || cMinute == 50) {
    ZEHN();
  }
  if (cMinute == 15 || cMinute == 45) {
    VIERTEL();
  }
  if (cMinute == 25 || cMinute == 40 || cMinute == 45 || cMinute == 50 || cMinute == 55) {
    VOR();
  }
  if (cMinute == 5 || cMinute == 10 || cMinute == 15 || cMinute == 20 || cMinute == 35) {
    NACH();
  }
  if (cMinute == 25 || cMinute == 30 || cMinute == 35) {
    HALB();
  }

  if (cStunde % 12 == 1 && cMinute == 0) {
    EIN(); // "EIN UHR", not "EINS UHR"
  }
  else {
    HOUR(cStunde); // 0/12/24 -> ZWOELF, 1/13 -> EINS, ...
  }
  if (cMinute == 0) {
    UHR();
  }
  if (modMinute == 1) {
    RAND1();
  }
  else if (modMinute == 2) {
    RAND2();
  }
  else if (modMinute == 3) {
    RAND3();
  }
  else if (modMinute == 4) {
    RAND4();
  }
  lastminute = minute;
}
