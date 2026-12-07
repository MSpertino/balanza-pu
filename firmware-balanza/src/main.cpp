#include <Arduino.h>
#include <Adafruit_NeoPixel.h>
#include <HX711.h>
#include <Preferences.h>
#include <math.h>
#include <stdio.h>

// Pines confirmados fisicamente segun el diagrama de Lionel.
constexpr int PIN_DOUT = 22;
constexpr int PIN_SCK = 23;
constexpr int PIN_LED_STRIP = 25; // Datos de la tira direccionable.
constexpr int LED_COUNT = 14;
constexpr unsigned long BUTTON_DEBOUNCE_MS = 30;
bool buttonPressed = false;
bool buttonCandidate = false;
unsigned long buttonChangedAt = 0;
constexpr size_t WINDOW = 11; // Menor latencia sin eliminar el filtro anti-picos.
constexpr double DISPLAY_SMOOTHING = 0.35; // Respuesta más rápida del peso mostrado.
constexpr float STABLE_RANGE_G = 1.0f; // Umbral inicial, no precision certificada.
HX711 scale;
Adafruit_NeoPixel ledStrip(14, PIN_LED_STRIP, NEO_GRB + NEO_KHZ800);
Preferences settings;
long samples[WINDOW] = {};
size_t sampleCount = 0, sampleIndex = 0;
long zeroOffset = 0;
float countsPerGram = 0;
bool tared = false;
bool ledProfileActive = false;
float ledMinimumGrams = 0;
float ledTargetGrams = 0;
float ledMaximumGrams = 0;
int ledLit = 0;
double ledDisplayGrams = 0;
double smoothedRaw = 0;
bool smoothedRawReady = false;
enum class Operation { None, Tare, Calibrate };
Operation operation = Operation::None;
int collected = 0;
int64_t sum = 0;
float referenceGrams = 0;
unsigned long operationStarted = 0, lastSample = 0, lastReport = 0;
String command;

void updateButton(unsigned long now) {
  (void)now;
  buttonPressed = false;
}

void event(const char *name) {
  Serial.printf("{\"event\":\"%s\"}\n", name);
}

// Diagnostic manual read: expose the 24 HX711 bits in hexadecimal.
bool readHx711Manual(long &raw, uint32_t &bits) {
  unsigned long started = millis();
  while (digitalRead(PIN_DOUT) == HIGH) {
    if (millis() - started > 100) return false;
    delayMicroseconds(10);
  }
  bits = 0;
  for (int i = 0; i < 24; ++i) {
    digitalWrite(PIN_SCK, HIGH);
    delayMicroseconds(1);
    bits = (bits << 1) | (digitalRead(PIN_DOUT) ? 1U : 0U);
    digitalWrite(PIN_SCK, LOW);
    delayMicroseconds(1);
  }
  // Pulse 25 selects channel A, gain 128 for the next conversion.
  digitalWrite(PIN_SCK, HIGH);
  delayMicroseconds(1);
  digitalWrite(PIN_SCK, LOW);
  delayMicroseconds(1);
  uint32_t signedBits = bits;
  if (signedBits & 0x800000U) signedBits |= 0xFF000000U;
  raw = static_cast<long>(static_cast<int32_t>(signedBits));
  return true;
}

// Filtra picos eléctricos sin ocultar el raw original.
// Ordena la ventana y promedia solo las muestras centrales.
long filteredRaw() {
  long ordered[WINDOW] = {};
  for (size_t i = 0; i < WINDOW; ++i) ordered[i] = samples[i];
  for (size_t i = 1; i < WINDOW; ++i) {
    long value = ordered[i];
    size_t j = i;
    while (j > 0 && ordered[j - 1] > value) {
      ordered[j] = ordered[j - 1];
      --j;
    }
    ordered[j] = value;
  }
  int64_t centralSum = 0;
  for (size_t i = 2; i < WINDOW - 2; ++i) centralSum += ordered[i];
  return static_cast<long>(centralSum / static_cast<int64_t>(WINDOW - 4));
}

void showRelativeLoad(long raw) {
  ledStrip.clear();
  ledLit = 0;
  ledDisplayGrams = 0;
  if (!tared || !ledProfileActive || !isfinite(countsPerGram) || fabsf(countsPerGram) <= 0.000001f) {
    ledStrip.show();
    return;
  }

  double grams = (static_cast<double>(raw) - zeroOffset) / countsPerGram;
  if (!isfinite(grams)) grams = 0;
  grams = max(0.0, grams);
  ledDisplayGrams = grams;
  double visualMaximum = max(static_cast<double>(ledMaximumGrams), static_cast<double>(ledTargetGrams) * 2.0);
  int lit = visualMaximum > 0 ? static_cast<int>(lround((grams / visualMaximum) * LED_COUNT)) : 0;
  lit = constrain(lit, 0, LED_COUNT);
  ledLit = lit;

  uint32_t color = grams < ledMinimumGrams
    ? ledStrip.Color(255, 100, 0)
    : grams <= ledMaximumGrams
      ? ledStrip.Color(0, 255, 0)
      : ledStrip.Color(255, 0, 0);
  for (int i = 0; i < lit; ++i) {
    ledStrip.setPixelColor(i, color);
  }
  ledStrip.show();
}

void startOperation(Operation next) {
  operation = next;
  collected = 0;
  sum = 0;
  operationStarted = millis();
  sampleCount = 0;
  smoothedRawReady = false;
  event(next == Operation::Tare ? "tare_started" : "calibration_started");
}

void handleCommand(String input) {
  input.trim();
  if (!input.length()) return;
  if (input.startsWith("L ") || input.startsWith("l ")) {
    float minimum = 0, target = 0, maximum = 0;
    int parsed = sscanf(input.c_str() + 2, "%f %f %f", &minimum, &target, &maximum);
    if (parsed == 3 && isfinite(minimum) && isfinite(target) && isfinite(maximum) && minimum >= 0 && target > 0 && maximum >= target) {
      ledMinimumGrams = minimum;
      ledTargetGrams = target;
      ledMaximumGrams = maximum;
      ledProfileActive = true;
      event("led_profile_set");
    } else {
      ledProfileActive = false;
      ledStrip.clear();
      ledStrip.show();
      event("led_profile_cleared");
    }
    return;
  }
  if (operation != Operation::None) { event("busy"); return; }
  if (input == "T" || input == "t") {
    startOperation(Operation::Tare);
  } else if (input.startsWith("C ") || input.startsWith("c ")) {
    if (!tared) { event("tare_required"); return; }
    const char *value = input.c_str() + 2;
    char *end = nullptr;
    referenceGrams = strtof(value, &end);
    if (end == value || *end != '\0' || !isfinite(referenceGrams) || referenceGrams <= 0) {
      event("invalid_reference_grams"); return;
    }
    startOperation(Operation::Calibrate);
  } else if (input.length()) {
    event("commands_T_or_C_space_grams");
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_LED_STRIP, OUTPUT);
  digitalWrite(PIN_LED_STRIP, LOW);
  ledStrip.begin();
  ledStrip.clear();
  ledStrip.show();
  ledStrip.fill(ledStrip.Color(40, 0, 0));
  ledStrip.show();
  delay(1000);
  ledStrip.clear();
  ledStrip.show();
  pinMode(PIN_SCK, OUTPUT);
  digitalWrite(PIN_SCK, LOW);
  pinMode(PIN_DOUT, INPUT_PULLUP);
  Serial.printf("{\"event\":\"hx711_pin_probe\",\"dout_pullup\":%s}\n", digitalRead(PIN_DOUT) == LOW ? "LOW" : "HIGH");
  settings.begin("balanza", false);
  countsPerGram = settings.getFloat("counts_g", 0);
  if (!isfinite(countsPerGram)) countsPerGram = 0;
  scale.begin(PIN_DOUT, PIN_SCK);
  lastSample = millis();
  event("ready_tare_empty_scale_with_T");
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n' || c == '\r') { handleCommand(command); command = ""; }
    else if (command.length() < 64) command += c;
    else { command = ""; event("command_too_long"); }
  }
  unsigned long now = millis();
  updateButton(now);
  if (operation != Operation::None && now - operationStarted > 5000) {
    operation = Operation::None;
    event("operation_timeout");
  }
  bool hx711Ready = scale.is_ready();
  if (hx711Ready) {
    // Diagnóstico temporal: DOUT debería estar LOW cuando hay una muestra lista.
    int doutLevel = digitalRead(PIN_DOUT);
    long raw = 0;
    uint32_t rawBits = 0;
    if (!readHx711Manual(raw, rawBits)) {
      if (now - lastReport >= 100) {
        lastReport = now;
        Serial.printf("{\"hx711_ready\":true,\"dout_before_read\":\"%s\",\"dout_after_read\":\"%s\",\"g\":null,\"raw\":null,\"stable\":false,\"error\":\"manual_read_timeout\"}\n", doutLevel == LOW ? "LOW" : "HIGH", digitalRead(PIN_DOUT) == LOW ? "LOW" : "HIGH");
      }
      delay(1);
      return;
    }
    int doutAfterRead = digitalRead(PIN_DOUT);
    lastSample = now;
    if (raw <= -8388607L || raw >= 8388606L) {
      operation = Operation::None;
      sampleCount = 0;
      if (now - lastReport >= 100) {
        lastReport = now;
        Serial.printf("{\"hx711_ready\":true,\"dout_before_read\":\"%s\",\"dout_after_read\":\"%s\",\"raw_hex\":\"0x%06lX\",\"g\":null,\"raw\":%ld,\"stable\":false,\"btn\":%s,\"error\":\"hx711_saturated\"}\n", doutLevel == LOW ? "LOW" : "HIGH", doutAfterRead == LOW ? "LOW" : "HIGH", static_cast<unsigned long>(rawBits), raw, buttonPressed ? "true" : "false");
      }
      delay(1);
      return;
    }
    samples[sampleIndex] = raw;
    sampleIndex = (sampleIndex + 1) % WINDOW;
    if (sampleCount < WINDOW) ++sampleCount;
    long filtered = sampleCount == WINDOW ? filteredRaw() : raw;
    if (!smoothedRawReady) {
      smoothedRaw = filtered;
      smoothedRawReady = true;
    } else {
      smoothedRaw += DISPLAY_SMOOTHING * (static_cast<double>(filtered) - smoothedRaw);
    }
    long displayRaw = static_cast<long>(lround(smoothedRaw));
    showRelativeLoad(displayRaw);
    if (operation != Operation::None) {
      sum += raw;
      if (++collected == static_cast<int>(WINDOW)) {
        long average = static_cast<long>(sum / WINDOW);
        if (operation == Operation::Tare) {
          zeroOffset = average;
          tared = true;
          event("tare_done");
        } else {
          float factor = (static_cast<double>(average) - zeroOffset) / referenceGrams;
          if (isfinite(factor) && fabsf(factor) > 0.000001f) {
            countsPerGram = factor;
            if (settings.putFloat("counts_g", factor) == sizeof(float)) event("calibration_saved");
            else event("calibration_active_but_not_saved");
          } else event("calibration_failed_no_signal");
        }
        operation = Operation::None;
        sampleCount = 0;
      }
    }
    if (now - lastReport >= 100) {
      lastReport = now;
      bool calibrated = countsPerGram != 0;
      bool valid = calibrated && tared && operation == Operation::None;
      bool stable = false;
      if (valid && sampleCount == WINDOW) {
        long low = samples[0], high = samples[0];
        for (size_t i = 1; i < WINDOW; ++i) {
          if (samples[i] < low) low = samples[i];
          if (samples[i] > high) high = samples[i];
        }
        stable = (static_cast<double>(high) - low) / fabsf(countsPerGram) <= STABLE_RANGE_G;
      }
      Serial.printf("{\"hx711_ready\":true,\"dout_before_read\":\"%s\",\"dout_after_read\":\"%s\",\"raw_hex\":\"0x%06lX\",\"g\":", doutLevel == LOW ? "LOW" : "HIGH", doutAfterRead == LOW ? "LOW" : "HIGH", static_cast<unsigned long>(rawBits));
      if (valid) Serial.print((static_cast<double>(displayRaw) - zeroOffset) / countsPerGram, 2);
      else Serial.print("null");
      Serial.printf(",\"raw\":%ld,\"filtered_raw\":%ld,\"display_raw\":%ld,\"stable\":%s,\"btn\":%s,\"calibrated\":%s,\"tared\":%s,\"led_profile\":%s,\"led_lit\":%d,\"led_grams\":%.2f}\n",
                    raw, filtered, displayRaw, stable ? "true" : "false", buttonPressed ? "true" : "false", calibrated ? "true" : "false", tared ? "true" : "false", ledProfileActive ? "true" : "false", ledLit, ledDisplayGrams);
    }
  } else if (now - lastSample >= 2000 && now - lastReport >= 1000) {
    lastReport = now;
    Serial.printf("{\"hx711_ready\":false,\"dout\":\"%s\",\"g\":null,\"raw\":null,\"stable\":false,\"btn\":%s,\"error\":\"hx711_timeout\"}\n", digitalRead(PIN_DOUT) == LOW ? "LOW" : "HIGH", buttonPressed ? "true" : "false");
  }
  delay(1);
}
