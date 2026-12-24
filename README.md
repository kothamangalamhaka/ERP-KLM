<div align="center">

<br />

# `fefei` · V 1.67

### *Enterprise Resource Planning — Haka Rentals (P) Ltd*
#### *Including Branch Operations: We1 Track Company*

*Precision engineering for fleet operations, financial governance, workforce intelligence, and unified enterprise control.*

<br />

[![Release](https://img.shields.io/badge/RELEASE-fefei%20V%201.67-c9a227?style=for-the-badge&labelColor=111318)](./README.md)
[![Architecture](https://img.shields.io/badge/ARCHITECTURE-HYBRID%20CORE-1f2937?style=for-the-badge&labelColor=111318)](./README.md)
[![Classification](https://img.shields.io/badge/CLASSIFICATION-PROPRIETARY-7c6525?style=for-the-badge&labelColor=111318)](./README.md)

<br />

**Developed and designed by LMBpultd**  
Founder of fefei · Father of fefei

<br />

---

</div>

## I. Executive Overview

**`fefei V 1.67`** is a bespoke, full-stack Enterprise Resource Planning (ERP) platform engineered for **Haka Rentals (P) Ltd** and its branch operations under **We1 Track Company**. Designed for operational clarity, accuracy, and long-term reliability, it consolidates fleet administration, site operations, workforce management, procurement, billing, tax reconciliation, and executive accounting within a single, unified digital environment.

Rather than relying on generic, off-the-shelf software, **`fefei`** is built on a disciplined **hybrid architecture** that pairs a responsive, real-time web gateway with a dedicated high-throughput analytical and document-processing engine. The result is an enterprise platform that delivers an intuitive, refined user experience while seamlessly handling demanding operational workloads behind the scenes.

---

## II. Architectural Philosophy

At its foundation, **`fefei`** enforces a clear separation between real-time operational orchestration and compute-intensive processing:

```text
   ┌───────────────────────────────────────────────────────────────────────┐
   │                   Enterprise Web & Mobile Experience                  │
   │          Lightweight, Installable Interface · Role-Aware UX           │
   └───────────────────────────────────┬───────────────────────────────────┘
                                       │
                        Encrypted Edge / Reverse Proxy
                                       │
   ┌───────────────────────────────────▼───────────────────────────────────┐
   │                        Application Core Gateway                       │
   │     Identity & Access Control · Workflow Engine · Real-Time Hub       │
   │          API Orchestration · Concurrency Guard · Automation           │
   └─────────────────┬───────────────────────────────────┬─────────────────┘
                     │                                   │
          Structured Persistence               Internal Compute Mesh
                     │                                   │
   ┌─────────────────▼─────────────────┐   ┌─────────────▼─────────────────┐
   │        Relational Data Store      │   │    Analytical & Media Engine  │
   │  Transactional Ledgers · Audits   │   │  Bulk Data · Spreadsheet I/O  │
   │  Hybrid Structured / JSONB Model  │   │  Document & Biometric Tasks   │
   └───────────────────────────────────┘   └───────────────────────────────┘
```

### Guiding Engineering Principles

- **Separation of Concerns:** User-facing orchestration, authorization, and real-time synchronization remain strictly decoupled from heavy spreadsheet generation, bulk imports, and document pipelines.
- **Sustained Responsiveness:** Intensive batch computations are offloaded from the primary event loop so daily business operations remain fast and predictable under peak demand.
- **Role-Aware Simplicity:** Every module adapts cleanly to operator responsibilities—from executive oversight dashboards to focused field-coordination workspaces.
- **Timeless Usability:** Designed with disciplined visual hierarchy, restrained typography, adaptive navigation layouts, and lightweight browser delivery free of unnecessary runtime overhead.
- **Security by Design:** Access boundaries, data integrity, and sensitive configuration are governed at the platform boundary rather than exposed in client code or public documentation.

---

## III. Platform Footprint

| Dimension | Scope | Summary |
| :--- | :---: | :--- |
| **Platform Edition** | `fefei V 1.67` | Current enterprise release |
| **Organization** | Haka Rentals (P) Ltd | Including branch operations of **We1 Track Company** |
| **Application Surface** | `150` views | Dedicated operational, analytical, and administrative screens |
| **Core Service Controllers** | `53` modules | Domain-separated business logic layers |
| **Analytical Processors** | `41` modules | High-throughput reporting, export, document, and verification pipelines |
| **Automated Workflows** | Continuous | Scheduled resilience, compliance monitoring, and executive digests |
| **Delivery Model** | Hybrid Web & PWA | Installable browser experience with rapid navigation |

---

## IV. Operational Suite

**`fefei V 1.67`** supports the end-to-end operational lifecycle across **Haka Rentals (P) Ltd** and **We1 Track Company**:

### 1. Financial Governance & Accounting
- **Double-Entry Ledger System:** Multi-line voucher accounting engineered for strict balance integrity and full audit continuity.
- **Executive Financial Statements:** Real-time Trial Balance, Profit & Loss, and Balance Sheet reporting for informed leadership decisions.
- **VAT & Non-VAT Reconciliation:** Structured tax tracking, invoice cross-verification, discrepancy identification, and controlled bulk updates.
- **Debit Notes & Clearance Workflows:** Formal approval mechanisms governing adjustments, vendor settlements, and payment clearances.

### 2. Billing, Invoicing & Procurement
- **Client & Vendor Billing:** Consolidated invoice generation, overtime statements, and standardized multi-entity document templates.
- **E-Invoicing Readiness:** Structured invoice lifecycle management, verification workflows, and archival exports.
- **Procurement Suite:** End-to-end Request for Quotation (RFQ), supplier quotation evaluation, and Purchase Order lifecycle control.

### 3. Fleet, Own Equipment & Asset Operations
- **Own Equipment Management:** Centralized asset registries, operational cost tracking, compliance timelines, and monthly utilization summaries.
- **Site Coordinator Workspace:** Purpose-built interfaces for field reporting, expense logging, and supporting document capture.
- **Material Shifting & Logistics:** Organized movement tracking supported by expense reconciliation and attachment management.
- **Spare Parts & Inventory:** Stock oversight, journal tracking, valuation dashboards, and structured export pipelines.

### 4. Workforce, Timesheets & Payroll
- **Dynamic Timesheet Engine:** Site-specific calculation rules encompassing overtime, breaks, special-day rates, and operational deductions.
- **Historical Assignment Continuity:** Accurate driver, equipment, and site assignment timelines maintained across billing periods.
- **Staff Directory & Payroll:** Employee onboarding, attendance records, salary preparation, odometer and fuel logs, and staff expense tracking.

### 5. Master Data & Productivity Tooling
- **Unified Master Database:** Extensible schema architecture, collaborative edit locking to prevent overwrite conflicts, recovery safeguards, and comprehensive change auditing.
- **Document & Spreadsheet Studio:** Built-in utilities for high-speed spreadsheet consolidation, structured exports, PDF merging, and page extraction.
- **Real-Time Communication & Alerts:** Live event streaming for synchronized interfaces alongside automated operational notifications delivered through authorized corporate channels.

---

## V. Technology Foundation

| Tier | Capabilities |
| :--- | :--- |
| **Application Core** | Node.js · Express · Reverse Proxy Layer · Response Compression · CORS Governance |
| **Data & Compute Engine** | Python · FastAPI · Uvicorn · Pandas · OpenPyXL · NumPy · Pydantic |
| **Persistence** | PostgreSQL combining relational integrity with flexible JSONB document storage |
| **Identity & Verification** | Signed session tokens · Adaptive password hashing · Passkey / WebAuthn support · Biometric verification |
| **Document Engineering** | Spreadsheet generation and parsing · CSV streaming · PDF authoring and extraction · Image optimization · Archiving |
| **Automation & Messaging** | Scheduled background jobs · Transactional SMTP and IMAP handling · Server-Sent Events · WebSocket messaging · Enterprise alert integrations |
| **Interface Layer** | Semantic HTML5 · Modern CSS3 · Vanilla JavaScript · Progressive Web App capabilities |

---

## VI. Automation & Operational Continuity

The platform executes scheduled background operations quietly within dedicated enterprise maintenance windows:

- **Resilience & Backup Automation:** Recurring database snapshots and authorized recovery exports routed exclusively to designated corporate custody channels.
- **Compliance & Expiry Intelligence:** Continuous monitoring of upcoming personnel, vehicle, and fleet document expirations with proactive advance notices.
- **Executive Digest Reporting:** Scheduled operational and pending-item summaries supporting timely financial follow-through.
- **Change Visibility:** Real-time audit events capturing high-impact modifications across master and transactional records.

---

## VII. Security & Privacy Posture

To preserve operational integrity, this document intentionally omits internal routing paths, network ports, schema identifiers, script locations, and configuration variable names. The platform upholds layered security governance:

- **Zero Secrets in Source:** All credentials, cryptographic keys, integration tokens, and module access codes are strictly externalized and excluded from version control.
- **Least-Privilege Access (RBAC):** Distinct authorization tiers isolate executive administration, operational coordination, editing, and read-only oversight.
- **Defense in Depth:** Sensitive operations combine authenticated sessions with secondary verification controls, passkey compatibility, and optional biometric gates.
- **Injection-Safe Data Access:** Parameterized query execution is enforced consistently across both the Node.js and Python persistence layers.
- **Hardened Hashing & Transport:** Passwords are stored exclusively as salted cryptographic hashes, and production deployments operate behind TLS/HTTPS termination.
- **Controlled Error Handling:** Centralized error boundaries prevent internal diagnostics or stack traces from reaching end users.

> **Responsible Disclosure & Operational Access**  
> Deployment credentials, environment templates, architectural runbooks, and internal API specifications are maintained exclusively for authorized **Haka Rentals (P) Ltd** and **We1 Track Company** engineering personnel. Credentials, private endpoints, and access codes must never be committed to source repositories, screenshots, or public documentation.

---

## VIII. Deployment Guidelines (High Level)

Authorized personnel provisioning an environment should follow this standard sequence:

1. **Provision Runtime & Database:** Deploy supported Node.js, Python (for analytical and document services), and PostgreSQL instances within an isolated private network segment.
2. **Supply External Configuration:** Provide all required runtime settings, cryptographic secrets, messaging credentials, and access controls via the host secret manager or an untracked environment file.
3. **Install Dependencies:** Restore application and analytical engine dependencies from the repository manifests.
4. **Validate Integrity:** Run the project's syntax and verification checks prior to launch.
5. **Serve Behind TLS:** Run the application gateway behind a hardened reverse proxy—with HTTPS enforcement, rate limiting, and restricted internal access—while keeping the analytical engine bound strictly to private internal interfaces.

---

## IX. Provenance & Credits

<div align="center">

<br />

### **`fefei V 1.67`**

**Developed and designed by LMBpultd**  
Founder of fefei · Father of fefei

Prepared for **Haka Rentals (P) Ltd**  
Including branch operations of **We1 Track Company**

<br />

*Proprietary Software — All Rights Reserved.*  
*Unauthorized copying, redistribution, reverse engineering, or disclosure of this system or its documentation is strictly prohibited.*

<br />

</div>
