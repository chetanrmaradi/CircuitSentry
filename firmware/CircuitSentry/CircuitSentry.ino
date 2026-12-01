/*
  CircuitSentry - Real ESP32 Hardware Firmware (Arduino IDE)
  Three-zone PCB voltage monitoring with Wi-Fi + HTTPS telemetry to Render.

  Board: ESP32 Dev Module / DOIT ESP32 DEVKIT V1
  ADC Pins (ADC1 - safe to use while Wi-Fi is active):
    Zone A -> GPIO 34 (input-only)
    Zone B -> GPIO 35 (input-only)
    Zone C -> GPIO 32
  Status LEDs (with 220-ohm series resistors to GND):
    Red Fault LED    -> GPIO 26
    Green Normal LED -> GPIO 25

  SAFETY:
    - Never apply more than 3.3 V to any ESP32 GPIO/ADC pin.
    - Never connect mains AC voltage directly to the ESP32.
    - Use a voltage divider and clamping protection for external circuits > 3.3 V.
*/

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <math.h>

// ---------- Wi-Fi Configuration (2.4 GHz only for ESP32) ----------
// Replace these placeholders with your own 2.4 GHz Wi-Fi network credentials
// before uploading to the ESP32. Do not commit real passwords to GitHub.
const char* WIFI_SSID = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

// ---------- Backend Configuration ----------
const char* SERVER_URL = "https://circuitsentry.onrender.com/api/data";
const char* DEVICE_ID = "CircuitSentry-Hardware";

// ---------- Hardware Pins ----------
const int ZONE_A_PIN = 34;
const int ZONE_B_PIN = 35;
const int ZONE_C_PIN = 32;

const int RED_LED_PIN = 26;
const int GREEN_LED_PIN = 25;

// ---------- Measurement & Detection Settings ----------
const int SAMPLE_COUNT = 16;
const int CALIBRATION_COUNT = 50;

const float EXPECTED_NORMAL_V = 1.65f;
const float FAULT_THRESHOLD_V = 0.30f;

// ---------- Timing Settings (Non-blocking millis) ----------
const unsigned long SAMPLE_INTERVAL_MS = 1000;
const unsigned long SEND_INTERVAL_MS = 5000;
const unsigned long MIN_CHANGE_INTERVAL_MS = 1500;
const unsigned long RETRY_INTERVAL_MS = 3000;
const unsigned long WIFI_RETRY_INTERVAL_MS = 10000;
const unsigned long WIFI_STARTUP_WAIT_MS = 10000;
const uint16_t HTTP_CONNECT_TIMEOUT_MS = 8000;
const uint16_t HTTP_READ_TIMEOUT_MS = 15000;

float baselineA = EXPECTED_NORMAL_V;
float baselineB = EXPECTED_NORMAL_V;
float baselineC = EXPECTED_NORMAL_V;

unsigned long lastSampleTime = 0;
unsigned long lastSendAttempt = 0;
unsigned long lastWiFiAttempt = 0;

bool hasSentOnce = false;
bool lastUploadFailed = false;
bool prevFaultA = false;
bool prevFaultB = false;
bool prevFaultC = false;

bool isWifiConfigured() {
  return strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0 && strlen(WIFI_SSID) > 0;
}

float readZoneVoltage(int pin) {
  long totalMilliVolts = 0;

  for (int i = 0; i < SAMPLE_COUNT; i++) {
    // analogReadMilliVolts() uses the ESP32 factory ADC calibration curve.
    totalMilliVolts += analogReadMilliVolts(pin);
    delay(2);
  }

  float volts = (totalMilliVolts / (float)SAMPLE_COUNT) / 1000.0f;
  return constrain(volts, 0.0f, 3.3f);
}

float calibrateZone(int pin) {
  float total = 0.0f;

  for (int i = 0; i < CALIBRATION_COUNT; i++) {
    total += readZoneVoltage(pin);
    delay(10);
  }

  return total / CALIBRATION_COUNT;
}

void warnIfBaselineUnusual(const char* name, float value) {
  if (fabsf(value - EXPECTED_NORMAL_V) > FAULT_THRESHOLD_V) {
    Serial.printf(
      "WARNING: %s baseline (%.2f V) is outside expected normal range (1.35-1.95 V).\n",
      name,
      value
    );
  }
}

void calibrateSensors() {
  Serial.println("\nCalibrating sensors...");
  Serial.println("Keep all three potentiometers in their normal (~1.65 V) position.");

  baselineA = calibrateZone(ZONE_A_PIN);
  baselineB = calibrateZone(ZONE_B_PIN);
  baselineC = calibrateZone(ZONE_C_PIN);

  Serial.println("Calibration complete.");
  Serial.printf("Baseline A: %.2f V\n", baselineA);
  Serial.printf("Baseline B: %.2f V\n", baselineB);
  Serial.printf("Baseline C: %.2f V\n", baselineC);

  warnIfBaselineUnusual("Zone A", baselineA);
  warnIfBaselineUnusual("Zone B", baselineB);
  warnIfBaselineUnusual("Zone C", baselineC);
}

void connectWiFiInitial() {
  if (!isWifiConfigured()) {
    Serial.println("\nERROR: Update WIFI_SSID and WIFI_PASSWORD before uploading.");
    return;
  }

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWiFiAttempt = millis();

  Serial.print("\nConnecting to Wi-Fi");
  unsigned long start = millis();

  while (WiFi.status() != WL_CONNECTED &&
         millis() - start < WIFI_STARTUP_WAIT_MS) {
    delay(250);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWi-Fi connected.");
    Serial.print("ESP32 IP Address: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWi-Fi not yet connected; will keep retrying in background.");
  }
}

void ensureWiFiConnectedNonBlocking(unsigned long now) {
  if (WiFi.status() == WL_CONNECTED || !isWifiConfigured()) {
    return;
  }

  if (now - lastWiFiAttempt >= WIFI_RETRY_INTERVAL_MS) {
    lastWiFiAttempt = now;
    Serial.println("Wi-Fi disconnected. Reconnecting...");
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
}

bool sendToBackend(float a, float b, float c) {
  if (!isWifiConfigured()) {
    return false;
  }

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Upload skipped: Wi-Fi disconnected.");
    return false;
  }

  WiFiClientSecure client;
  // Simplifies HTTPS setup for prototype testing; pin Render's root CA for production security.
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(HTTP_CONNECT_TIMEOUT_MS);
  http.setTimeout(HTTP_READ_TIMEOUT_MS);
  http.setReuse(false);

  if (!http.begin(client, SERVER_URL)) {
    Serial.println("Upload failed: Could not initialize HTTPS client.");
    return false;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("Accept", "application/json");

  float safeA = constrain(a, 0.0f, 3.3f);
  float safeB = constrain(b, 0.0f, 3.3f);
  float safeC = constrain(c, 0.0f, 3.3f);

  String payload = "{";
  payload += "\"deviceId\":\"" + String(DEVICE_ID) + "\",";
  payload += "\"zones\":{";
  payload += "\"A\":" + String(safeA, 3) + ",";
  payload += "\"B\":" + String(safeB, 3) + ",";
  payload += "\"C\":" + String(safeC, 3);
  payload += "}";
  payload += "}";

  Serial.println("\nSending readings to Render backend:");
  Serial.println(payload);

  int responseCode = http.POST(payload);

  Serial.print("Backend HTTP response: ");
  Serial.println(responseCode);

  bool ok = false;
  if (responseCode > 0) {
    String responseBody = http.getString();
    Serial.println(responseBody);

    if (responseCode >= 200 && responseCode < 300) {
      Serial.println("Upload succeeded.");
      ok = true;
    } else {
      Serial.printf("Backend error (HTTP %d).\n", responseCode);
    }
  } else {
    Serial.print("HTTPS request failed: ");
    Serial.println(http.errorToString(responseCode));
    Serial.println("Will retry automatically (Render free tier may take ~15-30s on cold start).");
  }

  http.end();
  return ok;
}

void setup() {
  Serial.begin(115200);
  delay(300);

  pinMode(RED_LED_PIN, OUTPUT);
  pinMode(GREEN_LED_PIN, OUTPUT);
  digitalWrite(RED_LED_PIN, LOW);
  digitalWrite(GREEN_LED_PIN, HIGH);

  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  Serial.println("\n=== CircuitSentry Hardware Boot ===");
  connectWiFiInitial();
  calibrateSensors();

  lastSampleTime = millis() - SAMPLE_INTERVAL_MS;
}

void loop() {
  unsigned long now = millis();
  ensureWiFiConnectedNonBlocking(now);

  if (now - lastSampleTime < SAMPLE_INTERVAL_MS) {
    return;
  }
  lastSampleTime = now;

  float voltageA = readZoneVoltage(ZONE_A_PIN);
  float voltageB = readZoneVoltage(ZONE_B_PIN);
  float voltageC = readZoneVoltage(ZONE_C_PIN);

  bool faultA = fabsf(voltageA - baselineA) > FAULT_THRESHOLD_V;
  bool faultB = fabsf(voltageB - baselineB) > FAULT_THRESHOLD_V;
  bool faultC = fabsf(voltageC - baselineC) > FAULT_THRESHOLD_V;
  bool anyFault = faultA || faultB || faultC;

  digitalWrite(RED_LED_PIN, anyFault ? HIGH : LOW);
  digitalWrite(GREEN_LED_PIN, anyFault ? LOW : HIGH);

  Serial.println("\n------ CircuitSentry Hardware ------");
  Serial.printf("Zone A: %.2f V | Fault: %s\n", voltageA, faultA ? "YES" : "NO");
  Serial.printf("Zone B: %.2f V | Fault: %s\n", voltageB, faultB ? "YES" : "NO");
  Serial.printf("Zone C: %.2f V | Fault: %s\n", voltageC, faultC ? "YES" : "NO");
  Serial.println(anyFault ? "STATUS: FAULT DETECTED" : "STATUS: NORMAL");

  bool faultChanged = hasSentOnce &&
    (faultA != prevFaultA || faultB != prevFaultB || faultC != prevFaultC);
  bool periodicDue = !hasSentOnce || (now - lastSendAttempt >= SEND_INTERVAL_MS);
  bool changeDue = faultChanged && (now - lastSendAttempt >= MIN_CHANGE_INTERVAL_MS);
  bool retryDue = lastUploadFailed && (now - lastSendAttempt >= RETRY_INTERVAL_MS);

  if (periodicDue || changeDue || retryDue) {
    bool uploaded = sendToBackend(voltageA, voltageB, voltageC);
    lastSendAttempt = millis();
    lastUploadFailed = !uploaded;

    if (uploaded) {
      hasSentOnce = true;
      prevFaultA = faultA;
      prevFaultB = faultB;
      prevFaultC = faultC;
    }
  }
}
