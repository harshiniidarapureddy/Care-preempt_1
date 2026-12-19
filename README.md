# Care-Preempt (`HWA26-WPNM`)

**Care-Preempt** (`HWA26-WPNM`) is an offline-resilient pre-hospital emergency triage, safety-check, and Hospital ER synchronization platform built on a 100% free, open-source stack.

> **Clinical Safety Notice:** Care-Preempt provides pre-hospital clinical decision support and communication tools to assist—not replace—licensed doctors. In life-threatening emergencies, always contact emergency medical services (`108` / `112`).

---

## System Architecture

```text
+-----------------------------------------------------------------------------+
|                        Citizen & Caregiver PWA (React + Vite)               |
|                                                                             |
|  [/] Citizen Home      [/daily] Daily Care      [/card] ICE ID & Pledge   |
|  - Editorial split hero- 10s Family Check-In  - 400x400 CPAES2 QR PNG   |
|  - Body guide + Voice  - Sun/Moon Meds + TTS  - Lock-screen wallet      |
|  - 110 BPM CPR coach   - OTC Allergy Check    - NOTTO/THOA pledge form  |
|                                                                             |
|  [/family] Family Monitor  [/portal] Staff Portal  [/er] ER Console         |
|  - Live check-in & meds    - RBAC Sign-In        - Sorted SSE queue        |
|  - Sparkline vital trends  - HOSP-ER-108 / Admin - Bed reserve + Print SBAR|
|                                                                             |
|  [/admin] Admin Console: Hospital CRUD, DPDP audit_logs, SQLite DB & ROI    |
|                                                                             |
|   Browser IndexedDB Sync Queue + Web Crypto / @noble/ciphers AES-256-GCM    |
+--------------------------------------+--------------------------------------+
                                       |
                   HTTP/JSON + Server-Sent Events (/api/stream, 20s heartbeat)
                                       |
+--------------------------------------v--------------------------------------+
|              Node.js + Express Server (server.ts :3000)                     |
|                                                                             |
|  - Deterministic NEWS2 + ESI Engine (<5ms, zero external dependency)        |
|  - 4-Tier 3s Timeout Helper: Gemini -> Groq -> Ollama -> Offline (EN/TE/HI) |
|  - Symptom-Aware Capability & Diversion Hospital Routing                    |
|  - scrypt + HMAC-SHA256 In-Memory RBAC + DPDP 2023 audit_logs               |
|  - SQLite in WAL Mode (serverDb.ts -> ./data/care_preempt.db)               |
+--------------------------------------^--------------------------------------+
                                       |
                           POST /api/vitals/ingest
                                       |
+--------------------------------------+--------------------------------------+
|   ESP32 MAX30102 | Web Bluetooth (0x180D) | Health Connect CSV/JSON Bridge  |
+-----------------------------------------------------------------------------+
```

---

## Seven Separated Routes

| Route | Purpose | Access |
| --- | --- | --- |
| `/` | **Citizen Home**: Official split hero with bundled editorial photography, EN/TE/HI toggle, Read-Aloud TTS, Demo Safe-Dial (`0000000000` ON by default, `108` OFF), 15-second Safety Check, interactive body guide + 6 symptom tiles + Voice mic, Traffic-Light RED/YELLOW/GREEN steps, 110 BPM Bystander CPR Coach, live Golden Hour timer, capability-matched hospital card, 400×400px `CPAES2:` AES-GCM-256 QR. | Zero Login (Zero Jargon) |
| `/daily` | **Daily Care & Medicine Helper**: 10-second `"I Feel Good Today"` wellness check-in synced via SSE to `/family`, Sunrise/Sun/Moon visual pill schedule with EN/TE/HI voice read-aloud (`Hear`) & SQLite-persisted `"Taken"` toggles, and instant OTC allergy & safety checker. | Zero Login (Zero Jargon) |
| `/card` | **Emergency ID & Organ Pledge**: Generates 400×400px encrypted (`CPAES2:`) ICE Medical ID QR PNG + lock-screen wallet preview with DPDP Act 2023 consent; NOTTO/THOA 5-step Organ Donation guide + Voluntary Pledge form (`POST /api/pledge`) with downloadable SVG certificate. | Zero Login (Zero Jargon) |
| `/family` | **Family Caregiver Monitor**: Patient code switcher (`SYNTH-PT-001`–`004`), live daily check-in & Sunrise/Sun/Moon medicine compliance synced from `/daily`, live SSE vitals, inline SVG sparkline trendlines, SAFE/ALERT/ER BED RESERVED banner, live hospital map, Safe-Dial-aware Call buttons. | Zero Login (Zero Jargon) |
| `/portal` | **Hospital & Operations Staff Portal**: Unified RBAC sign-in for ER Clinician (`HOSP-ER-108`) and Hospital Administrator (`ADMIN-CP-01`) with First-Run Setup and 1-click Evaluator Access. | Staff RBAC Portal |
| `/er` | **ER Doctor Console**: Real-time SSE RED/YELLOW/GREEN queue, live wait timers, `Accept & Reserve ER Bed` (updates bay counts & family view), Printable SBAR sheet (`Print SBAR`), Triple-Mode Offline QR Intake (with DPDP audit logging), Recharts analytics. | Staff RBAC (`HOSP-ER-108`) |
| `/admin` | **Hospital Admin & Telemetry**: Live Partner Hospital Bed & Specialist Capability CRUD (`24/7 Cath Lab`, `Trauma ICU`, `Blood Bank`, `Pediatric`, Diversion toggle), DPDP Act 2023 `audit_logs` ledger (including daily wellness check-ins), ESP32 Simulator, BLE `0x180D`, Health Connect CSV/JSON, Read-Only SQLite DB Browser (including `daily_checkins`), ROI calculator. | Admin RBAC (`ADMIN-CP-01`) |

---

## Quick Start (Local Development)

**Prerequisites:** Node.js `20+` (`22+` recommended)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Phase 2 Demo Instructions

- **Wearables:** `/admin` provides sandbox sensor controls and BLE/Health Connect integration endpoints. Real values are labelled `REAL_BLE` or `HEALTH_CONNECT`; simulator values are labelled `DEMO`; user-entered values are `MANUAL`.
- **Deterioration:** Incoming readings are compared with each synthetic patient's individual baseline. Sustained deterioration uses three readings in a ten-minute configurable window.
- **Triage:** Open the patient triage flow or call `GET /api/triage/validation-report`; download `GET /api/triage/validation-report.csv`. The 40-vignette dataset is pending clinician/pharmacy-faculty review and is not a clinical validation.
- **Hospital sandbox:** `/er` is explicitly a sandbox dashboard. Staff can accept/reserve or decline an incoming case. `/family` shows the resulting patient-facing status.
- **Roles:** `HOSP-ER-108` is hospital staff; `ADMIN-CP-01` is admin. Unauthorized API writes return HTTP 403. Login brute-force/rate limits return HTTP 429.
- **Languages:** Use the English, Telugu, or Hindi switch in the header. Text-to-speech uses `en-IN`, `te-IN`, or `hi-IN`.

### Optional Environment Variables (`.env.example`)

```bash
PORT=3000
CARE_PREEMPT_DB_PATH=./data/care_preempt.db
GEMINI_API_KEY=            # Tier 1 optional (3s AbortController -> falls back cleanly)
GROQ_API_KEY=              # Tier 2 optional (llama-3.1-8b-instant)
OLLAMA_URL=                # Tier 3 optional (http://localhost:11434 or http://host.docker.internal:11434)
OLLAMA_MODEL=llama3.2:1b
QR_SHARED_SECRET=          # Optional pre-provisioned AES-256-GCM facility key override
ER_STAFF_PASSCODE=         # Optional override for HOSP-ER-108
ADMIN_STAFF_PASSCODE=      # Optional override for ADMIN-CP-01
DISABLE_DEMO_LOGIN=false
```

---

## Docker Deployment (`node:20-bookworm-slim`)

```bash
docker compose up --build -d
```

SQLite WAL data persists in `./data/care_preempt.db` bound to `/app/data`, and Ollama on the host is reachable from inside the container via `OLLAMA_URL=http://host.docker.internal:11434`.

---

## Airplane-Mode & Cross-Device Offline QR Walkthrough

1. Open `/` on **Device A** (even on plain HTTP LAN such as `http://192.168.x.x:3000` where `crypto.subtle` is restricted — `@noble/ciphers` AES-256-GCM automatically engages).
2. Tap any symptom card (or trigger `SOS`), open **Show Offline Emergency QR Card**, and tap **Download Emergency Card PNG** (`400×400px`, error correction `'M'`, compact `<250`-byte payload encrypted under the shared facility key `CPAES2:...`).
3. Turn off internet / Wi-Fi on **Device B** (`/er` open as a cached PWA), upload the PNG or scan it via camera. `jsQR` + `@noble/ciphers` / `crypto.subtle` decrypts it **100% offline** in `<2ms` without key exchange.

---

## Honest Browser Capability Matrix

| Capability | HTTPS / `localhost` | Plain HTTP LAN (`192.168.x.x`) | How Care-Preempt Handles It |
| --- | --- | --- | --- |
| **AES-256-GCM QR Crypto** | Native `crypto.subtle` | `@noble/ciphers/aes` fallback | Identical `CPAES2:` wire format; cross-device interoperable. |
| **Voice Read-Aloud (`speechSynthesis`)** | Native OS voices | Native OS voices | Checks `getVoices()`; falls back cleanly to English + non-blocking banner if `te-IN`/`hi-IN` pack is absent. |
| **Web Bluetooth HR (`0x180D`)** | Supported (Chromium) | Blocked by browser security | Shows clear notice and keeps ESP32 HTTP POST & Health Connect CSV/JSON active. |
| **108 Call / SMS** | Explicit `tel:` / `sms:` | Explicit `tel:` / `sms:` | **Demo Safe-Dial: ON** dials `0000000000` by default (labeled `Production target: 108`). |
| **ER Sound Alerts** | Requires 1 click | Requires 1 click | Dedicated **Enable Sound Alerts** button runs `AudioContext.resume()`. |

---

## Hardware & Wearable Bridges (`/admin`)

- **ESP32 + MAX30102:** Flash `/firmware/esp32_max30102.ino` (`MAX30105.h` + `heartRate.h` + `spo2_algorithm.h`), streaming every 5s to `POST /api/vitals/ingest` for `SYNTH-PT-001`.
- **Web Bluetooth (`0x180D`):** Pair any standard BLE Heart Rate monitor directly in `/admin`.
- **Health Connect CSV/JSON Bridge:** Download the synthetic sample CSV or upload an Android Health Connect export in `/admin`.

---

## Automated Verification & Load Testing

```bash
# Vitest unit + crypto + 400x400 QR + HTTP RBAC suite
npm test

# Node Test Runner (Clinical core, daily care logic, Haversine routing, speech parser, server APIs)
npx tsx --test src/lib/dailyCareLogic.test.ts src/lib/news2Engine.test.ts src/lib/carePreemptCore.test.ts server.test.ts

# Zero-dependency 20-concurrent Node.js load test (asserts p95 < 100ms)
npm run test:load:node

# TypeScript & Production Build
npm run lint
npm run build
```

Import `/tests/postman_collection.json` in Postman or Newman to verify API contracts end-to-end.
