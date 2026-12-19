import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

function openSqliteEngine(filePath: string): { instance: any; engineName: string } {
  try {
    const BetterSqlite3 = require("better-sqlite3") as new (p: string) => any;
    return { instance: new BetterSqlite3(filePath), engineName: "better-sqlite3" };
  } catch {
    const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: any };
    return { instance: new DatabaseSync(filePath), engineName: "node:sqlite" };
  }
}

export interface ReadOnlyDbTableSnapshot {
  table:
    | "patients"
    | "daily_checkins"
    | "er_handovers"
    | "vitals_readings"
    | "heartpulse_measurements"
    | "alert_events"
    | "partner_hospitals"
    | "audit_logs";
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}

export interface PersistedHeartPulseMeasurement {
  id: string;
  patientId: string;
  bpm: number;
  spo2: null;
  durationSec: number;
  signalQuality: "good" | "moderate" | "poor";
  signalScore: number;
  ibisCount: number;
  sampleRateHz: number;
  source: "camera_ppg";
  recordedAt: string;
  createdTs?: number;
}

export interface PersistedDailyCheckinRow {
  id?: number;
  patientId: string;
  checkinType: "wellness" | "medication";
  itemKey: string;
  itemLabel: string;
  timeSlot: string;
  status: string;
  checkinDate: string;
  recordedAt: string;
}

export interface PersistedAuditLog {
  id?: number;
  action: string;
  actorRole: string;
  actorId: string;
  targetId?: string;
  detail: string;
  createdAt: string;
}

export interface PersistedErCase {
  id: string;
  caseId: string;
  patientId: string;
  patientName: string;
  bloodGroup: string;
  esiLevel: 1 | 2 | 3 | 4 | 5;
  esiTitle: string;
  news2Score: number;
  riskIndex: number;
  dispatchType: "MANUAL" | "AUTO-DISPATCHED (UNRESPONSIVE)" | "OFFLINE-QR-INTAKE";
  symptomsSummary: string;
  vitalsMode: "skip" | "demo" | "ble" | "voice" | "manual";
  vitalsSummary: string;
  sbar: {
    situation: string;
    background: string;
    assessment: string;
    recommendation: string;
  };
  dispatchedAt: string;
  status: "incoming" | "bed_ready" | "admitted" | "declined";
  assignedBay?: string;
  acceptedAt?: string;
  declinedAt?: string;
  arrivalAt?: string;
  source: "citizen_console" | "ambulance_feed" | "offline_qr";
}

export interface PersistedVitalReading {
  id?: number;
  patientId: string;
  heartRate: number;
  spo2: number;
  tempF: number;
  respRate: number;
  source: string;
  recordedAt: string;
}

export interface PersistedAlertEvent {
  id: string;
  patientId: string;
  eventType:
    | "PREEMPTIVE_WARNING"
    | "FALSE_ALARM_DISMISSED"
    | "AUTO_DISPATCHED"
    | "MANUAL_DISPATCH"
    | "BED_READY";
  headline: string;
  detail: string;
  createdAt: string;
}

export interface PersistedOrganPledge {
  id: string;
  pledgeCode: string;
  donorLabel: string;
  city: string;
  organs: string[];
  sha256Hash: string;
  createdAt: string;
}

export interface PersistedPartnerHospital {
  id: string;
  hospitalCode: string;
  name: string;
  city: string;
  erBaysOpen: number;
  erBaysTotal: number;
  icuBedsOpen: number;
  icuBedsTotal: number;
  status: "accepting" | "diversion";
  hasCathLab: boolean;
  hasTraumaIcu: boolean;
  hasBloodBank: boolean;
  hasPediatric: boolean;
  lat: number;
  lng: number;
  address: string;
  phone: string;
  onboardedAt: string;
}

export interface PersistedStaffCredential {
  role: "er_staff" | "platform_admin";
  salt: string;
  hashHex: string;
  updatedAt: string;
}

export class CarePreemptDatabase {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private db: any;
  public readonly dbPath: string;
  public readonly walEnabled: boolean;
  public readonly engineName: string;

  constructor(filePath?: string) {
    const primaryPath =
      filePath ||
      process.env.CARE_PREEMPT_DB_PATH ||
      process.env.SQLITE_DB_PATH ||
      path.join(process.cwd(), "data", "care_preempt.db");

    const candidatePaths =
      primaryPath === ":memory:"
        ? [":memory:"]
        : [primaryPath, path.join(os.tmpdir(), "care_preempt.db"), ":memory:"];

    let openedPath = ":memory:";
    let walEnabled = false;
    let openedEngine = "better-sqlite3";
    let lastErr: unknown;

    for (const candidate of candidatePaths) {
      try {
        if (candidate !== ":memory:") {
          fs.mkdirSync(path.dirname(candidate), { recursive: true });
        }
        const { instance, engineName } = openSqliteEngine(candidate);
        if (candidate !== ":memory:") {
          instance.exec("PRAGMA journal_mode = WAL;");
          const modeRow = instance.prepare("PRAGMA journal_mode;").get() as
            | { journal_mode?: string }
            | undefined;
          walEnabled = String(modeRow?.journal_mode || "").toLowerCase() === "wal";
          instance.exec("PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
        } else {
          walEnabled = false;
        }
        this.db = instance;
        openedPath = candidate;
        openedEngine = engineName;
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!this.db) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error("Failed to initialize CarePreemptDatabase");
    }

    this.dbPath = openedPath;
    this.walEnabled = walEnabled;
    this.engineName = openedEngine;

    this.initializeSchema();
    this.seedSyntheticRecordsIfEmpty();
  }

  private initializeSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS patients (
        patient_id TEXT PRIMARY KEY,
        age INTEGER NOT NULL,
        blood_group TEXT NOT NULL,
        allergies TEXT NOT NULL,
        medications TEXT NOT NULL,
        baseline_hr INTEGER NOT NULL,
        baseline_spo2 INTEGER NOT NULL,
        baseline_temp_f REAL NOT NULL,
        baseline_resp_rate INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS vitals_readings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        patient_id TEXT NOT NULL,
        heart_rate INTEGER NOT NULL,
        spo2 INTEGER NOT NULL,
        temp_f REAL NOT NULL,
        resp_rate INTEGER NOT NULL DEFAULT 16,
        source TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_vitals_patient_time
        ON vitals_readings (patient_id, id DESC);

      CREATE TABLE IF NOT EXISTS er_handovers (
        id TEXT PRIMARY KEY,
        case_id TEXT UNIQUE NOT NULL,
        patient_id TEXT NOT NULL,
        patient_name TEXT NOT NULL,
        blood_group TEXT NOT NULL,
        esi_level INTEGER NOT NULL,
        esi_title TEXT NOT NULL,
        news2_score INTEGER NOT NULL DEFAULT 0,
        risk_index INTEGER NOT NULL DEFAULT 0,
        dispatch_type TEXT NOT NULL DEFAULT 'MANUAL',
        symptoms_summary TEXT NOT NULL,
        vitals_mode TEXT NOT NULL,
        vitals_summary TEXT NOT NULL,
        sbar_json TEXT NOT NULL,
        dispatched_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'incoming',
        assigned_bay TEXT,
        accepted_at TEXT,
        declined_at TEXT,
        arrival_at TEXT,
        source TEXT NOT NULL DEFAULT 'citizen_console',
        created_ts INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alert_events (
        id TEXT PRIMARY KEY,
        patient_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        headline TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_ts INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS organ_pledges (
        id TEXT PRIMARY KEY,
        pledge_code TEXT UNIQUE NOT NULL,
        donor_label TEXT NOT NULL,
        city TEXT NOT NULL,
        organs_json TEXT NOT NULL,
        sha256_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS partner_hospitals (
        id TEXT PRIMARY KEY,
        hospital_code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        er_bays_open INTEGER NOT NULL,
        er_bays_total INTEGER NOT NULL,
        icu_beds_open INTEGER NOT NULL,
        icu_beds_total INTEGER NOT NULL,
        status TEXT NOT NULL,
        has_cath_lab INTEGER NOT NULL DEFAULT 0,
        has_trauma_icu INTEGER NOT NULL DEFAULT 0,
        has_blood_bank INTEGER NOT NULL DEFAULT 0,
        has_pediatric INTEGER NOT NULL DEFAULT 0,
        lat REAL NOT NULL DEFAULT 17.0932,
        lng REAL NOT NULL DEFAULT 82.0715,
        address TEXT NOT NULL DEFAULT 'Sector Medical Zone',
        phone TEXT NOT NULL DEFAULT '108',
        onboarded_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS staff_credentials (
        role TEXT PRIMARY KEY,
        salt TEXT NOT NULL,
        hash_hex TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        target_id TEXT,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_checkins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        patient_id TEXT NOT NULL,
        checkin_type TEXT NOT NULL,
        item_key TEXT NOT NULL,
        item_label TEXT NOT NULL,
        time_slot TEXT NOT NULL,
        status TEXT NOT NULL,
        checkin_date TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_daily_checkins_patient_date
        ON daily_checkins (patient_id, checkin_date, id DESC);

      CREATE TABLE IF NOT EXISTS heartpulse_measurements (
        id TEXT PRIMARY KEY,
        patient_id TEXT NOT NULL,
        bpm INTEGER NOT NULL,
        spo2 INTEGER,
        duration_sec REAL NOT NULL,
        signal_quality TEXT NOT NULL,
        signal_score REAL NOT NULL,
        ibis_count INTEGER NOT NULL,
        sample_rate_hz REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'camera_ppg',
        recorded_at TEXT NOT NULL,
        created_ts INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_heartpulse_patient_ts
        ON heartpulse_measurements (patient_id, created_ts DESC);
    `);

    // Backward-compatible column check for existing SQLite files
    try {
      const cols = this.db.prepare("PRAGMA table_info(vitals_readings)").all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === "resp_rate")) {
        this.db.exec("ALTER TABLE vitals_readings ADD COLUMN resp_rate INTEGER NOT NULL DEFAULT 16;");
      }
      const handoverCols = this.db.prepare("PRAGMA table_info(er_handovers)").all() as Array<{ name: string }>;
      const handoverNames = new Set(handoverCols.map((column) => column.name));
      if (!handoverNames.has("accepted_at")) {
        this.db.exec("ALTER TABLE er_handovers ADD COLUMN accepted_at TEXT;");
      }
      if (!handoverNames.has("declined_at")) {
        this.db.exec("ALTER TABLE er_handovers ADD COLUMN declined_at TEXT;");
      }
      if (!handoverNames.has("arrival_at")) {
        this.db.exec("ALTER TABLE er_handovers ADD COLUMN arrival_at TEXT;");
      }
      const hospCols = this.db.prepare("PRAGMA table_info(partner_hospitals)").all() as Array<{ name: string }>;
      const hospColNames = new Set(hospCols.map((c) => c.name));
      const alterations: Array<[string, string]> = [
        ["has_cath_lab", "ALTER TABLE partner_hospitals ADD COLUMN has_cath_lab INTEGER NOT NULL DEFAULT 0;"],
        ["has_trauma_icu", "ALTER TABLE partner_hospitals ADD COLUMN has_trauma_icu INTEGER NOT NULL DEFAULT 0;"],
        ["has_blood_bank", "ALTER TABLE partner_hospitals ADD COLUMN has_blood_bank INTEGER NOT NULL DEFAULT 0;"],
        ["has_pediatric", "ALTER TABLE partner_hospitals ADD COLUMN has_pediatric INTEGER NOT NULL DEFAULT 0;"],
        ["lat", "ALTER TABLE partner_hospitals ADD COLUMN lat REAL NOT NULL DEFAULT 17.0932;"],
        ["lng", "ALTER TABLE partner_hospitals ADD COLUMN lng REAL NOT NULL DEFAULT 82.0715;"],
        ["address", "ALTER TABLE partner_hospitals ADD COLUMN address TEXT NOT NULL DEFAULT 'Sector Medical Zone';"],
        ["phone", "ALTER TABLE partner_hospitals ADD COLUMN phone TEXT NOT NULL DEFAULT '108';"],
      ];
      for (const [col, sql] of alterations) {
        if (!hospColNames.has(col)) {
          this.db.exec(sql);
        }
      }
      // Ensure seeded partner hospitals have rich coordinates & capability flags after upgrade
      this.db
        .prepare(
          `UPDATE partner_hospitals SET has_cath_lab = 1, has_trauma_icu = 1, has_blood_bank = 1, has_pediatric = 1, lat = 17.0782, lng = 82.0928, address = 'Medical Bypass Road, Sector 3' WHERE id = 'hosp-sec1-01' AND has_cath_lab = 0`
        )
        .run();
      this.db
        .prepare(
          `UPDATE partner_hospitals SET has_blood_bank = 1, has_pediatric = 1, lat = 17.1045, lng = 82.0842, address = 'District Avenue, Sector 2' WHERE id = 'hosp-sec2-02' AND has_blood_bank = 0`
        )
        .run();
      this.db
        .prepare(
          `UPDATE partner_hospitals SET has_trauma_icu = 1, lat = 17.1392, lng = 82.1335, address = 'Peripheral Highway Mile 12' WHERE id = 'hosp-hw-03' AND has_trauma_icu = 0`
        )
        .run();
    } catch {
      // ignore if already present
    }
  }

  private seedSyntheticRecordsIfEmpty() {
    const patientsCount = this.db
      .prepare("SELECT COUNT(*) as cnt FROM patients")
      .get() as { cnt: number };
    if (patientsCount.cnt === 0) {
      const insertPatient = this.db.prepare(`
        INSERT OR IGNORE INTO patients (
          patient_id, age, blood_group, allergies, medications,
          baseline_hr, baseline_spo2, baseline_temp_f, baseline_resp_rate
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertPatient.run("SYNTH-PT-001", 64, "O+", "Penicillin", "Metformin 500mg, Atorvastatin 10mg", 74, 99, 98.4, 16);
      insertPatient.run("SYNTH-PT-002", 61, "B+", "Sulfa drugs", "Amlodipine 5mg, Clopidogrel 75mg", 84, 96, 98.6, 18);
      insertPatient.run("SYNTH-PT-003", 44, "A+", "No known drug allergies", "Levothyroxine 50mcg", 78, 98, 98.5, 17);
      insertPatient.run("SYNTH-PT-004", 29, "AB+", "None reported", "None daily", 72, 99, 98.2, 15);
    }

    const handoverCount = this.db
      .prepare("SELECT COUNT(*) as cnt FROM er_handovers")
      .get() as { cnt: number };

    if (handoverCount.cnt === 0) {
      const now = Date.now();
      this.upsertHandover(
        {
          id: "er-seed-1",
          caseId: "CASE-2026-3812",
          patientId: "SYNTH-PT-002",
          patientName: "Synthetic Patient 002",
          bloodGroup: "B+",
          esiLevel: 2,
          esiTitle: "ESI Level 2 — Emergent",
          news2Score: 6,
          riskIndex: 74,
          dispatchType: "MANUAL",
          symptomsSummary: "Chest Pain, Can't Breathe",
          vitalsMode: "ble",
          vitalsSummary: "HR 134 BPM · SpO2 93% · Temp 98.8°F · RR 22/min",
          sbar: {
            situation:
              "SYNTH-PT-002 (61y, Blood B+) presenting with acute substernal chest pressure and dyspnea.",
            background:
              "Allergies: Sulfa drugs. Regular Meds: Amlodipine 5mg OD, Clopidogrel 75mg OD.",
            assessment:
              "HR 134 BPM, SpO2 93%, Temp 98.8°F, RR 22/min (NEWS2 6). High-risk cardiopulmonary presentation.",
            recommendation:
              "Prepare ER Bay 2 with 12-lead ECG, troponin draw, and supplemental O2.",
          },
          dispatchedAt: "10 mins ago",
          status: "bed_ready",
          assignedBay: "ER Bay 2",
          source: "ambulance_feed",
        },
        now - 600_000
      );

      this.upsertHandover(
        {
          id: "er-seed-2",
          caseId: "CASE-2026-3804",
          patientId: "SYNTH-PT-003",
          patientName: "Synthetic Patient 003",
          bloodGroup: "A+",
          esiLevel: 3,
          esiTitle: "ESI Level 3 — Urgent",
          news2Score: 3,
          riskIndex: 42,
          dispatchType: "MANUAL",
          symptomsSummary: "High Fever, Dizziness",
          vitalsMode: "manual",
          vitalsSummary: "HR 106 BPM · SpO2 96% · Temp 102.2°F · RR 19/min",
          sbar: {
            situation:
              "SYNTH-PT-003 (44y, Blood A+) reporting persistent high fever with orthostatic dizziness.",
            background:
              "Allergies: No known drug allergies. Regular Meds: Levothyroxine 50mcg OD.",
            assessment:
              "NEWS2 3 (Temp 102.2°F, HR 106 BPM). Moderate urgency requiring physician assessment and hydration.",
            recommendation:
              "Route to Sector 2 Community Hospital urgent desk; check fever panel.",
          },
          dispatchedAt: "24 mins ago",
          status: "incoming",
          source: "citizen_console",
        },
        now - 1_440_000
      );

      this.upsertHandover(
        {
          id: "er-seed-3",
          caseId: "CASE-2026-3798",
          patientId: "SYNTH-PT-004",
          patientName: "Synthetic Patient 004",
          bloodGroup: "AB+",
          esiLevel: 4,
          esiTitle: "ESI Level 4 — Less Urgent",
          news2Score: 0,
          riskIndex: 14,
          dispatchType: "MANUAL",
          symptomsSummary: "Mild Headache",
          vitalsMode: "manual",
          vitalsSummary: "HR 72 BPM · SpO2 99% · Temp 98.2°F · RR 15/min",
          sbar: {
            situation: "SYNTH-PT-004 (29y, Blood AB+) presenting with mild tension headache.",
            background: "No chronic conditions documented.",
            assessment: "NEWS2 0. Normal resting vitals. Stable for primary health clinic evaluation.",
            recommendation: "Right-sized care: route to nearest PHC to prevent ER crowding.",
          },
          dispatchedAt: "38 mins ago",
          status: "admitted",
          assignedBay: "PHC Fast-Track",
          source: "citizen_console",
        },
        now - 2_280_000
      );
    }

    const vitalsCount = this.db
      .prepare("SELECT COUNT(*) as cnt FROM vitals_readings")
      .get() as { cnt: number };
    if (vitalsCount.cnt === 0) {
      const seeds: PersistedVitalReading[] = [
        {
          patientId: "SYNTH-PT-001",
          heartRate: 74,
          spo2: 99,
          tempF: 98.4,
          respRate: 16,
          source: "baseline-seed",
          recordedAt: new Date().toISOString(),
        },
        {
          patientId: "SYNTH-PT-002",
          heartRate: 84,
          spo2: 96,
          tempF: 98.6,
          respRate: 18,
          source: "baseline-seed",
          recordedAt: new Date().toISOString(),
        },
        {
          patientId: "SYNTH-PT-003",
          heartRate: 78,
          spo2: 98,
          tempF: 98.5,
          respRate: 17,
          source: "baseline-seed",
          recordedAt: new Date().toISOString(),
        },
        {
          patientId: "SYNTH-PT-004",
          heartRate: 72,
          spo2: 99,
          tempF: 98.2,
          respRate: 15,
          source: "baseline-seed",
          recordedAt: new Date().toISOString(),
        },
      ];
      for (const s of seeds) {
        this.insertVital(s);
      }
    }

    const eventsCount = this.db
      .prepare("SELECT COUNT(*) as cnt FROM alert_events")
      .get() as { cnt: number };
    if (eventsCount.cnt === 0) {
      this.insertAlertEvent({
        id: "evt-seed-1",
        patientId: "SYNTH-PT-001",
        eventType: "PREEMPTIVE_WARNING",
        headline: "Safe Baseline Monitoring Active (SYNTH-PT-001)",
        detail: "Resting Pulse 74 BPM, Oxygen 99%, Temperature 98.4°F, Breathing 16/min.",
        createdAt: new Date().toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }),
      });
    }

    const hospCount = this.db
      .prepare("SELECT COUNT(*) as cnt FROM partner_hospitals")
      .get() as { cnt: number };
    if (hospCount.cnt === 0) {
      const seededHospitals: PersistedPartnerHospital[] = [
        {
          id: "hosp-sec1-01",
          hospitalCode: "HOSP-ER-108",
          name: "Apex 24x7 Cardiac & Trauma ICU",
          city: "Sector 1 Medical Zone",
          erBaysOpen: 5,
          erBaysTotal: 8,
          icuBedsOpen: 6,
          icuBedsTotal: 12,
          status: "accepting",
          hasCathLab: true,
          hasTraumaIcu: true,
          hasBloodBank: true,
          hasPediatric: true,
          lat: 17.0782,
          lng: 82.0928,
          address: "Medical Bypass Road, Sector 3",
          phone: "108",
          onboardedAt: "2026-01-14",
        },
        {
          id: "hosp-sec2-02",
          hospitalCode: "HOSP-ER-204",
          name: "Central Community Health Hospital",
          city: "Sector 2 Medical Zone",
          erBaysOpen: 6,
          erBaysTotal: 8,
          icuBedsOpen: 2,
          icuBedsTotal: 6,
          status: "accepting",
          hasCathLab: false,
          hasTraumaIcu: false,
          hasBloodBank: true,
          hasPediatric: true,
          lat: 17.1045,
          lng: 82.0842,
          address: "District Avenue, Sector 2",
          phone: "108",
          onboardedAt: "2026-02-02",
        },
        {
          id: "hosp-hw-03",
          hospitalCode: "HOSP-ER-319",
          name: "Highway 24x7 Oxygen & Stabilization Unit",
          city: "Peripheral Highway Corridor",
          erBaysOpen: 4,
          erBaysTotal: 6,
          icuBedsOpen: 2,
          icuBedsTotal: 6,
          status: "accepting",
          hasCathLab: false,
          hasTraumaIcu: true,
          hasBloodBank: false,
          hasPediatric: false,
          lat: 17.1392,
          lng: 82.1335,
          address: "Peripheral Highway Mile 12",
          phone: "108",
          onboardedAt: "2026-02-19",
        },
        {
          id: "hosp-phc-04",
          hospitalCode: "HOSP-PHC-104",
          name: "Sector 1 Primary Health Clinic",
          city: "Sector 1 Medical Zone",
          erBaysOpen: 4,
          erBaysTotal: 4,
          icuBedsOpen: 0,
          icuBedsTotal: 0,
          status: "accepting",
          hasCathLab: false,
          hasTraumaIcu: false,
          hasBloodBank: false,
          hasPediatric: true,
          lat: 17.0938,
          lng: 82.0712,
          address: "Civic Road Block A, Sector 1",
          phone: "104",
          onboardedAt: "2026-01-10",
        },
      ];
      for (const h of seededHospitals) {
        this.insertPartnerHospital(h);
      }
    }

    const auditCount = this.db
      .prepare("SELECT COUNT(*) as cnt FROM audit_logs")
      .get() as { cnt: number };
    if (auditCount.cnt === 0) {
      this.insertAuditLog({
        action: "SYSTEM_BOOT_DPDP_GUARD",
        actorRole: "system",
        actorId: "HWA26-WPNM",
        targetId: "SQLITE_WAL",
        detail: "Initialized DPDP Act 2023 access audit trail with synthetic records only.",
        createdAt: new Date().toISOString(),
      });
    }

    const dailyCount = this.db
      .prepare("SELECT COUNT(*) as cnt FROM daily_checkins")
      .get() as { cnt: number };
    if (dailyCount.cnt === 0) {
      const today = new Date().toISOString().slice(0, 10);
      const nowTime = "08:15 AM";
      this.upsertDailyCheckin({
        patientId: "SYNTH-PT-002",
        checkinType: "wellness",
        itemKey: "daily_okay",
        itemLabel: "I Feel Good Today",
        timeSlot: "Morning",
        status: "okay",
        checkinDate: today,
        recordedAt: nowTime,
      });
      this.upsertDailyCheckin({
        patientId: "SYNTH-PT-002",
        checkinType: "medication",
        itemKey: "pt2-morning-amlodipine",
        itemLabel: "Amlodipine 5mg",
        timeSlot: "Morning",
        status: "taken",
        checkinDate: today,
        recordedAt: nowTime,
      });
      this.upsertDailyCheckin({
        patientId: "SYNTH-PT-003",
        checkinType: "wellness",
        itemKey: "daily_okay",
        itemLabel: "I Feel Good Today",
        timeSlot: "Morning",
        status: "okay",
        checkinDate: today,
        recordedAt: "08:30 AM",
      });
    }
  }

  getStaffCredential(role: "er_staff" | "platform_admin"): PersistedStaffCredential | null {
    const row = this.db
      .prepare("SELECT role, salt, hash_hex, updated_at FROM staff_credentials WHERE role = ?")
      .get(role) as
      | { role: "er_staff" | "platform_admin"; salt: string; hash_hex: string; updated_at: string }
      | undefined;
    if (!row) return null;
    return {
      role: row.role,
      salt: row.salt,
      hashHex: row.hash_hex,
      updatedAt: row.updated_at,
    };
  }

  hasAnyStaffCredential(): boolean {
    const row = this.db
      .prepare("SELECT COUNT(*) as cnt FROM staff_credentials")
      .get() as { cnt: number };
    return row.cnt > 0;
  }

  upsertStaffCredential(cred: PersistedStaffCredential): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO staff_credentials (role, salt, hash_hex, updated_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(cred.role, cred.salt, cred.hashHex, cred.updatedAt);
  }

  insertVital(reading: PersistedVitalReading): PersistedVitalReading {
    const stmt = this.db.prepare(
      `INSERT INTO vitals_readings (patient_id, heart_rate, spo2, temp_f, resp_rate, source, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const info = stmt.run(
      reading.patientId,
      reading.heartRate,
      reading.spo2,
      reading.tempF,
      reading.respRate ?? 16,
      reading.source,
      reading.recordedAt
    );
    return { ...reading, id: Number(info.lastInsertRowid) };
  }

  getLatestVitals(patientId: string, limit = 15): PersistedVitalReading[] {
    const rows = this.db
      .prepare(
        `SELECT id, patient_id, heart_rate, spo2, temp_f, resp_rate, source, recorded_at
         FROM vitals_readings
         WHERE patient_id = ?
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(patientId, limit) as Array<{
      id: number;
      patient_id: string;
      heart_rate: number;
      spo2: number;
      temp_f: number;
      resp_rate: number;
      source: string;
      recorded_at: string;
    }>;
    return rows.reverse().map((r) => ({
      id: r.id,
      patientId: r.patient_id,
      heartRate: r.heart_rate,
      spo2: r.spo2,
      tempF: r.temp_f,
      respRate: r.resp_rate ?? 16,
      source: r.source,
      recordedAt: r.recorded_at,
    }));
  }

  upsertHandover(item: PersistedErCase, createdTs = Date.now()): PersistedErCase {
    const stmt = this.db.prepare(`
      INSERT INTO er_handovers (
        id, case_id, patient_id, patient_name, blood_group, esi_level, esi_title,
        news2_score, risk_index, dispatch_type, symptoms_summary, vitals_mode,
        vitals_summary, sbar_json, dispatched_at, status, assigned_bay, source, created_ts
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(case_id) DO UPDATE SET
        patient_name = excluded.patient_name,
        blood_group = excluded.blood_group,
        esi_level = excluded.esi_level,
        esi_title = excluded.esi_title,
        news2_score = excluded.news2_score,
        risk_index = excluded.risk_index,
        dispatch_type = excluded.dispatch_type,
        symptoms_summary = excluded.symptoms_summary,
        vitals_mode = excluded.vitals_mode,
        vitals_summary = excluded.vitals_summary,
        sbar_json = excluded.sbar_json,
        dispatched_at = excluded.dispatched_at,
        status = excluded.status,
        assigned_bay = excluded.assigned_bay,
        source = excluded.source,
        created_ts = excluded.created_ts
    `);

    stmt.run(
      item.id,
      item.caseId,
      item.patientId,
      item.patientName,
      item.bloodGroup,
      item.esiLevel,
      item.esiTitle,
      item.news2Score,
      item.riskIndex,
      item.dispatchType,
      item.symptomsSummary,
      item.vitalsMode,
      item.vitalsSummary,
      JSON.stringify(item.sbar),
      item.dispatchedAt,
      item.status,
      item.assignedBay || null,
      item.source,
      createdTs
    );
    return item;
  }

  getHandoverByCaseId(caseId: string): PersistedErCase | null {
    const r = this.db
      .prepare("SELECT * FROM er_handovers WHERE case_id = ? LIMIT 1")
      .get(caseId) as
      | {
          id: string;
          case_id: string;
          patient_id: string;
          patient_name: string;
          blood_group: string;
          esi_level: number;
          esi_title: string;
          news2_score: number;
          risk_index: number;
          dispatch_type: string;
          symptoms_summary: string;
          vitals_mode: string;
          vitals_summary: string;
          sbar_json: string;
          dispatched_at: string;
          status: string;
          assigned_bay: string | null;
          accepted_at: string | null;
          declined_at: string | null;
          arrival_at: string | null;
          source: string;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      caseId: r.case_id,
      patientId: r.patient_id,
      patientName: r.patient_name,
      bloodGroup: r.blood_group,
      esiLevel: ([1, 2, 3, 4, 5].includes(r.esi_level) ? r.esi_level : 3) as 1 | 2 | 3 | 4 | 5,
      esiTitle: r.esi_title,
      news2Score: r.news2_score,
      riskIndex: r.risk_index,
      dispatchType: (r.dispatch_type === "AUTO-DISPATCHED (UNRESPONSIVE)" ||
      r.dispatch_type === "OFFLINE-QR-INTAKE"
        ? r.dispatch_type
        : "MANUAL") as PersistedErCase["dispatchType"],
      symptomsSummary: r.symptoms_summary,
      vitalsMode: r.vitals_mode as PersistedErCase["vitalsMode"],
      vitalsSummary: r.vitals_summary,
      sbar: JSON.parse(r.sbar_json),
      dispatchedAt: r.dispatched_at,
      status: r.status as PersistedErCase["status"],
      assignedBay: r.assigned_bay || undefined,
      acceptedAt: r.accepted_at || undefined,
      declinedAt: r.declined_at || undefined,
      arrivalAt: r.arrival_at || undefined,
      source: r.source as PersistedErCase["source"],
    };
  }

  listHandovers(limit = 40): PersistedErCase[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM er_handovers
         ORDER BY
           CASE WHEN status = 'admitted' THEN 1 ELSE 0 END ASC,
           CASE WHEN dispatch_type = 'AUTO-DISPATCHED (UNRESPONSIVE)' THEN 0 ELSE 1 END ASC,
           esi_level ASC,
           created_ts DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      case_id: string;
      patient_id: string;
      patient_name: string;
      blood_group: string;
      esi_level: number;
      esi_title: string;
      news2_score: number;
      risk_index: number;
      dispatch_type: string;
      symptoms_summary: string;
      vitals_mode: string;
      vitals_summary: string;
      sbar_json: string;
      dispatched_at: string;
      status: string;
      assigned_bay: string | null;
      accepted_at: string | null;
      declined_at: string | null;
      arrival_at: string | null;
      source: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      caseId: r.case_id,
      patientId: r.patient_id,
      patientName: r.patient_name,
      bloodGroup: r.blood_group,
      esiLevel: ([1, 2, 3, 4, 5].includes(r.esi_level) ? r.esi_level : 3) as 1 | 2 | 3 | 4 | 5,
      esiTitle: r.esi_title,
      news2Score: r.news2_score,
      riskIndex: r.risk_index,
      dispatchType: (r.dispatch_type === "AUTO-DISPATCHED (UNRESPONSIVE)" ||
      r.dispatch_type === "OFFLINE-QR-INTAKE"
        ? r.dispatch_type
        : "MANUAL") as PersistedErCase["dispatchType"],
      symptomsSummary: r.symptoms_summary,
      vitalsMode: r.vitals_mode as PersistedErCase["vitalsMode"],
      vitalsSummary: r.vitals_summary,
      sbar: JSON.parse(r.sbar_json),
      dispatchedAt: r.dispatched_at,
      status: r.status as PersistedErCase["status"],
      assignedBay: r.assigned_bay || undefined,
      acceptedAt: r.accepted_at || undefined,
      declinedAt: r.declined_at || undefined,
      arrivalAt: r.arrival_at || undefined,
      source: r.source as PersistedErCase["source"],
    }));
  }

  updateHandoverStatus(
    caseId: string,
    status: "incoming" | "bed_ready" | "admitted" | "declined",
    assignedBay?: string
  ): boolean {
    const now = new Date().toISOString();
    if (status === "bed_ready") {
      this.db.prepare("UPDATE er_handovers SET accepted_at = COALESCE(accepted_at, ?) WHERE case_id = ?")
        .run(now, caseId);
    } else if (status === "declined") {
      this.db.prepare("UPDATE er_handovers SET declined_at = COALESCE(declined_at, ?) WHERE case_id = ?")
        .run(now, caseId);
    } else if (status === "admitted") {
      this.db.prepare("UPDATE er_handovers SET arrival_at = COALESCE(arrival_at, ?) WHERE case_id = ?")
        .run(now, caseId);
    }
    const stmt =
      assignedBay !== undefined
        ? this.db.prepare(
            "UPDATE er_handovers SET status = ?, assigned_bay = ? WHERE case_id = ?"
          )
        : this.db.prepare("UPDATE er_handovers SET status = ? WHERE case_id = ?");
    const res =
      assignedBay !== undefined
        ? stmt.run(status, assignedBay, caseId)
        : stmt.run(status, caseId);
    return Number(res.changes) > 0;
  }

  insertAlertEvent(evt: PersistedAlertEvent): PersistedAlertEvent {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO alert_events (id, patient_id, event_type, headline, detail, created_at, created_ts)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        evt.id,
        evt.patientId,
        evt.eventType,
        evt.headline,
        evt.detail,
        evt.createdAt,
        Date.now()
      );
    return evt;
  }

  listAlertEvents(patientId?: string, limit = 25): PersistedAlertEvent[] {
    const rows = (
      patientId
        ? this.db
            .prepare(
              `SELECT id, patient_id, event_type, headline, detail, created_at
               FROM alert_events WHERE patient_id = ? ORDER BY created_ts DESC LIMIT ?`
            )
            .all(patientId, limit)
        : this.db
            .prepare(
              `SELECT id, patient_id, event_type, headline, detail, created_at
               FROM alert_events ORDER BY created_ts DESC LIMIT ?`
            )
            .all(limit)
    ) as Array<{
      id: string;
      patient_id: string;
      event_type: string;
      headline: string;
      detail: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      patientId: r.patient_id,
      eventType: r.event_type as PersistedAlertEvent["eventType"],
      headline: r.headline,
      detail: r.detail,
      createdAt: r.created_at,
    }));
  }

  insertOrganPledge(pledge: PersistedOrganPledge): PersistedOrganPledge {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO organ_pledges (id, pledge_code, donor_label, city, organs_json, sha256_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        pledge.id,
        pledge.pledgeCode,
        pledge.donorLabel,
        pledge.city,
        JSON.stringify(pledge.organs),
        pledge.sha256Hash,
        pledge.createdAt
      );
    return pledge;
  }

  listOrganPledges(limit = 20): PersistedOrganPledge[] {
    const rows = this.db
      .prepare("SELECT * FROM organ_pledges ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Array<{
      id: string;
      pledge_code: string;
      donor_label: string;
      city: string;
      organs_json: string;
      sha256_hash: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      pledgeCode: r.pledge_code,
      donorLabel: r.donor_label,
      city: r.city,
      organs: JSON.parse(r.organs_json),
      sha256Hash: r.sha256_hash,
      createdAt: r.created_at,
    }));
  }

  insertPartnerHospital(h: PersistedPartnerHospital): PersistedPartnerHospital {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO partner_hospitals (
          id, hospital_code, name, city, er_bays_open, er_bays_total, icu_beds_open, icu_beds_total,
          status, has_cath_lab, has_trauma_icu, has_blood_bank, has_pediatric, lat, lng, address, phone, onboarded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        h.id,
        h.hospitalCode,
        h.name,
        h.city,
        h.erBaysOpen,
        h.erBaysTotal,
        h.icuBedsOpen,
        h.icuBedsTotal,
        h.status,
        h.hasCathLab ? 1 : 0,
        h.hasTraumaIcu ? 1 : 0,
        h.hasBloodBank ? 1 : 0,
        h.hasPediatric ? 1 : 0,
        h.lat,
        h.lng,
        h.address,
        h.phone,
        h.onboardedAt
      );
    return h;
  }

  listPartnerHospitals(): PersistedPartnerHospital[] {
    const rows = this.db
      .prepare("SELECT * FROM partner_hospitals ORDER BY onboarded_at DESC, id ASC")
      .all() as Array<{
      id: string;
      hospital_code: string;
      name: string;
      city: string;
      er_bays_open: number;
      er_bays_total: number;
      icu_beds_open: number;
      icu_beds_total: number;
      status: string;
      has_cath_lab?: number;
      has_trauma_icu?: number;
      has_blood_bank?: number;
      has_pediatric?: number;
      lat?: number;
      lng?: number;
      address?: string;
      phone?: string;
      onboarded_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      hospitalCode: r.hospital_code,
      name: r.name,
      city: r.city,
      erBaysOpen: r.er_bays_open,
      erBaysTotal: r.er_bays_total,
      icuBedsOpen: r.icu_beds_open,
      icuBedsTotal: r.icu_beds_total,
      status: r.status === "diversion" ? "diversion" : "accepting",
      hasCathLab: Boolean(r.has_cath_lab),
      hasTraumaIcu: Boolean(r.has_trauma_icu),
      hasBloodBank: Boolean(r.has_blood_bank),
      hasPediatric: Boolean(r.has_pediatric),
      lat: Number.isFinite(Number(r.lat)) ? Number(r.lat) : 17.0932,
      lng: Number.isFinite(Number(r.lng)) ? Number(r.lng) : 82.0715,
      address: r.address || r.city || "Sector Medical Zone",
      phone: r.phone || "108",
      onboardedAt: r.onboarded_at,
    }));
  }

  updatePartnerHospitalStatus(id: string, status: "accepting" | "diversion"): boolean {
    const res = this.db
      .prepare("UPDATE partner_hospitals SET status = ? WHERE id = ?")
      .run(status, id);
    return Number(res.changes) > 0;
  }

  updatePartnerHospitalDetails(
    id: string,
    patch: Partial<{
      erBaysOpen: number;
      icuBedsOpen: number;
      status: "accepting" | "diversion";
      hasCathLab: boolean;
      hasTraumaIcu: boolean;
      hasBloodBank: boolean;
      hasPediatric: boolean;
    }>
  ): boolean {
    const current = this.listPartnerHospitals().find((h) => h.id === id);
    if (!current) return false;
    const nextErOpen =
      typeof patch.erBaysOpen === "number" && Number.isFinite(patch.erBaysOpen)
        ? Math.max(0, Math.min(current.erBaysTotal, Math.round(patch.erBaysOpen)))
        : current.erBaysOpen;
    const nextIcuOpen =
      typeof patch.icuBedsOpen === "number" && Number.isFinite(patch.icuBedsOpen)
        ? Math.max(0, Math.min(current.icuBedsTotal, Math.round(patch.icuBedsOpen)))
        : current.icuBedsOpen;
    const nextStatus =
      patch.status === "accepting" || patch.status === "diversion" ? patch.status : current.status;
    const nextCath = typeof patch.hasCathLab === "boolean" ? patch.hasCathLab : current.hasCathLab;
    const nextTrauma =
      typeof patch.hasTraumaIcu === "boolean" ? patch.hasTraumaIcu : current.hasTraumaIcu;
    const nextBlood =
      typeof patch.hasBloodBank === "boolean" ? patch.hasBloodBank : current.hasBloodBank;
    const nextPed =
      typeof patch.hasPediatric === "boolean" ? patch.hasPediatric : current.hasPediatric;

    const res = this.db
      .prepare(
        `UPDATE partner_hospitals SET
          er_bays_open = ?, icu_beds_open = ?, status = ?,
          has_cath_lab = ?, has_trauma_icu = ?, has_blood_bank = ?, has_pediatric = ?
         WHERE id = ?`
      )
      .run(
        nextErOpen,
        nextIcuOpen,
        nextStatus,
        nextCath ? 1 : 0,
        nextTrauma ? 1 : 0,
        nextBlood ? 1 : 0,
        nextPed ? 1 : 0,
        id
      );
    return Number(res.changes) > 0;
  }

  decrementPrimaryHospitalErBay(): PersistedPartnerHospital | null {
    const candidates = this.listPartnerHospitals().filter(
      (h) => h.status === "accepting" && h.erBaysOpen > 0
    );
    const target = candidates.find((h) => h.hospitalCode === "HOSP-ER-108") || candidates[0];
    if (!target) return null;
    this.updatePartnerHospitalDetails(target.id, { erBaysOpen: Math.max(0, target.erBaysOpen - 1) });
    return this.listPartnerHospitals().find((h) => h.id === target.id) || null;
  }

  insertAuditLog(entry: PersistedAuditLog): PersistedAuditLog {
    const createdAt = entry.createdAt || new Date().toISOString();
    const info = this.db
      .prepare(
        `INSERT INTO audit_logs (action, actor_role, actor_id, target_id, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.action,
        entry.actorRole,
        entry.actorId,
        entry.targetId || null,
        entry.detail,
        createdAt
      );
    return { ...entry, id: Number(info.lastInsertRowid), createdAt };
  }

  listAuditLogs(limit = 40): PersistedAuditLog[] {
    const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
    const rows = this.db
      .prepare("SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?")
      .all(safeLimit) as Array<{
      id: number;
      action: string;
      actor_role: string;
      actor_id: string;
      target_id: string | null;
      detail: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      action: r.action,
      actorRole: r.actor_role,
      actorId: r.actor_id,
      targetId: r.target_id || undefined,
      detail: r.detail,
      createdAt: r.created_at,
    }));
  }

  getReadOnlyTableSnapshot(limit = 15): ReadOnlyDbTableSnapshot[] {
    const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
    const specs: Array<{
      table: ReadOnlyDbTableSnapshot["table"];
      countSql: string;
      rowsSql: string;
    }> = [
      {
        table: "patients",
        countSql: "SELECT COUNT(*) as cnt FROM patients",
        rowsSql: `SELECT patient_id, age, blood_group, allergies, medications, baseline_hr, baseline_spo2 FROM patients ORDER BY patient_id ASC LIMIT ${safeLimit}`,
      },
      {
        table: "daily_checkins",
        countSql: "SELECT COUNT(*) as cnt FROM daily_checkins",
        rowsSql: `SELECT id, patient_id, checkin_type, item_key, item_label, time_slot, status, checkin_date, recorded_at FROM daily_checkins ORDER BY id DESC LIMIT ${safeLimit}`,
      },
      {
        table: "er_handovers",
        countSql: "SELECT COUNT(*) as cnt FROM er_handovers",
        rowsSql: `SELECT case_id, patient_id, esi_level, news2_score, dispatch_type, status, assigned_bay, dispatched_at FROM er_handovers ORDER BY created_ts DESC LIMIT ${safeLimit}`,
      },
      {
        table: "vitals_readings",
        countSql: "SELECT COUNT(*) as cnt FROM vitals_readings",
        rowsSql: `SELECT id, patient_id, heart_rate, spo2, temp_f, resp_rate, source, recorded_at FROM vitals_readings ORDER BY id DESC LIMIT ${safeLimit}`,
      },
      {
        table: "heartpulse_measurements",
        countSql: "SELECT COUNT(*) as cnt FROM heartpulse_measurements",
        rowsSql: `SELECT id, patient_id, bpm, spo2, duration_sec, signal_quality, signal_score, ibis_count, source, recorded_at FROM heartpulse_measurements ORDER BY created_ts DESC LIMIT ${safeLimit}`,
      },
      {
        table: "alert_events",
        countSql: "SELECT COUNT(*) as cnt FROM alert_events",
        rowsSql: `SELECT id, patient_id, event_type, headline, created_at FROM alert_events ORDER BY created_ts DESC LIMIT ${safeLimit}`,
      },
      {
        table: "partner_hospitals",
        countSql: "SELECT COUNT(*) as cnt FROM partner_hospitals",
        rowsSql: `SELECT hospital_code, name, city, er_bays_open, er_bays_total, icu_beds_open, has_cath_lab, has_trauma_icu, status FROM partner_hospitals ORDER BY onboarded_at DESC LIMIT ${safeLimit}`,
      },
      {
        table: "audit_logs",
        countSql: "SELECT COUNT(*) as cnt FROM audit_logs",
        rowsSql: `SELECT id, action, actor_role, actor_id, target_id, detail, created_at FROM audit_logs ORDER BY id DESC LIMIT ${safeLimit}`,
      },
    ];

    return specs.map((spec) => {
      const cntRow = this.db.prepare(spec.countSql).get() as { cnt: number } | undefined;
      const rows = this.db.prepare(spec.rowsSql).all() as Array<Record<string, unknown>>;
      return {
        table: spec.table,
        rowCount: Number(cntRow?.cnt ?? rows.length),
        rows,
      };
    });
  }

  upsertDailyCheckin(entry: PersistedDailyCheckinRow): PersistedDailyCheckinRow {
    const existing = this.db
      .prepare(
        `SELECT id FROM daily_checkins
         WHERE patient_id = ? AND checkin_type = ? AND item_key = ? AND checkin_date = ?
         LIMIT 1`
      )
      .get(entry.patientId, entry.checkinType, entry.itemKey, entry.checkinDate) as
      | { id: number }
      | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE daily_checkins
           SET item_label = ?, time_slot = ?, status = ?, recorded_at = ?
           WHERE id = ?`
        )
        .run(entry.itemLabel, entry.timeSlot, entry.status, entry.recordedAt, existing.id);
      return { ...entry, id: existing.id };
    }

    const info = this.db
      .prepare(
        `INSERT INTO daily_checkins (
           patient_id, checkin_type, item_key, item_label, time_slot, status, checkin_date, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.patientId,
        entry.checkinType,
        entry.itemKey,
        entry.itemLabel,
        entry.timeSlot,
        entry.status,
        entry.checkinDate,
        entry.recordedAt
      );
    return { ...entry, id: Number(info.lastInsertRowid) };
  }

  listDailyCheckinsForDate(patientId: string, checkinDate: string): PersistedDailyCheckinRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, patient_id, checkin_type, item_key, item_label, time_slot, status, checkin_date, recorded_at
         FROM daily_checkins
         WHERE patient_id = ? AND checkin_date = ?
         ORDER BY id DESC`
      )
      .all(patientId, checkinDate) as Array<{
      id: number;
      patient_id: string;
      checkin_type: string;
      item_key: string;
      item_label: string;
      time_slot: string;
      status: string;
      checkin_date: string;
      recorded_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      patientId: r.patient_id,
      checkinType: r.checkin_type === "medication" ? "medication" : "wellness",
      itemKey: r.item_key,
      itemLabel: r.item_label,
      timeSlot: r.time_slot,
      status: r.status,
      checkinDate: r.checkin_date,
      recordedAt: r.recorded_at,
    }));
  }

  patientExists(patientId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 as ok FROM patients WHERE patient_id = ? LIMIT 1")
      .get(patientId) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  }

  insertHeartPulseMeasurement(
    entry: PersistedHeartPulseMeasurement
  ): PersistedHeartPulseMeasurement {
    const createdTs = entry.createdTs ?? Date.now();
    this.db
      .prepare(
        `INSERT INTO heartpulse_measurements (
          id, patient_id, bpm, spo2, duration_sec, signal_quality,
          signal_score, ibis_count, sample_rate_hz, source, recorded_at, created_ts
        ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'camera_ppg', ?, ?)`
      )
      .run(
        entry.id,
        entry.patientId,
        Math.round(entry.bpm),
        entry.durationSec,
        entry.signalQuality,
        entry.signalScore,
        entry.ibisCount,
        entry.sampleRateHz,
        entry.recordedAt,
        createdTs
      );
    return {
      ...entry,
      bpm: Math.round(entry.bpm),
      spo2: null,
      source: "camera_ppg",
      createdTs,
    };
  }

  listHeartPulseMeasurements(
    patientId: string,
    limit = 30
  ): PersistedHeartPulseMeasurement[] {
    const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, patient_id, bpm, spo2, duration_sec, signal_quality,
                signal_score, ibis_count, sample_rate_hz, source, recorded_at, created_ts
         FROM heartpulse_measurements
         WHERE patient_id = ?
         ORDER BY created_ts DESC
         LIMIT ?`
      )
      .all(patientId, safeLimit) as Array<{
      id: string;
      patient_id: string;
      bpm: number;
      spo2: number | null;
      duration_sec: number;
      signal_quality: string;
      signal_score: number;
      ibis_count: number;
      sample_rate_hz: number;
      source: string;
      recorded_at: string;
      created_ts: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      patientId: r.patient_id,
      bpm: r.bpm,
      spo2: null,
      durationSec: r.duration_sec,
      signalQuality:
        r.signal_quality === "good" || r.signal_quality === "moderate"
          ? r.signal_quality
          : "poor",
      signalScore: r.signal_score,
      ibisCount: r.ibis_count,
      sampleRateHz: r.sample_rate_hz,
      source: "camera_ppg",
      recordedAt: r.recorded_at,
      createdTs: r.created_ts,
    }));
  }

  getLatestValidHeartPulseMeasurement(
    patientId: string
  ): PersistedHeartPulseMeasurement | null {
    const r = this.db
      .prepare(
        `SELECT id, patient_id, bpm, spo2, duration_sec, signal_quality,
                signal_score, ibis_count, sample_rate_hz, source, recorded_at, created_ts
         FROM heartpulse_measurements
         WHERE patient_id = ? AND signal_quality IN ('good', 'moderate')
         ORDER BY created_ts DESC
         LIMIT 1`
      )
      .get(patientId) as
      | {
          id: string;
          patient_id: string;
          bpm: number;
          spo2: number | null;
          duration_sec: number;
          signal_quality: string;
          signal_score: number;
          ibis_count: number;
          sample_rate_hz: number;
          source: string;
          recorded_at: string;
          created_ts: number;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      patientId: r.patient_id,
      bpm: r.bpm,
      spo2: null,
      durationSec: r.duration_sec,
      signalQuality: r.signal_quality === "good" ? "good" : "moderate",
      signalScore: r.signal_score,
      ibisCount: r.ibis_count,
      sampleRateHz: r.sample_rate_hz,
      source: "camera_ppg",
      recordedAt: r.recorded_at,
      createdTs: r.created_ts,
    };
  }

  getHeartPulseMeasurementById(id: string): PersistedHeartPulseMeasurement | null {
    const r = this.db
      .prepare(
        `SELECT id, patient_id, bpm, spo2, duration_sec, signal_quality,
                signal_score, ibis_count, sample_rate_hz, source, recorded_at, created_ts
         FROM heartpulse_measurements
         WHERE id = ?
         LIMIT 1`
      )
      .get(id) as
      | {
          id: string;
          patient_id: string;
          bpm: number;
          spo2: number | null;
          duration_sec: number;
          signal_quality: string;
          signal_score: number;
          ibis_count: number;
          sample_rate_hz: number;
          source: string;
          recorded_at: string;
          created_ts: number;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      patientId: r.patient_id,
      bpm: r.bpm,
      spo2: null,
      durationSec: r.duration_sec,
      signalQuality:
        r.signal_quality === "good" || r.signal_quality === "moderate"
          ? r.signal_quality
          : "poor",
      signalScore: r.signal_score,
      ibisCount: r.ibis_count,
      sampleRateHz: r.sample_rate_hz,
      source: "camera_ppg",
      recordedAt: r.recorded_at,
      createdTs: r.created_ts,
    };
  }

  deleteHeartPulseMeasurement(id: string): boolean {
    const res = this.db
      .prepare("DELETE FROM heartpulse_measurements WHERE id = ?")
      .run(id);
    return Number(res.changes) > 0;
  }
}
