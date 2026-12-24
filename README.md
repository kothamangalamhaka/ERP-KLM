<div align="center">

# fefei V 1.67 — Enterprise Resource Planning (ERP) System

**Haka Rentals (P) Ltd · Hybrid Full-Stack Enterprise Operations Platform**

[![Version](https://img.shields.io/badge/version-fefei%20V%201.67-d4af37?style=flat-square)](./README.md)
[![Runtime](https://img.shields.io/badge/Node.js-Express%205.2-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Data Engine](https://img.shields.io/badge/Python-FastAPI%20%2B%20Pandas-009688?style=flat-square&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![Database](https://img.shields.io/badge/Database-PostgreSQL%20%2B%20Mock%20Fallback-336791?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Architecture](https://img.shields.io/badge/Architecture-Hybrid%20Gateway%20%2B%20SSE%20%2B%20PWA-1f2937?style=flat-square)](./README.md)

**Developed and designed by LMBpultd — the founder of fefei and father of fefei.**

</div>

---

## 1. Executive Summary

**fefei V 1.67** is a production-grade, multi-module Enterprise Resource Planning (ERP) platform engineered for **Haka Rentals (P) Ltd**. It unifies fleet and equipment operations, site timesheets, double-entry accounting, VAT/non-VAT billing and reconciliation, procurement, HR/payroll, spare parts inventory, and document workflows inside a single cohesive web application.

Designed for speed, operational resilience, and low-latency data processing, the platform runs on a **hybrid dual-backend architecture**:

- **Primary Gateway & Business Layer (`server.js` — Node.js + Express 5):** Serves the static PWA frontend (`150` HTML application views), enforces JWT/RBAC and passcode-gated authorization, exposes `53` modular REST route controllers, manages real-time Server-Sent Events (SSE) and WebSocket upgrades, schedules automated cron jobs, and proxies compute-heavy traffic to the Python service.
- **Compute & Data Engine (`main.py` — Python 3 + FastAPI):** Handles high-throughput Excel generation/merging, bulk database imports, PDF manipulation, biometric face recognition (`dlib` / `face_recognition`), real-time chat/audio sockets, and analytics across `41` modular routers without blocking the Node.js event loop.

### Project Scale at a Glance

| Metric                        |          Count | Details                                                 |
| :---------------------------- | -------------: | :------------------------------------------------------ |
| **Release Version**           | `fefei V 1.67` | Active hybrid-architecture ERP build                    |
| **Express Route Controllers** |           `53` | Modular `.js` routers under `routes/`                   |
| **FastAPI Router Modules**    |           `41` | Specialized `.py` routers under `routers/`              |
| **Frontend Views**            |          `150` | Lightweight HTML5/CSS3/Vanilla JS pages under `public/` |
| **Background Services**       |            `3` | `liveHub.js`, `autoEmailer.js`, `ownEqExpiryAlert.js`   |

---

## 2. System Architecture

```text
                        ┌───────────────────────────────────────┐
                        │     Client Browser / PWA Frontend     │
                        │  150 Vanilla JS/HTML5 Views + SW      │
                        └───────────────────┬───────────────────┘
                                            │ HTTP / SSE / WS (Port 3000)
                        ┌───────────────────▼───────────────────┐
                        │    Node.js + Express 5 Core Server    │
                        │              (server.js)              │
                        │  • JWT / RBAC / Passcode Guards       │
                        │  • Compression & CORS Middleware      │
                        │  • 53 REST Route Controllers          │
                        │  • SSE Stream (/api/live/stream)      │
                        │  • Cron Scheduler (IST Timezone)      │
                        └───────┬───────────────────────┬───────┘
                                │                       │
           SQL (pg Pool /       │                       │ /py & WS Proxy
           Offline Mock Store)  │                       │ (127.0.0.1:8001)
                                │                       │
              ┌─────────────────▼─────────┐   ┌─────────▼───────────────────┐
              │       PostgreSQL DB       │   │   Python FastAPI Engine     │
              │  • Relational Ledgers     │   │         (main.py)           │
              │  • JSONB Master Data      │   │  • 41 Modular Routers       │
              │  • Automated pg_dump      │   │  • Pandas / OpenPyXL        │
              │  • Mock Mode Fallback     │   │  • Biometric Face Unlock    │
              └───────────────────────────┘   │  • PDF & Excel Pipelines    │
                                              └─────────────────────────────┘
                                │
              ┌─────────────────▼─────────────────────────────┐
              │          External Integrations & Alerts       │
              │  • Nodemailer (SMTP) & IMAP Mail Parsing      │
              │  • Telegram Bot API (Expiry, Backup & Logs)   │
              │  • WebAuthn (@simplewebauthn/server)          │
              └───────────────────────────────────────────────┘
```

### Key Architectural Highlights

- **Single-Port Unified Entry (`PORT=3000`):** All frontend pages, REST APIs, SSE streams, and proxied Python endpoints flow through Express so deployments stay simple and iframe/reverse-proxy friendly.
- **Resilient Proxy Layer:** `server.js` forwards `/py/*` requests (with differentiated timeouts: streaming `0ms`, heavy export/import `180s`, standard `45s`) and WebSocket audio upgrades (`wsAudioProxy`) to the FastAPI sidecar at `http://127.0.0.1:8001`.
- **Automatic Offline/Mock Database Mode (`config/db.js`):** If `DATABASE_URL` or `DB_HOST` credentials are not configured, the server seamlessly initializes an in-memory mock pool (`isMock: true`) for safe local startup and testing, while guarding cron tasks and backup jobs from firing against an unconfigured database.

---

## 3. Technology Stack

| Layer                         | Technologies                                                                                                                           |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| **Core Backend**              | Node.js (CommonJS), Express `^5.2.1`, `http-proxy-middleware`, `compression`, `cors`, `dotenv`                                         |
| **Data & Compute Engine**     | Python 3, FastAPI, Uvicorn, `pandas`, `openpyxl`, `numpy`, `pydantic`, `pypdf`, `SQLAlchemy`, `psycopg2-binary`                        |
| **Database**                  | PostgreSQL (`pg ^8.20.0`) with JSONB-backed dynamic schemas + built-in mock pool fallback                                              |
| **Authentication & Security** | `jsonwebtoken`, `bcryptjs`, `@simplewebauthn/server` (Passkeys/WebAuthn), `dlib` + `face_recognition` (biometric unlock)               |
| **Documents & Media**         | `exceljs`, `csv-parser`, `pdf-lib`, `pdf-parse`, `pdfjs-dist`, `sharp`, `archiver`, `multer`                                           |
| **Automation & Comms**        | `node-cron`, `nodemailer`, `imap`, `mailparser`, Telegram Bot API, Server-Sent Events (`liveHub`)                                      |
| **Frontend**                  | HTML5, CSS3, Vanilla JavaScript, Service Worker / PWA manifest, Inter font (`@fontsource/inter`), custom luxury obsidian & gold themes |

---

## 4. Repository Structure

```text
📦 fefei-erp (fefei V 1.67)
 ┣ 📜 server.js                      # Primary Express 5 server, proxies, SSE & cron entry point
 ┣ 📜 main.py                        # FastAPI data/biometrics/export engine (port 8001)
 ┣ 📜 package.json                   # Node.js dependencies and check/start scripts
 ┣ 📜 requirements.txt               # Python FastAPI & data-processing dependencies
 ┣ 📜 .env.example                   # Full environment variable template (no secrets)
 ┣ 📜 fefei.sh / gitpush.sh          # Operational & Git deployment helper scripts
 ┣ 📂 config/
 ┃ ┗ 📜 db.js                        # PostgreSQL connection pool + offline mock pool fallback
 ┣ 📂 middlewares/
 ┃ ┗ 📜 auth.js                      # JWT verification & Role-Based Access Control (RBAC)
 ┣ 📂 services/
 ┃ ┣ 📜 liveHub.js                   # Server-Sent Events (SSE) real-time broadcast hub
 ┃ ┣ 📜 autoEmailer.js               # Daily pending report email scheduler (10:00 AM IST)
 ┃ ┗ 📜 ownEqExpiryAlert.js          # Own-equipment document expiry alerting service
 ┣ 📂 utils/
 ┃ ┗ 📜 plateHistory.js              # Vehicle/plate historical assignment helper
 ┣ 📂 routes/                        # 53 Express REST route controllers
 ┃ ┣ 📜 Timesheet.js                 # Timesheet auth, entries, OT rules & admin API
 ┃ ┣ 📜 TSDB_part2.js                # Extended timesheet database operations
 ┃ ┣ 📜 master_database.js           # Dynamic master DB, cell-locking & exports
 ┃ ┣ 📜 oeledger.js                  # Double-entry accounting ledger & reports
 ┃ ┣ 📜 billing.js / driver_billing.js / view_bill.js / vendorBill.js
 ┃ ┣ 📜 vatbill.js / non_vat_bill_tracker.js / non_vat_pending_diff.js
 ┃ ┣ 📜 eInvoice.js / invoiceAuth.js / zoho_download_inv.js
 ┃ ┣ 📜 employee.js / StaffSalary.js / klm_emp_payroll.js / klm_login.js
 ┃ ┣ 📜 employeeTracker*.js          # Staff tracker auth, CRUD & admin endpoints
 ┃ ┣ 📜 ownEquipment*.js / We1OwnEq.js / We1_EQ_Driver_Payroll.js
 ┃ ┣ 📜 backup.js                    # Automated & manual pg_dump backup dispatcher
 ┃ ┣ 📜 break_rules.js / Lock-entry.js / entrylog.js / logsheet_*.js
 ┃ ┣ 📜 paymentstatus.js / monthly_list_summary.js / expense.js
 ┃ ┣ 📂 debit_note/                  # Debit note workflow & JWT auth
 ┃ ┣ 📂 KSAOffice/                   # Purchase orders, RFQ, quotations & payment clearance
 ┃ ┣ 📂 Material_Shifting/           # Material shifting file attachments
 ┃ ┣ 📂 site_coordinator_app/        # Mobile-friendly coordinator app & admin APIs
 ┃ ┗ 📂 Spareparts_business/         # Spare parts stock, dashboard, JV list & auth
 ┣ 📂 routers/                       # 41 FastAPI Python routers
 ┃ ┣ 📂 AKS/                         # AKS summaries & combined Excel exports
 ┃ ┣ 📂 biometric_unlocking/         # Face-recognition unlock engine
 ┃ ┣ 📂 clock_chat/                  # Real-time chat & audio router
 ┃ ┣ 📂 KLM/                         # KLM assets & staff payroll exports
 ┃ ┣ 📂 KSA_Office/                  # VAT clearance & customer document directories
 ┃ ┣ 📂 manpower_db/                 # Manpower database Python handlers
 ┃ ┣ 📂 Material_Shifting/           # Material shifting & expense processing
 ┃ ┣ 📂 own_staff_directory/         # Staff equipment odometer tracking
 ┃ ┣ 📂 Site_Coordinators/           # Coordinator analytics, freelancer & vendor trackers
 ┃ ┣ 📂 Spareparts_business/         # High-speed Excel export helpers
 ┃ ┣ 📂 tools/                       # Excel single/multi-tab merge utilities
 ┃ ┗ 📜 *.py                         # E-invoice, PDF tools, payments, expiry & notifications
 ┗ 📂 public/                        # 150 modular static HTML5/CSS3/JS views & PWA assets
   ┣ 📂 accounting/                  # Daybook, voucher entry & admin views
   ┣ 📂 Billing/                     # Vendor, combined, driver OT & site-co billing
   ┣ 📂 Debit_Notes/                 # Approval workflows, dashboard & login
   ┣ 📂 KLM/                         # Assets, employee timesheet cards, salary & expenses
   ┣ 📂 Master_Data_Base/            # Dynamic DB grid, issues, recycle bin & manpower DB
   ┣ 📂 Office/                      # E-invoice, PO, RFQ, quotation, spare parts & tools
   ┣ 📂 Office_staff_directory/      # Employee tracker, salary & odometer/fuel views
   ┣ 📂 Own_Equipment_Tracker/       # AKS, assets, dashboards & monthly summaries
   ┣ 📂 Timesheet/                   # Entry, dashboard, logsheets, DB & admin console
   ┣ 📂 vat_tracking/                # VAT Billing & Tracking (luxury auth & responsive nav)
   ┣ 📂 We1-own-EQ/                  # Owned equipment expenses & driver payroll
   ┗ 📂 We1-Site-Coordinators/       # Individual coordinator PWA apps & statements
```

---

## 5. Core Modules & API Overview

### 5.1 Primary Node.js Express Route Mounts

| Namespace                                         | Module / Purpose                                                                                 |
| :------------------------------------------------ | :----------------------------------------------------------------------------------------------- |
| `/timesheet`                                      | Timesheet auth, entries, admin users, break rules (`break_rules.js`), `TSDB_part2.js`, logsheets |
| `/timesheet/api/vat-tracking`                     | VAT invoice tracking, reconciliation & bulk editing                                              |
| `/timesheet/api/non-vat-tracking`                 | Non-VAT bill tracking and pending discrepancy checks                                             |
| `/api/oeledger`                                   | Double-entry accounting vouchers, Trial Balance, P&L & Balance Sheet                             |
| `/billing`, `/driver-billing`, `/api/view-bill`   | Client/vendor invoicing, combined bills & driver OT billing                                      |
| `/e-invoice`, `/vendor-bill`, `/api/invoice-auth` | E-invoice management, vendor bills & Zoho invoice download helpers                               |
| `/purchase-order`, `/rfq`, `/quotation`           | Token-protected procurement suite (`verifyToken`)                                                |
| `/debit-notes`                                    | Dedicated JWT-protected debit note creation, approval & admin                                    |
| `/office/nonvat-clearance`                        | Non-VAT payment clearance notes                                                                  |
| `/api/own-equipment/*`, `/api/we1-own-eq`         | Own equipment tracking, driver payroll & company identifier                                      |
| `/api/employee-tracker/*`, `/api/employees`       | Staff onboarding, attendance, tracking & expenses                                                |
| `/api/staff-salary`, `/api/payroll`               | Staff salary and KLM payroll processing                                                          |
| `/api/spare-parts/*`                              | Spare parts stock, dashboard, JV list, auth & admin                                              |
| `/api/site-coordinator/*`                         | Site coordinator PWA app, expenses, attachments & admin panel                                    |
| `/api/material-shifting/files`                    | Material shifting document uploads & retrieval                                                   |
| `/api/backup`, `/api/lock`, `/api/entrylog`       | Backup trigger, concurrency cell locking & entry audit logs                                      |
| `/api/live/stream`                                | Server-Sent Events (SSE) stream powered by `services/liveHub.js`                                 |
| `/py/*`                                           | Reverse proxy to Python FastAPI engine (`127.0.0.1:8001`)                                        |

### 5.2 Key Feature Highlights

- **Multi-Tier Access Control:** Supports `Super Admin`, `Admin`, `Site Coordinator`, `Editor`, and `Viewer` roles using JWT authentication, `bcryptjs` password hashing, WebAuthn support, and environment-backed security PINs/passcodes for sensitive operations.
- **Dynamic Master Database:** Supports runtime column management, in-memory cell locking to prevent concurrent overwrites, audit logs, and real-time Telegram change notifications.
- **VAT Billing & Tracking:** Progressive overflow navigation bar (dynamically collapses controls into a 3-line menu as viewport shrinks), bulk edit mode, click-to-logout header action, and a classic obsidian-and-gold access modal.
- **Timesheet & Financial Reconciliation:** Automates site-specific OT/break/penalty rules, historical driver-vehicle-site timelines, double-entry voucher balance validation, and supplier-vs-timesheet invoice matching.
- **High-Speed File & Document Pipeline:** Offloads bulk Excel exports, merges, and PDF splitting/extraction to FastAPI (`pandas`, `openpyxl`, `pypdf`) alongside Node-side utilities (`exceljs`, `pdf-lib`, `sharp`).
- **Biometric & Real-Time Features:** Includes FastAPI face-recognition unlocking (`routers/biometric_unlocking/face_unlocking.py`), live SSE notifications (`liveHub.js`), and WebSocket-proxied audio/chat (`clock_chat`).

---

## 6. Automated Background Jobs (IST)

All scheduled tasks run explicitly in the `Asia/Kolkata` timezone via `node-cron` and are automatically guarded when running in offline/mock mode or without required credentials:

| Schedule (IST)                  | Source                              | Action                                                                             |
| :------------------------------ | :---------------------------------- | :--------------------------------------------------------------------------------- |
| `02:00 AM` daily (`0 2 * * *`)  | `routes/backup.js`                  | Executes automated PostgreSQL dump and dispatches backup securely                  |
| `06:00 AM` daily (`0 6 * * *`)  | `server.js` → `ownEqExpiryAlert.js` | Scans own-equipment records and sends daily expiry alerts                          |
| `08:00 AM` daily (`0 8 * * *`)  | `server.js`                         | Sends daily document expiry alerts (Iqama, Insurance, MVPI) via Telegram           |
| `10:00 AM` daily (`0 10 * * *`) | `services/autoEmailer.js`           | Dispatches daily pending report emails via SMTP                                    |
| Every minute (`* * * * *`)      | `server.js`                         | Checks `system_settings.backup_time` for dynamic admin-configured backup execution |

---

## 7. Setup & Local Execution

### 7.1 Prerequisites

- **Node.js** `v18+` (recommended `v20` or `v22`)
- **Python** `3.9+` _(required only for FastAPI `/py/_` data, Excel, PDF & biometric features)\*
- **PostgreSQL** `v13+` _(optional for local preview — automatic in-memory mock mode activates if unset)_

### 7.2 Environment Configuration

Copy the template and populate your own environment-specific values. **Never commit `.env` to version control.**

```bash
cp .env.example .env
```

Core variable groups in `.env.example`:

- **Server & Database:** `PORT` (default `3000`), `DATABASE_URL` (or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASS`)
- **Auth Secrets:** `JWT_SECRET`, `DEBIT_NOTE_JWT_SECRET`, `FEFEI_PASS`
- **Email & Alerts:** `EMAIL_USER`, `EMAIL_PASS`, `ENTRY_LOCK_MAIL`, `OWN_EQ_EXP_ALERT_MAIL`, `PENDING_REPORT_EMAIL_ALL`, `PENDING_REPORT_EMAIL_WE1`
- **Telegram Integration:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_LOG_CHAT_ID`, `TELEGRAM_OWN_EXPIRY_ID`, `TELEGRAM_ERP_log_backup_group_CHAT_ID`
- **Module Security Codes / PINs:** `BACKUP_PASSCODE`, `COMBINED_GENERATOR_CODE`, `DELETE_KEY`, `DELETE_SECRET`, `EDIT_SECURITY_CODE`, `EINV`, `EMP_PIN`, `KLM_ADMIN_PASS`, `KLM_EXPENSE_CODE`, `KLM_SECURITY_CODE`, `MASTER_EDIT_CODE`, `MASTER_UNLOCK_CODE`, `MS_DELETE_CODE`, `SAL_PIN`, `SPECIAL_EDIT_CODE`, `VAT_TRACKER_CODE`, `VBDL`, `VBILL_CODE`, `We1_own_EQ_DB`
- **Optional Integrations:** `LOGSHEET_BASE_PATH`, `KLM_STAFF_PAY_ROLL`, `METERED_DOMAIN`, `METERED_API_KEY`, `ENABLE_PYTHON_PROXY`

### 7.3 Running the Platform

```bash
# 1. Install Node.js dependencies
npm install

# 2. (Optional) Start the Python FastAPI engine on port 8001
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8001

# 3. Verify JavaScript syntax across core files and all route/service modules
npm run build
npm run lint

# 4. Start the primary Express server (port 3000)
npm start
# or for development:
npm run dev
```

> **Note:** For production deployments, terminate TLS/HTTPS at your reverse proxy (e.g., Nginx, Caddy, or cloud load balancer) forwarding traffic to port `3000`, and always configure strong, unique `JWT_SECRET`, `DEBIT_NOTE_JWT_SECRET`, database credentials, and module access codes in `.env`.

---

## 8. Security Practices

- **Password Hashing:** Uses `bcryptjs` for secure credential hashing across authentication modules.
- **Parameterized SQL Queries:** Enforced across both `pg` (Node.js) and `psycopg2` (Python) to mitigate SQL injection.
- **Defense in Depth:** Sensitive routes combine JWT/RBAC checks with dedicated environment-configured PINs/passcodes, plus optional WebAuthn and biometric face verification.
- **Secret Hygiene:** All credentials and passcodes are loaded via `dotenv` from gitignored `.env` files; ephemeral fallback secrets are generated only when JWT env vars are omitted in local environments.
- **Safe Error Handling:** Centralized Express error handler prevents raw stack leaks to clients.

---

## 9. Version & Credits

- **Platform:** `fefei V 1.67` — Haka Rentals (P) Ltd Enterprise Resource Planning System
- **Creator:** **Developed and designed by LMBpultd, the founder of fefei and father of fefei.**
- **License:** Proprietary — All rights reserved © **LMBpultd / Haka Rentals (P) Ltd**.
