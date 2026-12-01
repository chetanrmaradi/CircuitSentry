#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// ---------- Hardware pins ----------
const int ZONE_A_PIN = 34;
const int ZONE_B_PIN = 35;
const int ZONE_C_PIN = 32;

const int RED_LED_PIN = 26;
const int GREEN_LED_PIN = 25;

// ---------- Wi-Fi ----------
const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";

// Deployed Render backend endpoint
const char* SERVER_URL =
  "https://circuitsentry.onrender.com/api/data";
const char* DEVICE_ID = "CircuitSentry-Mokxi";

// ---------- Detection settings ----------
const int SAMPLE_COUNT = 10;
const int CALIBRATION_COUNT = 50;

const float FAULT_THRESHOLD = 0.30;

// Send one reading every 15 seconds during normal operation (conserves Mokxi quota),
// and allow immediate upload on fault state change after a 5-second cooldown.
const unsigned long SEND_INTERVAL = 15000;
const unsigned long MIN_CHANGE_INTERVAL = 5000;
const uint16_t HTTP_TIMEOUT_MS = 20000;

float baselineA = 0;
float baselineB = 0;
float baselineC = 0;

unsigned long lastSendTime = 0;
bool hasSentOnce = false;
bool prevFaultA = false;
bool prevFaultB = false;
bool prevFaultC = false;

float readVoltage(int pin) {
  long total = 0;

  for (int i = 0; i < SAMPLE_COUNT; i++) {
    total += analogRead(pin);
    delay(5);
  }

  float average = total / (float)SAMPLE_COUNT;
  return constrain(average * 3.3f / 4095.0f, 0.0f, 3.3f);
}

float calibrateZone(int pin) {
  float total = 0;

  for (int i = 0; i < CALIBRATION_COUNT; i++) {
    total += readVoltage(pin);
    delay(10);
  }

  return total / CALIBRATION_COUNT;
}

void calibrateSensors() {
  Serial.println("\nCalibrating sensors...");
  Serial.println("Keep all three zones in their normal positions.");

  baselineA = calibrateZone(ZONE_A_PIN);
  baselineB = calibrateZone(ZONE_B_PIN);
  baselineC = calibrateZone(ZONE_C_PIN);

  Serial.println("Calibration complete.");
  Serial.printf("Baseline A: %.2f V\n", baselineA);
  Serial.printf("Baseline B: %.2f V\n", baselineB);
  Serial.printf("Baseline C: %.2f V\n", baselineC);
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  Serial.print("\nConnecting to Mokxi Wi-Fi");

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long start = millis();

  while (WiFi.status() != WL_CONNECTED &&
         millis() - start < 20000) {
    delay(500);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWi-Fi connected.");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWi-Fi connection failed.");
  }
}

bool sendToBackend(float a, float b, float c) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Wi-Fi disconnected. Attempting reconnect...");
    connectWiFi();
    if (WiFi.status() != WL_CONNECTED) {
      Serial.println("Wi-Fi still disconnected. Skipping upload.");
      return false;
    }
  }

  WiFiClientSecure client;
  // Prototype/simulator TLS mode: skips CA pinning in Mokxi virtual ESP32.
  client.setInsecure();

  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setReuse(false);

  if (!http.begin(client, SERVER_URL)) {
    Serial.println("Could not initialize HTTPS connection.");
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

  Serial.println("\nSending readings to backend:");
  Serial.println(payload);

  int responseCode = http.POST(payload);

  Serial.print("Backend HTTP response: ");
  Serial.println(responseCode);

  bool ok = false;
  if (responseCode > 0) {
    String body = http.getString();
    Serial.println(body);

    if (responseCode >= 200 && responseCode < 300) {
      Serial.println("Upload succeeded.");
      ok = true;
    } else if (responseCode == 429) {
      Serial.println("Mokxi Real Internet quota reached (HTTP 429).");
    } else {
      Serial.printf("Backend rejected reading (HTTP %d).\n", responseCode);
    }
  } else {
    Serial.print("HTTPS request failed: ");
    Serial.println(http.errorToString(responseCode));
    Serial.println("Check that Mokxi Real Internet is enabled and Render is reachable.");
  }

  http.end();
  return ok;
}

void setup() {
  Serial.begin(115200);

  pinMode(RED_LED_PIN, OUTPUT);
  pinMode(GREEN_LED_PIN, OUTPUT);

  analogReadResolution(12);

  digitalWrite(RED_LED_PIN, LOW);
  digitalWrite(GREEN_LED_PIN, HIGH);

  connectWiFi();

  // Calibrate with all zones in their normal positions.
  calibrateSensors();
}

void loop() {
  float voltageA = readVoltage(ZONE_A_PIN);
  float voltageB = readVoltage(ZONE_B_PIN);
  float voltageC = readVoltage(ZONE_C_PIN);

  bool faultA = fabs(voltageA - baselineA) > FAULT_THRESHOLD;
  bool faultB = fabs(voltageB - baselineB) > FAULT_THRESHOLD;
  bool faultC = fabs(voltageC - baselineC) > FAULT_THRESHOLD;

  bool anyFault = faultA || faultB || faultC;

  digitalWrite(RED_LED_PIN, anyFault ? HIGH : LOW);
  digitalWrite(GREEN_LED_PIN, anyFault ? LOW : HIGH);

  Serial.println("\n------ CircuitSentry ------");

  Serial.printf("Zone A: %.2f V | Fault: %s\n",
                voltageA, faultA ? "YES" : "NO");

  Serial.printf("Zone B: %.2f V | Fault: %s\n",
                voltageB, faultB ? "YES" : "NO");

  Serial.printf("Zone C: %.2f V | Fault: %s\n",
                voltageC, faultC ? "YES" : "NO");

  if (anyFault) {
    Serial.println("STATUS: FAULT DETECTED");
  } else {
    Serial.println("STATUS: NORMAL");
  }

  unsigned long now = millis();
  bool faultChanged = hasSentOnce &&
    (faultA != prevFaultA || faultB != prevFaultB || faultC != prevFaultC);
  bool periodicDue = !hasSentOnce || (now - lastSendTime >= SEND_INTERVAL);
  bool changeDue = faultChanged && (now - lastSendTime >= MIN_CHANGE_INTERVAL);

  if (periodicDue || changeDue) {
    bool uploaded = sendToBackend(voltageA, voltageB, voltageC);
    lastSendTime = millis();
    if (uploaded) {
      hasSentOnce = true;
      prevFaultA = faultA;
      prevFaultB = faultB;
      prevFaultC = faultC;
    }
  }

  delay(1000);
}
