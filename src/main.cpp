#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <Adafruit_BMP280.h>
#include "DFRobot_AS3935_I2C.h"

// ================= KONFIGURASI WIFI & SERVER =================
const char *WIFI_SSID = "Redmi Note 13 5G";
const char *WIFI_PASS = "julpanganteng";

// GANTI 192.168.43.100 DENGAN IPv4 LAPTOP KAMU (cek via: ipconfig)
const char *SERVER_URL_CUACA = "http://10.106.68.239:8000/cuaca";
const char *SERVER_URL_EVENT = "http://10.106.68.239:8000/event";
const char *DEVICE_ID = "UBP-StormWatch-Node1";

// ================= KONFIGURASI PIN =================
#define SDA_PIN 21
#define SCL_PIN 22
#define AS3935_IRQ_PIN 4
#define AS3935_I2C_ADDR 0x03

#define RAIN_AO_PIN 34
#define RAIN_DO_PIN 27

#define WIND_PIN 25
#define WIND_MS_PER_HZ 0.667f
#define WIND_DEBOUNCE_US 5000

// Kalibrasi Sensor Hujan
#define RAIN_KERING 4095
#define RAIN_BASAH 1200

// ================= OBJEK & VARIABEL GLOBAL =================
Adafruit_BMP280 bmp;
DFRobot_AS3935_I2C lightning(AS3935_IRQ_PIN, AS3935_I2C_ADDR);

bool bmpReady = false;
bool as3935Ready = false;

volatile bool lightningDetected = false;
volatile uint32_t windPulseCount = 0;
volatile uint32_t lastWindMicros = 0;

uint32_t lastSendMillis = 0;
const uint32_t SEND_INTERVAL_MS = 4000; // Kirim tiap 4 detik

void IRAM_ATTR onLightningIRQ() {
  lightningDetected = true;
}

void IRAM_ATTR onWindPulse() {
  uint32_t now = micros();
  if (now - lastWindMicros >= WIND_DEBOUNCE_US) {
    windPulseCount = windPulseCount + 1;
    lastWindMicros = now;
  }
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.printf("[WiFi] Menghubungkan ke %s", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  uint8_t retry = 0;
  while (WiFi.status() != WL_CONNECTED && retry < 25) {
    delay(400);
    Serial.print(".");
    retry++;
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("\n[WiFi] Terhubung! IP ESP32: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println("\n[WiFi] Gagal terhubung, akan dicoba ulang...");
  }
}

void kirimEventPetir(int jarakKm, uint32_t energi) {
  if (WiFi.status() != WL_CONNECTED) connectWiFi();
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.setTimeout(3000);
  http.begin(SERVER_URL_EVENT);
  http.addHeader("Content-Type", "application/json");

  String payload = "{";
  payload += "\"device_id\":\"" + String(DEVICE_ID) + "\",";
  payload += "\"jarak_km\":" + String(jarakKm) + ",";
  payload += "\"energi\":" + String(energi) + ",";
  payload += "\"jenis\":\"PETIR\"";
  payload += "}";

  int code = http.POST(payload);
  Serial.printf("[HTTP] Event petir terkirim (%d): %s\n", code, payload.c_str());
  http.end();
}

void kirimDataCuaca(float suhu, float tekanan, float ketinggian, int kebasahan, String rainStatus, float anginMs) {
  if (WiFi.status() != WL_CONNECTED) connectWiFi();
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.setTimeout(3000);
  http.begin(SERVER_URL_CUACA);
  http.addHeader("Content-Type", "application/json");

  String payload = "{";
  payload += "\"device_id\":\"" + String(DEVICE_ID) + "\",";
  payload += "\"suhu\":" + String(suhu, 2) + ",";
  payload += "\"tekanan\":" + String(tekanan, 2) + ",";
  payload += "\"ketinggian\":" + String(ketinggian, 2) + ",";
  payload += "\"hujan\":" + String(kebasahan) + ",";
  payload += "\"rain_status\":\"" + rainStatus + "\",";
  payload += "\"angin\":" + String(anginMs, 2) + ",";
  payload += "\"gust_max\":" + String(anginMs, 2);
  payload += "}";

  int code = http.POST(payload);
  Serial.printf("[HTTP] Cuaca terkirim (%d): %s\n", code, payload.c_str());
  http.end();
}

void setup() {
  Serial.begin(115200);
  Wire.begin(SDA_PIN, SCL_PIN);

  pinMode(RAIN_AO_PIN, INPUT);
  pinMode(RAIN_DO_PIN, INPUT);
  pinMode(WIND_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(WIND_PIN), onWindPulse, FALLING);

  if (bmp.begin(0x76) || bmp.begin(0x77)) {
    bmpReady = true;
    Serial.println("[BMP280] OK");
  } else {
    Serial.println("[BMP280] Tidak terdeteksi!");
  }

  if (lightning.begin() == 0) {
    as3935Ready = true;
    lightning.setOutdoors();
    lightning.disturberEn();
    pinMode(AS3935_IRQ_PIN, INPUT);
    attachInterrupt(digitalPinToInterrupt(AS3935_IRQ_PIN), onLightningIRQ, RISING);
    Serial.println("[AS3935] OK");
  } else {
    Serial.println("[AS3935] Tidak terdeteksi!");
  }

  connectWiFi();
}

void loop() {
  // 1. Cek Interupsi Petir AS3935 secara instan
  if (as3935Ready && lightningDetected) {
    lightningDetected = false;
    delay(5);
    uint8_t intSrc = lightning.getInterruptSrc();
    if (intSrc == 1) {
      uint8_t dist = lightning.getLightningDistKm();
      uint32_t energy = lightning.getStrikeEnergyRaw();
      Serial.printf("[PETIR] Terdeteksi! Jarak: %d km | Energi: %lu\n", dist, energy);
      kirimEventPetir(dist, energy);
    }
  }

  // 2. Baca Sensor & Kirim ke Server setiap 4 detik
  uint32_t now = millis();
  if (now - lastSendMillis >= SEND_INTERVAL_MS) {
    float dtSec = (now - lastSendMillis) / 1000.0f;
    lastSendMillis = now;

    // Baca BMP280
    float suhu = bmpReady ? bmp.readTemperature() : 28.5f;
    float tekanan = bmpReady ? (bmp.readPressure() / 100.0f) : 1009.0f;
    float ketinggian = bmpReady ? bmp.readAltitude(1013.25) : 33.0f;

    // Baca Rain Sensor
    int rawRain = analogRead(RAIN_AO_PIN);
    int kebasahan = constrain(map(rawRain, RAIN_KERING, RAIN_BASAH, 0, 100), 0, 100);
    String rainStatus = "CERAH";
    if (kebasahan >= 65) rainStatus = "HUJAN LEBAT";
    else if (kebasahan >= 35) rainStatus = "HUJAN SEDANG";
    else if (kebasahan >= 15) rainStatus = "GERIMIS";

    // Baca Anemometer
    noInterrupts();
    uint32_t pulses = windPulseCount;
    windPulseCount = 0;
    interrupts();

    float rps = (dtSec > 0) ? (pulses / dtSec) : 0.0f;
    float anginMs = rps * WIND_MS_PER_HZ;

    Serial.printf("[SENSOR] Suhu=%.2fC | Tekanan=%.2fhPa | Hujan=%d%% (%s) | Angin=%.2fm/s\n",
                  suhu, tekanan, kebasahan, rainStatus.c_str(), anginMs);

    kirimDataCuaca(suhu, tekanan, ketinggian, kebasahan, rainStatus, anginMs);
  }
}