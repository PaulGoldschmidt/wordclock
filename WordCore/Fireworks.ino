// Fireworks on New Year's Eve and on the birthday set on the website: rockets rise on the letter matrix and
// burst into rings of sparks. They run on every full hour of the day and for a full minute at midnight,
// i.e. when the new year or the birthday begins.

struct Rocket {
  byte col, top, hue; // Column, row of the burst, colour
  int8_t step;        // Below 0: waiting. From 0: rising one row per step, then bursting
};

const byte FIREWORKS_SECONDS = 20;

byte fireworksDuration() { // In seconds for the current hour, 0 = none
  bool birthday = datum == birthdayDay && monat == birthdayMonth;
  if (stunde == 0) {
    return birthday || (datum == 1 && monat == 1) ? 60 : 0;
  }
  return birthday || (datum == 31 && monat == 12) ? FIREWORKS_SECONDS : 0;
}

// Holds the loop during the last seconds before fireworks so that they start exactly on the hour
void waitForFireworks() {
  if (minute != 59 || sekunde < 55) {
    return;
  }
  nextHour();
  bool due = fireworksDuration() > 0;
  RTCRead(); // Back to the current time
  for (byte k = 0; due && k < 255 && minute == 59; k++) { // Limited to about 5 s in case the RTC stops
    delay(20);
    RTCRead();
  }
}

void Fireworks_Routine() {
  byte duration = fireworksDuration();
  if (minute == 0 && sekunde < duration) {
    fireworks(duration - sekunde);
  }
}

void fireworks(byte seconds) {
  Rocket rockets[3] = {{0, 0, 0, -1}, {0, 0, 0, -9}, {0, 0, 0, -17}};
  unsigned long start = millis();
  unsigned long elapsed = 0;
  FastLED.setBrightness(isNight() ? brightness_maxNT : brightness_maxDT);
  FastLED.clear();
  update_leds = true; // Redraw the time afterwards
  while (elapsed < seconds * 1000UL) {
    if (Serial.available() > 0) { // A command ends the show
      return;
    }
    fadeToBlackBy(leds, NUM_LEDS, 100);
    for (byte k = 0; k < 3; k++) {
      drawRocket(rockets[k], elapsed + 800 < seconds * 1000UL); // The last rockets burn out before the end
    }
    FastLED.show();
    delay(60);
    elapsed = millis() - start;
  }
  RTCRead();
  if (!rtcError) {
    int brightnessNow = FastLED.getBrightness();
    LDR(); // Chooses applied_value for the time display; without a fade, as update_leds is set
    blendToTime(2000, brightnessNow);
  }
}

void drawRocket(struct Rocket &r, bool launch) {
  if (++r.step < 0) {
    return;
  }
  if (r.step == 0) {
    if (!launch) {
      r.step = -1;
      return;
    }
    r.col = random8(2, 9);
    r.top = random8(2, 6);
    r.hue = random8();
  }
  int8_t radius = r.step - (10 - r.top);
  if (radius < 0) {
    leds[matrixLed(10 - r.step, r.col)] = CRGB(255, 140, 40);
    return;
  }
  for (int8_t row = 0; row < 11; row++) {
    for (int8_t col = 0; col < 11; col++) {
      int distance = (row - r.top) * (row - r.top) + (col - r.col) * (col - r.col); // Squared
      if (distance >= radius * (radius - 1) && distance <= radius * (radius + 1) &&
          (radius < 3 || random8() < 140)) { // The outer rings break up into sparks
        leds[matrixLed(row, col)] = CHSV(r.hue, radius == 0 ? 0 : 240, 255); // White flash, then colour
      }
    }
  }
  if (radius == 4) {
    r.step = -random8(3, 12); // Pause before the next launch
  }
}
