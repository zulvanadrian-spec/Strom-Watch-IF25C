#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <LittleFS.h>
#include <Adafruit_BMP280.h>
#include "DFRobot_AS3935_I2C.h"

// ===================== KONFIGURASI =====================
const char *WIFI_SSID = "";
const char *WIFI_PASS = "";

const char *DEVICE_ID = "COM5";
const char *DEVICE_NAME = "UBP Storm Watch Node 1";

const char *SERVER_IP = "192.168.86.3";
const uint16_t SERVER_PORT = 8000;

// PIN ESP32
#define SDA_PIN 21
#define SCL_PIN 22
#define AS3935_IRQ_PIN 4

// ===================== MODE UJI AS3935 =====================
// 1 = uji dengan korek/piezo (sensitif, indoor, banyak disturber)
// 0 = mode lapangan (outdoor, lebih ketat)
#define TEST_MODE 1

#define AS3935_CAPACITANCE 96  // kapasitansi tuning antena (pF), sesuaikan dengan modul
#define AS3935_INDOORS 0
#define AS3935_OUTDOORS 1
#define AS3935_DIST_DIS 0
#define AS3935_DIST_EN 1

// ANEMOMETER
#define WIND_PIN 18
#define WIND_DEBOUNCE_US 1000
#define WIND_EDGE FALLING
#define WIND_PULSA_PER_PUTARAN 1.0f
#define WIND_MS_MIN 1.5f

// SENSOR HUJAN FC-37 / YL-83
#define RAIN_PIN 34
#define RAIN_DO_PIN 27
#define RAIN_SPAN_BASAH 2500
#define RAIN_NOISE 150

#define BMP280_ADDR 0x76

// ===================== OBJEK =====================
Adafruit_BMP280 bmp;
DFRobot_AS3935_I2C *lightning = nullptr;  // dibuat setelah alamat I2C ditemukan
WebServer server(80);

// ===================== STATE =====================
volatile bool petirIRQ = false;

bool bmpOk = false;
bool petirOk = false;
uint8_t petirAddr = 0;

float lastSuhu = 0;
float lastTekanan = 0;
float lastKetinggian = 0;

uint32_t totalPetir = 0;
uint32_t totalDisturber = 0;
uint32_t totalNoise = 0;
uint8_t lastJarak = 0;
uint32_t lastEnergi = 0;
unsigned long lastPetirMs = 0;

// Event petir yang menunggu dikirim (supaya pembacaan sensor tidak tertahan HTTP)
bool petirPending = false;
uint8_t pendingJarak = 0;
uint32_t pendingEnergi = 0;

unsigned long waktuBMP = 0;
const unsigned long intervalBMP = 5000;

// ===================== ANEMOMETER =====================
volatile uint32_t windPulse = 0;
volatile uint32_t windLastUs = 0;
portMUX_TYPE windMux = portMUX_INITIALIZER_UNLOCKED;

uint32_t windPulseTotal = 0;
uint32_t windPulseLast = 0;

float windRps = 0;
float windMs = 0;
float windKmh = 0;
float windGustMs = 0;

unsigned long waktuWind = 0;
const unsigned long intervalWind = 5000;

// ===================== SENSOR HUJAN =====================
int rainValue = 0;
int rainKering = 4095;
int rainPercent = 0;
bool rainDetected = false;
const char *rainStatus = "KERING";

unsigned long waktuRain = 0;
const unsigned long intervalRain = 5000;

// ===================== KIRIM KE SERVER =====================
unsigned long waktuKirim = 0;
const unsigned long intervalKirim = 5000;

// ===================== INTERRUPT =====================
void IRAM_ATTR isrPetir() {
  petirIRQ = true;
}

void IRAM_ATTR isrWind() {
  uint32_t now = micros();

  portENTER_CRITICAL_ISR(&windMux);
  if (now - windLastUs >= WIND_DEBOUNCE_US) {
    windPulse = windPulse + 1;
    windLastUs = now;
  }
  portEXIT_CRITICAL_ISR(&windMux);
}

// ===================== I2C SCAN & DETEKSI AS3935 =====================
// AS3935 hanya bisa berada di alamat 0x01, 0x02, atau 0x03 (tergantung pin A0/A1)
uint8_t cariAS3935() {
  Serial.println("[I2C] Scan perangkat:");
  int ditemukan = 0;
  for (uint8_t addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.printf("  - 0x%02X\n", addr);
      ditemukan++;
    }
  }
  if (ditemukan == 0) {
    Serial.println("  (tidak ada perangkat I2C, cek SDA/SCL/VCC/GND)");
  }

  for (uint8_t addr = 1; addr <= 3; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) return addr;
  }
  return 0;
}

void initAS3935() {
  petirAddr = cariAS3935();

  if (petirAddr == 0) {
    Serial.println("AS3935 TIDAK TERDETEKSI di 0x01/0x02/0x03!");
    Serial.println("Cek: pin SI ke VCC (mode I2C), A0/A1, SDA/SCL, VCC 3.3V, GND.");
    return;
  }

  Serial.printf("AS3935 ditemukan di alamat 0x%02X\n", petirAddr);
  lightning = new DFRobot_AS3935_I2C(AS3935_IRQ_PIN, petirAddr);

  for (int i = 0; i < 5; i++) {
    if (lightning->begin() == 0) {
      petirOk = true;
      break;
    }
    Serial.println("AS3935 belum merespons, mencoba lagi...");
    delay(500);
  }

  if (!petirOk) {
    Serial.println("AS3935 GAGAL diinisialisasi!");
    return;
  }

  Serial.println("AS3935 BERHASIL TERHUBUNG!");

  lightning->defInit();

#if TEST_MODE
  // Sensitif untuk uji dengan korek
  lightning->manualCal(AS3935_CAPACITANCE, AS3935_INDOORS, AS3935_DIST_EN);
  lightning->setNoiseFloorLvl(0);
  lightning->setWatchdogThreshold(1);
  lightning->setSpikeRejection(1);
  Serial.println("[AS3935] TEST MODE: indoor, sensitif");
#else
  // Mode lapangan
  lightning->manualCal(AS3935_CAPACITANCE, AS3935_OUTDOORS, AS3935_DIST_EN);
  lightning->setNoiseFloorLvl(2);
  lightning->setWatchdogThreshold(2);
  lightning->setSpikeRejection(2);
  Serial.println("[AS3935] MODE LAPANGAN: outdoor");
#endif

  // Bersihkan interrupt lama sebelum mengaktifkan ISR
  delay(5);
  lightning->getInterruptSrc();

  pinMode(AS3935_IRQ_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(AS3935_IRQ_PIN), isrPetir, RISING);
}

// Proses interrupt AS3935
void prosesPetir() {
  if (!petirOk) return;

  // Datasheet: tunggu minimal 2 ms setelah IRQ naik sebelum membaca register
  delay(2);

  uint8_t hasil = lightning->getInterruptSrc();

  if (hasil == 1) {
    lastJarak = lightning->getLightningDistKm();
    lastEnergi = lightning->getStrikeEnergyRaw();
    lastPetirMs = millis();
    totalPetir++;

    Serial.println("\n===== PETIR TERDETEKSI =====");
    Serial.printf("Jarak badai : %u km\n", lastJarak);
    Serial.printf("Energi      : %lu\n", (unsigned long)lastEnergi);
    Serial.println("============================");

    // Kirim nanti dari loop, jangan blok di sini
    pendingJarak = lastJarak;
    pendingEnergi = lastEnergi;
    petirPending = true;

  } else if (hasil == 2) {
    totalDisturber++;
    Serial.printf("[AS3935] Disturber terdeteksi (total %lu)\n", (unsigned long)totalDisturber);

  } else if (hasil == 3) {
    totalNoise++;
    Serial.printf("[AS3935] Noise terlalu tinggi (total %lu)\n", (unsigned long)totalNoise);

  } else {
    Serial.printf("[AS3935] IRQ tanpa sumber (kode %u)\n", hasil);
  }
}

// ===================== PEMBACAAN ANEMOMETER =====================
void bacaWind() {
  unsigned long now = millis();
  unsigned long dt = now - waktuWind;
  waktuWind = now;
  if (dt == 0) dt = 1;

  portENTER_CRITICAL(&windMux);
  uint32_t pulsa = windPulse;
  windPulse = 0;
  portEXIT_CRITICAL(&windMux);

  windPulseLast = pulsa;
  windPulseTotal += pulsa;

  float putaran = pulsa / WIND_PULSA_PER_PUTARAN;
  windRps = putaran / (dt / 1000.0f);

  windMs = (-0.0181f * windRps * windRps) + (1.3859f * windRps) + 1.4055f;

  if (pulsa == 0 || windMs <= WIND_MS_MIN) {
    windMs = 0;
  }

  windKmh = windMs * 3.6f;

  if (windMs > windGustMs) {
    windGustMs = windMs;
  }
}

// ===================== PEMBACAAN SENSOR HUJAN =====================
int bacaRainRataRata(int jumlah) {
  long total = 0;
  for (int i = 0; i < jumlah; i++) {
    total += analogRead(RAIN_PIN);
    delay(2);
  }
  return total / jumlah;
}

void kalibrasiRain() {
  rainKering = bacaRainRataRata(40);

  Serial.printf("[RAIN] Kalibrasi: nilai KERING = %d (sensor harus kering saat ESP32 dinyalakan)\n",
                rainKering);

  if (rainKering < 1500) {
    Serial.println("[RAIN] PERINGATAN: nilai kering terlalu rendah. Cek kabel AO ke GPIO34, VCC, dan GND modul,");
    Serial.println("       lalu bersihkan papan sensor dari air/kotoran dan nyalakan ulang.");
  }
}

void bacaRain() {
  rainValue = bacaRainRataRata(10);

  int turun = rainKering - rainValue;
  if (turun < RAIN_NOISE) turun = 0;

  rainPercent = constrain(map(turun, 0, RAIN_SPAN_BASAH, 0, 100), 0, 100);

  if (rainPercent < 10)      rainStatus = "KERING";
  else if (rainPercent < 35) rainStatus = "GERIMIS";
  else if (rainPercent < 65) rainStatus = "HUJAN SEDANG";
  else                       rainStatus = "HUJAN LEBAT";

  rainDetected = (digitalRead(RAIN_DO_PIN) == LOW) || rainPercent >= 10;

  Serial.printf("[RAIN] Analog=%d | Kering=%d | DO=%d | Kebasahan=%d%% | Status=%s\n",
                rainValue, rainKering, digitalRead(RAIN_DO_PIN), rainPercent, rainStatus);
}

// ===================== KIRIM DATA KE SERVER =====================
void postJson(const char *path, const String &payload, const char *label) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.printf("[HTTP] %s dilewati: WiFi tidak terhubung\n", label);
    return;
  }

  HTTPClient http;
  http.setConnectTimeout(3000);
  http.setTimeout(5000);
  http.begin(String("http://") + SERVER_IP + ":" + String(SERVER_PORT) + path);
  http.addHeader("Content-Type", "application/json");

  int code = http.POST(payload);

  if (code >= 200 && code < 300) {
    // Hanya kode 2xx yang berarti data benar-benar diterima server
    Serial.printf("[HTTP] %s terkirim (%d)\n", label, code);

  } else if (code > 0) {
    // Server menjawab, tetapi menolak (misalnya 422 = isi data tidak valid)
    Serial.printf("[HTTP] %s DITOLAK server (%d): %s\n", label, code, http.getString().c_str());
    Serial.printf("       data yang dikirim: %s\n", payload.c_str());

  } else {
    Serial.printf("[HTTP] %s GAGAL (%d: %s) -> cek IP server %s & firewall port %u\n",
                  label, code, http.errorToString(code).c_str(),
                  SERVER_IP, SERVER_PORT);
  }

  http.end();
}

// Angka "nan"/"inf" bukan JSON yang sah dan membuat server menolak data (422)
float angkaAman(float v) {
  return (isnan(v) || isinf(v)) ? 0.0f : v;
}

void kirimDataCuaca() {
  String payload = "{";
  payload += "\"device_id\":\"" + String(DEVICE_ID) + "\",";
  payload += "\"suhu\":" + String(angkaAman(lastSuhu), 2) + ",";
  payload += "\"tekanan\":" + String(angkaAman(lastTekanan), 2) + ",";
  payload += "\"ketinggian\":" + String(angkaAman(lastKetinggian), 2) + ",";
  payload += "\"hujan\":" + String(rainPercent) + ",";
  payload += "\"rain_status\":\"" + String(rainStatus) + "\",";
  payload += "\"angin\":" + String(angkaAman(windMs), 2) + ",";
  payload += "\"gust_max\":" + String(angkaAman(windGustMs), 2);
  payload += "}";

  postJson("/cuaca", payload, "Cuaca");
}

void kirimEventPetir(uint8_t jarakKm, uint32_t energi) {
  String payload = "{";
  payload += "\"device_id\":\"" + String(DEVICE_ID) + "\",";
  payload += "\"jarak_km\":" + String(jarakKm) + ",";
  payload += "\"energi\":" + String((unsigned long)energi) + ",";
  payload += "\"jenis\":\"PETIR\"";
  payload += "}";

  postJson("/event", payload, "Event petir");
}

// ===================== WEB HANDLER =====================
void handleRoot() {
  File f = LittleFS.open("/index.html", "r");

  if (!f) {
    server.send(404, "text/plain",
      "index.html tidak ditemukan. Buka dashboard dari laptop: http://IP-LAPTOP:8000");
    return;
  }

  server.streamFile(f, "text/html");
  f.close();
}

void handleData() {
  char json[1100];

  long agoSec = totalPetir > 0
    ? (long)((millis() - lastPetirMs) / 1000)
    : -1;

  snprintf(json, sizeof(json),
    "{"
    "\"deviceId\":\"%s\","
    "\"deviceName\":\"%s\","
    "\"suhu\":%.2f,"
    "\"tekanan\":%.2f,"
    "\"ketinggian\":%.2f,"
    "\"totalPetir\":%lu,"
    "\"totalDisturber\":%lu,"
    "\"totalNoise\":%lu,"
    "\"jarak\":%u,"
    "\"energi\":%lu,"
    "\"petirAgoSec\":%ld,"
    "\"bmpOk\":%s,"
    "\"petirOk\":%s,"
    "\"rssi\":%d,"
    "\"uptimeSec\":%lu,"
    "\"windMs\":%.2f,"
    "\"windKmh\":%.1f,"
    "\"windGustMs\":%.2f,"
    "\"windRps\":%.3f,"
    "\"windPulse\":%lu,"
    "\"windPulseTotal\":%lu,"
    "\"rainValue\":%d,"
    "\"rainPercent\":%d,"
    "\"rainDetected\":%s,"
    "\"rainStatus\":\"%s\""
    "}",

    DEVICE_ID,
    DEVICE_NAME,

    lastSuhu,
    lastTekanan,
    lastKetinggian,

    (unsigned long)totalPetir,
    (unsigned long)totalDisturber,
    (unsigned long)totalNoise,
    lastJarak,
    (unsigned long)lastEnergi,
    agoSec,

    bmpOk ? "true" : "false",
    petirOk ? "true" : "false",

    WiFi.RSSI(),
    (unsigned long)(millis() / 1000),

    windMs,
    windKmh,
    windGustMs,
    windRps,
    (unsigned long)windPulseLast,
    (unsigned long)windPulseTotal,

    rainValue,
    rainPercent,
    rainDetected ? "true" : "false",
    rainStatus
  );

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

  // I2C
  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(100000);

  // BMP280
  Serial.println("\nMemeriksa BMP280...");
  bmpOk = bmp.begin(BMP280_ADDR);
  Serial.println(bmpOk ? "BMP280 BERHASIL TERHUBUNG!" : "BMP280 TIDAK TERDETEKSI!");

  // ANEMOMETER
  pinMode(WIND_PIN, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(WIND_PIN), isrWind, WIND_EDGE);
  Serial.println("\nAnemometer siap!");

  // SENSOR HUJAN
  pinMode(RAIN_PIN, INPUT);
  pinMode(RAIN_DO_PIN, INPUT);
  analogReadResolution(12);
  kalibrasiRain();
  Serial.println("Sensor hujan siap!");

  // AS3935
  Serial.println("\nMemeriksa AS3935...");
  initAS3935();

  // LITTLEFS
  if (!LittleFS.begin(true)) {
    Serial.println("LittleFS gagal dimount!");
  }

  // WIFI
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
    Serial.println("\nWiFi terhubung!");
    Serial.print("IP ESP32: http://");
    Serial.println(WiFi.localIP());
    Serial.printf("Data dikirim ke server: http://%s:%u\n", SERVER_IP, SERVER_PORT);
  } else {
    Serial.println("\nWiFi GAGAL terhubung!");
  }

  // WEB SERVER
  server.on("/", handleRoot);
  server.on("/index.html", handleRoot);
  server.on("/api/data", handleData);
  server.serveStatic("/assets", LittleFS, "/assets");
  server.onNotFound(handleNotFound);
  server.begin();

  Serial.println("\nWeb server berjalan.");
  Serial.println("================================");

  // RESET PENGUKURAN ANGIN
  portENTER_CRITICAL(&windMux);
  windPulse = 0;
  portEXIT_CRITICAL(&windMux);

  waktuWind = millis();
  waktuRain = millis();
  waktuKirim = millis();
}

// ===================== LOOP =====================
void loop() {
  server.handleClient();

  // SENSOR PETIR
  // Selain flag interrupt, cek juga level pin IRQ. Kalau IRQ sempat tetap HIGH
  // (event baru datang saat event lama belum dibaca), tidak ada edge RISING baru
  // dan sensor akan "macet" tanpa pengecekan level ini.
  if (petirOk && (petirIRQ || digitalRead(AS3935_IRQ_PIN) == HIGH)) {
    petirIRQ = false;
    prosesPetir();
  }

  // Kirim event petir yang tertunda
  if (petirPending) {
    petirPending = false;
    kirimEventPetir(pendingJarak, pendingEnergi);
  }

  // BMP280 SETIAP 5 DETIK
  if (bmpOk && millis() - waktuBMP >= intervalBMP) {
    waktuBMP = millis();

    float t = bmp.readTemperature();
    float p = bmp.readPressure() / 100.0F;
    float h = bmp.readAltitude(1013.25);

    if (!isnan(t) && !isnan(p)) {
      lastSuhu = t;
      lastTekanan = p;
      if (!isnan(h)) lastKetinggian = h;
    } else {
      Serial.println("[BMP280] Pembacaan tidak valid (nan), memakai nilai sebelumnya");
    }

    Serial.printf("[BMP280] %.2f C | %.2f hPa | %.2f m\n",
                  lastSuhu, lastTekanan, lastKetinggian);
  }

  // ANEMOMETER SETIAP 5 DETIK
  if (millis() - waktuWind >= intervalWind) {
    bacaWind();

    Serial.printf(
      "[WIND] pulsa=%lu | rps=%.3f | %.2f m/s | %.1f km/h | gust max %.2f m/s | pin%d=%d | total pulsa=%lu\n",
      (unsigned long)windPulseLast, windRps, windMs, windKmh, windGustMs,
      WIND_PIN, digitalRead(WIND_PIN), (unsigned long)windPulseTotal);
  }

  // SENSOR HUJAN SETIAP 5 DETIK
  if (millis() - waktuRain >= intervalRain) {
    waktuRain = millis();
    bacaRain();
  }

  // KIRIM KE SERVER DASHBOARD SETIAP 5 DETIK
  if (millis() - waktuKirim >= intervalKirim) {
    waktuKirim = millis();
    kirimDataCuaca();
  }
}