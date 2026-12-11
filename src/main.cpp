#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <LittleFS.h>
#include <Adafruit_BMP280.h>
#include "DFRobot_AS3935_I2C.h"

// ===================== KONFIGURASI =====================
const char *WIFI_SSID = "Redmi Note 13 5G";
const char *WIFI_PASS = "julpanganteng";

// GANTI 192.168.X.X DENGAN IP LAPTOP KAMU (cek di terminal pakai: ipconfig)
const char *SERVER_URL_CUACA = "http://192.168.43.100:8000/cuaca";
const char *SERVER_URL_EVENT = "http://192.168.43.100:8000/event";

const char *DEVICE_ID = "COM5";
const char *DEVICE_NAME = "UBP Storm Watch Node 1";

// PIN ESP32
#define SDA_PIN 21
#define SCL_PIN 22
#define AS3935_IRQ_PIN 4

// RAIN SENSOR
#define RAIN_AO_PIN 34
#define RAIN_DO_PIN 27

// WIND SENSOR (ANEMOMETER)
#define WIND_PIN 25
#define WIND_MS_PER_HZ 0.667f
#define WIND_DEBOUNCE_US 5000

#define RAIN_DO_BASAH_LEVEL HIGH
#define RAIN_BASAH 1200
#define RAIN_TOLERANSI 250

// ALAMAT SENSOR
#define BMP280_ADDR 0x76
#define AS3935_ADDR AS3935_ADD3

// MODE TES PETIR (1 = sensitif korek gas, 0 = normal outdoor)
#define MODE_TES_PETIR 1

// ===================== OBJEK =====================
Adafruit_BMP280 bmp;
DFRobot_AS3935_I2C lightning(AS3935_IRQ_PIN, AS3935_ADDR);
WebServer server(80);

// ===================== STATE =====================
volatile bool petirIRQ = false;

bool bmpOk = false;
bool petirOk = false;

float lastSuhu = 0;
float lastTekanan = 0;
float lastKetinggian = 0;

uint32_t totalPetir = 0;
uint32_t totalDisturber = 0;
uint8_t lastJarak = 0;
uint32_t lastEnergi = 0;
unsigned long lastPetirMs = 0;

// Rain sensor
int rainKering = 4095;
int rainRaw = 4095;
int rainPersen = 0;
bool rainTerdeteksi = false;
bool rainKalibrasiOk = true;
const char *rainStatus = "Kering";

// Wind sensor
volatile uint32_t windPulse = 0;
volatile uint32_t windLastUs = 0;
portMUX_TYPE windMux = portMUX_INITIALIZER_UNLOCKED;
float windMs = 0;
float windKmh = 0;
float windGustMs = 0;
unsigned long waktuWind = 0;
const unsigned long intervalWind = 2000;

unsigned long waktuBMP = 0;
const unsigned long intervalBMP = 4000;

unsigned long waktuRain = 0;
const unsigned long intervalRain = 2000;

unsigned long waktuKirimServer = 0;
const unsigned long intervalKirimServer = 4000; // Kirim ke database tiap 4 detik

// ===================== INTERRUPT =====================
void IRAM_ATTR isrPetir() {
  petirIRQ = true;
}

void IRAM_ATTR isrWind() {
  uint32_t now = micros();
  if (now - windLastUs > WIND_DEBOUNCE_US) {
    portENTER_CRITICAL_ISR(&windMux);
    windPulse++;
    portEXIT_CRITICAL_ISR(&windMux);
    windLastUs = now;
  }
}

// ===================== WIND SENSOR =====================
void bacaWind() {
  unsigned long now = millis();
  float detik = (now - waktuWind) / 1000.0f;
  waktuWind = now;

  portENTER_CRITICAL(&windMux);
  uint32_t pulsa = windPulse;
  windPulse = 0;
  portEXIT_CRITICAL(&windMux);

  float hz = pulsa / detik;
  windMs = hz * WIND_MS_PER_HZ;
  windKmh = windMs * 3.6f;
  if (windMs > windGustMs) windGustMs = windMs;
}

// ===================== RAIN SENSOR =====================
int bacaRainRata2(int jumlah, int jeda) {
  long total = 0;
  for (int i = 0; i < jumlah; i++) {
    total += analogRead(RAIN_AO_PIN);
    delay(jeda);
  }
  return total / jumlah;
}

void bacaRain() {
  rainRaw = bacaRainRata2(10, 2);
  int batasKering = rainKering - RAIN_TOLERANSI;

  if (rainRaw >= batasKering) {
    rainPersen = 0;
  } else {
    rainPersen = map(rainRaw, batasKering, RAIN_BASAH, 0, 100);
    rainPersen = constrain(rainPersen, 0, 100);
  }

  rainTerdeteksi = (digitalRead(RAIN_DO_PIN) == RAIN_DO_BASAH_LEVEL);

  if (rainPersen < 10)      rainStatus = "Kering";
  else if (rainPersen < 40) rainStatus = "Gerimis";
  else if (rainPersen < 70) rainStatus = "Sedang";
  else                      rainStatus = "Deras";
}

// ===================== KIRIM KE SERVER FASTAPI =====================
void kirimKeServerCuaca() {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.begin(SERVER_URL_CUACA);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(1500);

  char payload[320];
  snprintf(payload, sizeof(payload),
           "{"
           "\"suhu\":%.2f,"
           "\"tekanan\":%.2f,"
           "\"curah_hujan_mm\":%d,"
           "\"rain_status\":\"%s\","
           "\"wind_ms\":%.2f"
           "}",
           lastSuhu, lastTekanan, rainPersen, rainStatus, windMs);

  int code = http.POST(payload);
  if (code > 0) {
    Serial.printf("[HTTP] Cuaca terkirim (%d)\n", code);
  } else {
    Serial.printf("[HTTP] Gagal kirim cuaca: %s\n", http.errorToString(code).c_str());
  }
  http.end();
}

void kirimKeServerPetir(uint8_t jarak, uint32_t energi) {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  http.begin(SERVER_URL_EVENT);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(1500);

  char payload[200];
  snprintf(payload, sizeof(payload),
           "{"
           "\"jarak_km\":%u,"
           "\"energi\":%lu,"
           "\"station_id\":\"%s\""
           "}",
           jarak, (unsigned long)energi, DEVICE_ID);

  int code = http.POST(payload);
  Serial.printf("[HTTP] Petir terkirim (%d)\n", code);
  http.end();
}

// ===================== WEB HANDLER LOKAL ESP32 =====================
void handleRoot() {
  File f = LittleFS.open("/index.html", "r");
  if (!f) {
    server.send(404, "text/plain",
                "index.html tidak ditemukan. Jalankan Upload Filesystem Image.");
    return;
  }
  server.streamFile(f, "text/html");
  f.close();
}

void handleData() {
  char json[960];
  long agoSec = totalPetir > 0 ? (long)((millis() - lastPetirMs) / 1000) : -1;

  snprintf(json, sizeof(json),
           "{"
           "\"deviceId\":\"%s\","
           "\"deviceName\":\"%s\","
           "\"suhu\":%.2f,"
           "\"tekanan\":%.2f,"
           "\"ketinggian\":%.2f,"
           "\"totalPetir\":%lu,"
           "\"totalDisturber\":%lu,"
           "\"jarak\":%u,"
           "\"energi\":%lu,"
           "\"petirAgoSec\":%ld,"
           "\"bmpOk\":%s,"
           "\"petirOk\":%s,"
           "\"rssi\":%d,"
           "\"uptimeSec\":%lu,"
           "\"rainRaw\":%d,"
           "\"rainKering\":%d,"
           "\"rainKalibrasiOk\":%s,"
           "\"rainPersen\":%d,"
           "\"rainTerdeteksi\":%s,"
           "\"rainStatus\":\"%s\","
           "\"windMs\":%.2f,"
           "\"windKmh\":%.1f,"
           "\"windGustMs\":%.2f"
           "}",
           DEVICE_ID, DEVICE_NAME,
           lastSuhu, lastTekanan, lastKetinggian,
           (unsigned long)totalPetir, (unsigned long)totalDisturber,
           lastJarak, (unsigned long)lastEnergi, agoSec,
           bmpOk ? "true" : "false",
           petirOk ? "true" : "false",
           WiFi.RSSI(), (unsigned long)(millis() / 1000),
           rainRaw, rainKering,
           rainKalibrasiOk ? "true" : "false",
           rainPersen,
           rainTerdeteksi ? "true" : "false",
           rainStatus,
           windMs, windKmh, windGustMs);

  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "application/json", json);
}

void handleNotFound() {
  server.send(404, "text/plain", "404 Not Found");
}

// ===================== SETUP =====================
void setup() {
  Serial.begin(115200);
  delay(1000);

  Serial.println("================================");
  Serial.println(" UBP STORM WATCH - ESP32");
  Serial.println("================================");

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(100000);

  Serial.println("\nMemeriksa BMP280...");
  bmpOk = bmp.begin(BMP280_ADDR);
  Serial.println(bmpOk ? "BMP280 BERHASIL TERHUBUNG!" : "BMP280 TIDAK TERDETEKSI!");

  pinMode(RAIN_DO_PIN, INPUT);
  analogReadResolution(12);
  analogSetPinAttenuation(RAIN_AO_PIN, ADC_11db);

  delay(300);
  rainKering = bacaRainRata2(30, 10);
  if (rainKering < RAIN_BASAH + 500) {
    rainKalibrasiOk = false;
    rainKering = 4095;
  }

  pinMode(WIND_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(WIND_PIN), isrWind, FALLING);
  waktuWind = millis();

  Serial.println("\nMemeriksa AS3935...");
  for (int i = 0; i < 5; i++) {
    if (lightning.begin() == 0) {
      petirOk = true;
      break;
    }
    delay(1000);
  }

  if (petirOk) {
    Serial.println("AS3935 BERHASIL TERHUBUNG!");
    lightning.defInit();
#if MODE_TES_PETIR
    lightning.setIndoors();
    lightning.disturberDis();
    lightning.setNoiseFloorLvl(1);
    lightning.setWatchdogThreshold(1);
    lightning.setSpikeRejection(1);
#else
    lightning.setOutdoors();
    lightning.disturberEn();
    lightning.setNoiseFloorLvl(2);
    lightning.setWatchdogThreshold(2);
    lightning.setSpikeRejection(2);
#endif
    pinMode(AS3935_IRQ_PIN, INPUT);
    attachInterrupt(digitalPinToInterrupt(AS3935_IRQ_PIN), isrPetir, RISING);
  }

  LittleFS.begin(true);

  Serial.printf("\nMenghubungkan WiFi ke %s", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  unsigned long mulai = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - mulai < 20000) {
    delay(500);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWiFi terhubung! IP ESP32: " + WiFi.localIP().toString());
  }

  server.on("/", handleRoot);
  server.on("/index.html", handleRoot);
  server.on("/api/data", handleData);
  server.serveStatic("/assets", LittleFS, "/assets");
  server.onNotFound(handleNotFound);
  server.begin();
}

// ===================== LOOP =====================
void loop() {
  server.handleClient();

  // 1. SENSOR PETIR (LANGSUNG KIRIM KE SERVER SAAT TERDETEKSI)
  if (petirIRQ) {
    noInterrupts();
    petirIRQ = false;
    interrupts();

    delay(2);
    uint8_t hasil = lightning.getInterruptSrc();

    if (hasil == 1) {
      lastJarak = lightning.getLightningDistKm();
      lastEnergi = lightning.getStrikeEnergyRaw();
      lastPetirMs = millis();
      totalPetir++;

      Serial.printf("\n[PETIR] Jarak: %u km | Energi: %lu\n", lastJarak, (unsigned long)lastEnergi);
      kirimKeServerPetir(lastJarak, lastEnergi);
    } else if (hasil == 2) {
      totalDisturber++;
    }
  }

  // 2. BMP280 SETIAP 4 DETIK
  if (bmpOk && millis() - waktuBMP >= intervalBMP) {
    waktuBMP = millis();
    lastSuhu = bmp.readTemperature();
    lastTekanan = bmp.readPressure() / 100.0F;
    lastKetinggian = bmp.readAltitude(1013.25);
  }

  // 3. RAIN SENSOR SETIAP 2 DETIK
  if (millis() - waktuRain >= intervalRain) {
    waktuRain = millis();
    bacaRain();
  }

  // 4. WIND SENSOR SETIAP 2 DETIK
  if (millis() - waktuWind >= intervalWind) {
    bacaWind();
  }

  // 5. KIRIM SEMUA DATA CUACA KE DATABASE SERVER SETIAP 4 DETIK
  if (millis() - waktuKirimServer >= intervalKirimServer) {
    waktuKirimServer = millis();
    kirimKeServerCuaca();
  }
}