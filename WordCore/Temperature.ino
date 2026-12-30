// Temperature display: for 10 s every ten minutes the matrix shows the reading of the DS3231's built-in
// sensor in whole degrees. The sensor sits inside the case and is only accurate to +-3 degrees, so a
// correction set on the website is added.

// Digits as 5x7 pixels, top row first; the lowest bit is the rightmost column
const byte DIGITS[10][7] PROGMEM = {
  {14, 17, 17, 17, 17, 17, 14},
  {4, 12, 4, 4, 4, 4, 14},
  {14, 17, 1, 2, 4, 8, 31},
  {14, 17, 1, 6, 1, 17, 14},
  {2, 6, 10, 18, 31, 2, 2},
  {31, 16, 30, 1, 1, 17, 14},
  {14, 16, 16, 30, 17, 17, 14},
  {31, 1, 2, 4, 8, 8, 8},
  {14, 17, 17, 14, 17, 17, 14},
  {14, 17, 17, 15, 1, 1, 14}
};

int readTemperature() { // Whole degrees, rounded, without the correction
  return floor(clock.readTemperature() + 0.5);
}

// Shows the temperature if it is due. Returns false if the time should be shown instead.
bool Temperature_Routine() {
  if (!showTemperature || minute % 10 != 0 || sekunde < 30 || sekunde >= 40) {
    return false;
  }
  int value = readTemperature() + temperatureOffset;
  if (value < -9 || value > 99) {
    return false;
  }
  drawTemperature(value);
  update_leds = true; // Redraw the time afterwards
  return true;
}

void drawTemperature(int value) {
  unsigned int rows[11] = {3, 3}; // One bit per column. The degree sign is always in the top right corner
  for (byte k = 0; k < 7; k++) {
    rows[k + 3] = pgm_read_byte(&DIGITS[abs(value) % 10][k]);
    if (value >= 10) {
      rows[k + 3] |= pgm_read_byte(&DIGITS[value / 10][k]) << 6;
    }
  }
  if (value < 0) {
    rows[6] |= 14 << 6; // Minus sign in place of the tens
  }
  CRGB color = CRGB::White; // In modes without one chosen text colour
  if (enableColorCycle == 0 || enableColorCycle == 5) {
    color = CRGB(EEPROM.read(EE_RED), EEPROM.read(EE_GREEN), EEPROM.read(EE_BLUE));
  }
  FastLED.clear();
  for (byte row = 0; row < 11; row++) {
    for (byte col = 0; col < 11; col++) {
      if (rows[row] & (1 << (10 - col))) {
        leds[matrixLed(row, col)] = color;
      }
    }
  }
  FastLED.show();
}
