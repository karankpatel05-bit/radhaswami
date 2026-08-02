# ⚖️ Radhaswami Computerised Weighbridge System

![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)
![Architecture: PWA Client-Side](https://img.shields.io/badge/Architecture-100%25%20Offline%20PWA-2e7d32)
![CI/CD: GitHub Pages](https://github.com/karankpatel05-bit/radhaswami/actions/workflows/build.yml/badge.svg)

**Radhaswami Computerised Weighbridge System** is a production-ready, 100% offline-capable **Progressive Web Application (PWA)** engineered to automate monthly weighbridge billing logs directly inside your mobile browser or computer memory—**zero server infrastructure or internet connection required!**

---

## 🌟 Key Features & Highlights

- **📱 100% Offline Smartphone Execution:** Process massive monthly weighbridge CSV exports natively on your device CPU. Once installed to your home screen via PWA, no backend server or active network connection is ever needed.
- **🛡️ Intelligent Rate Cleansing & Typo Correction:**
  - Auto-resolves software formatting anomalies using multi-encoding (`ISO-8859-1` / `Latin-1`) file parsing.
  - Automatically eliminates duplicate header rows and maps missing, empty, or purely numeric supplier fields to **`CASH PARTY`**.
- **📊 Dynamic Rate Slab & Concession Engine:**
  - Configurable global standard charge tiers (default pre-seeded: `≤125 → Rs.100`, `≤200 → Rs.150`, `>200 → Rs.250`).
  - Dropdown-driven party selection to define tailored concession rates per supplier without affecting standard slabs.
- **📑 Professional A4 Landscape Billing PDFs:**
  - Generates itemized invoices matching official company branding (forest green header banner, telephone & address details, complete transaction logs).
  - Automatically calculates trip counts and sums individual concession charges for accurate **Grand Total** billing.
- **🗄️ Persistent Device Storage ("Until User Deletes"):**
  - **Settings Memory:** Configured standard charges and party concessions persist safely in `LocalStorage`.
  - **Saved Billing Archives:** Leveraging browser **IndexedDB**, generated monthly `.zip` archives are stored permanently in phone memory with instant re-download and deletion capabilities.

---

## 🏛️ System Deliverables & File Structure

This repository is structured for direct static hosting (such as **GitHub Pages**) as well as simple Python development environments:

| File / Folder | Purpose |
| :--- | :--- |
| `index.html` | Core UI dashboard for CSV file drag-and-drop & live offline processing. |
| `history.html` | Dedicated device memory repository to view, download, or delete past billing archives. |
| `settings.html` | Configuration panel for managing global rate tiers and party-specific concessions. |
| `manifest.json` | Web App Manifest enabling native smartphone installation ("Add to Home Screen"). |
| `sw.js` | Service Worker providing cache-first strategy for zero-latency offline operation. |
| `static/js/storage.js` | Client-side database module combining LocalStorage & IndexedDB (`WeighDB`). |
| `static/js/billing_engine.js` | Pure-JS processing engine (`WeighEngine`) powering PapaParse, html2pdf, and JSZip. |
| `static/css/style.css` | Glassmorphism forest-green aesthetic styling with responsive mobile ergonomics. |
| `.github/workflows/build.yml` | Automated CI/CD validation and zero-configuration deployment to GitHub Pages. |

---

## 🚀 Installation & Usage Guide

### Method 1: Instant Smartphone Installation (Recommended PWA Mode)
1. Navigate to the deployed **GitHub Pages** URL on your phone browser (Firefox / Chrome / Safari).
2. Tap your browser settings icon and select **"Add to Home Screen"** or **"Install App"**.
3. Launch **WeighBill** directly from your home screen.
4. *(Test Offline):* Switch your device to **Airplane Mode**, open the app, drop your monthly `.csv` file, and experience instant offline billing PDF generation!

### Method 2: Local Computer Development
If you prefer running locally on a PC or testing via standard Python HTTP serving:

```bash
# Clone repository
git clone https://github.com/karankpatel05-bit/radhaswami.git
cd radhaswami

# Serve locally (Python built-in web server)
python3 -m http.server 8000
```
Open your web browser and navigate to `http://127.0.0.1:8000/`.

---

## 🛠️ Technology Stack

- **Frontend Core:** HTML5, CSS3 (Vanilla + Bootstrap 5 responsive grid), Pure ES6 JavaScript.
- **Data Ingestion:** [PapaParse](https://www.papaparse.com/) (high-speed client-side CSV parsing).
- **PDF Compilation:** [html2pdf.js](https://ekoopmans.github.io/html2pdf.js/) & [jsPDF](https://github.com/parallax/jsPDF) (DOM-to-PDF vector conversion).
- **Compression & Archiving:** [JSZip](https://stuk.github.io/jszip/) (in-memory ZIP bundling).
- **Persistence Layer:** HTML5 Web Storage (`LocalStorage` + `IndexedDB`).
- **DevOps & CI/CD:** GitHub Actions (Static asset validation & automated GitHub Pages hosting).

---
*Subject to Ahmedabad Jurisdiction | Radhaswami Computerised Weighbridge*
