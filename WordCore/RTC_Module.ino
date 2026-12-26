void RTCRead() {
  dt = clock.getDateTime();
  
  jahr = dt.year;
  monat = dt.month;
  datum = dt.day;
  stunde = dt.hour;
  minute = dt.minute;
  sekunde = dt.second;
  if (RTC_Check() == true) {
    if (!rtcError) { // Count each outage once; counting every loop would wear out the EEPROM
      rtcError = true;
      EEPROM.update(EE_RTC_FAILURES, EEPROM.read(EE_RTC_FAILURES) + 1);
    }
  }
  else if (rtcError) {
    rtcError = false;
    update_leds = true; // Redraw the time right away after the error display
  }
  if (summertime_EU() == true) {nextHour();} // The RTC keeps CET; add the summer hour
}

// Holds the loop during the last 2 s of a minute, so that the display changes exactly on the minute
// although loop() only runs every 1.5 s. A command from the PC ends the wait.
void waitForMinute() {
  RTCRead();
  if (rtcError || sekunde < 58) {
    return;
  }
  byte current = minute;
  for (byte k = 0; k < 110 && minute == current && Serial.available() < 13; k++) { // Limited in case the RTC stops
    delay(20);
    RTCRead();
  }
}

void nextHour() { // Carries up to the year
  if (++stunde < 24) {
    return;
  }
  stunde = 0;
  if (++datum > daysInMonth(monat, jahr)) {
    datum = 1;
    if (++monat > 12) {
      monat = 1;
      jahr++;
    }
  }
}

bool summertime_EU() {
  if (enableTimechange != 1) {
    return false; // Summer time switching off, or an invalid EEPROM value
  }
  byte tzHours = 1;
  // Summer time: last Sunday in March to last Sunday in October, switching at 01:00 UTC
  if (monat<3 || monat>10) return false;
  if (monat>3 && monat<10) return true;
  if ((monat==3 && (stunde + 24 * datum)>=(1 + tzHours + 24*(31 - (5 * jahr /4 + 4) % 7))) || (monat==10 && (stunde + 24 * datum)<(1 + tzHours + 24*(31 - (5 * jahr /4 + 1) % 7))))
    return true;
  else
    return false;
}

bool RTC_Check() { // Returns true if the RTC has no valid time
  // A missing or broken RTC reads as 0xFF bytes, i.e. 165 in every field (year 2165), so check every range
  return jahr <= 2015 || jahr > 2099 || // Before 2016 means "not set", as in the original self-test
         monat < 1 || monat > 12 || datum < 1 || datum > 31 ||
         stunde > 23 || minute > 59 || sekunde > 59;
}
