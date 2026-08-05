/**
 * storage.js
 * Local device persistent storage for Radhaswami Computerised Weighbridge.
 * Combines LocalStorage (for settings JSON + payment ledger) and IndexedDB (for large ZIP Blob archives).
 */

(function(window) {
    const SETTINGS_CHARGES_KEY = 'weighbill_charges_v1';
    const SETTINGS_COMPANIES_KEY = 'weighbill_companies_v1';
    const LEDGER_KEY = 'weighbill_ledger_v1';

    // ── LocalStorage: Settings (Global Rate Tiers & Party Concessions) ──
    const SettingsDB = {
        getCharges: function() {
            const raw = localStorage.getItem(SETTINGS_CHARGES_KEY);
            if (!raw) {
                const defaults = [
                    { id: Date.now() + 1, max_logged_rate: 125, standard_rate: 100 },
                    { id: Date.now() + 2, max_logged_rate: 200, standard_rate: 150 },
                    { id: Date.now() + 3, max_logged_rate: 99999, standard_rate: 250 }
                ];
                localStorage.setItem(SETTINGS_CHARGES_KEY, JSON.stringify(defaults));
                return defaults;
            }
            try {
                return JSON.parse(raw).sort((a, b) => a.max_logged_rate - b.max_logged_rate);
            } catch (e) {
                return [];
            }
        },

        saveCharge: function(maxRate, stdRate) {
            const charges = this.getCharges();
            const newCharge = {
                id: Date.now() + Math.floor(Math.random() * 1000),
                max_logged_rate: parseFloat(maxRate),
                standard_rate: parseFloat(stdRate)
            };
            charges.push(newCharge);
            localStorage.setItem(SETTINGS_CHARGES_KEY, JSON.stringify(charges));
            return newCharge;
        },

        deleteCharge: function(id) {
            let charges = this.getCharges();
            charges = charges.filter(c => c.id !== parseInt(id));
            localStorage.setItem(SETTINGS_CHARGES_KEY, JSON.stringify(charges));
        },

        getCompanies: function() {
            const raw = localStorage.getItem(SETTINGS_COMPANIES_KEY);
            if (!raw) return [];
            try {
                return JSON.parse(raw).sort((a, b) => a.name.localeCompare(b.name));
            } catch (e) {
                return [];
            }
        },

        addCompany: function(name) {
            const companies = this.getCompanies();
            const trimmed = name.trim();
            if (companies.some(c => c.name.toLowerCase() === trimmed.toLowerCase())) {
                throw new Error('Party name already exists');
            }
            const newCompany = {
                id: Date.now() + Math.floor(Math.random() * 1000),
                name: trimmed,
                concessions: []
            };
            companies.push(newCompany);
            localStorage.setItem(SETTINGS_COMPANIES_KEY, JSON.stringify(companies));
            return newCompany;
        },

        addOrUpdateCompany: function(name) {
            const companies = this.getCompanies();
            const trimmed = name.trim();
            const existing = companies.find(c => c.name.toLowerCase() === trimmed.toLowerCase());
            if (existing) return existing;
            return this.addCompany(trimmed);
        },

        updateCompany: function(id, name, concessions) {
            const companies = this.getCompanies();
            const idx = companies.findIndex(c => c.id === parseInt(id));
            if (idx === -1) throw new Error('Party not found');
            companies[idx].name = name.trim();
            companies[idx].concessions = concessions;
            localStorage.setItem(SETTINGS_COMPANIES_KEY, JSON.stringify(companies));
            return companies[idx];
        },

        deleteCompany: function(id) {
            let companies = this.getCompanies();
            companies = companies.filter(c => c.id !== parseInt(id));
            localStorage.setItem(SETTINGS_COMPANIES_KEY, JSON.stringify(companies));
        }
    };

    // ── LocalStorage: Payment Ledger (Billing Records + Payments + Arrears) ──
    const PaymentDB = {
        _getLedger: function() {
            const raw = localStorage.getItem(LEDGER_KEY);
            if (!raw) return {};
            try { return JSON.parse(raw); } catch(e) { return {}; }
        },

        _saveLedger: function(ledger) {
            localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger));
        },

        /**
         * Record a billing entry for a party in a given month.
         * CASH PARTY is excluded from ledger tracking.
         */
        saveBillingRecord: function(monthYear, partyName, billedAmount) {
            if (partyName.toUpperCase() === 'CASH PARTY') return;
            const ledger = this._getLedger();
            if (!ledger[monthYear]) ledger[monthYear] = {};
            if (!ledger[monthYear][partyName]) {
                ledger[monthYear][partyName] = {
                    billed: 0,
                    payments: [],
                    totalPaid: 0
                };
            }
            ledger[monthYear][partyName].billed = billedAmount;
            this._saveLedger(ledger);
        },

        /**
         * Record a payment from a party for a given month.
         */
        recordPayment: function(monthYear, partyName, paidAmount, paymentDate) {
            const ledger = this._getLedger();
            if (!ledger[monthYear] || !ledger[monthYear][partyName]) {
                throw new Error('No billing record found for ' + partyName + ' in ' + monthYear);
            }
            const entry = ledger[monthYear][partyName];
            entry.payments.push({
                amount: parseFloat(paidAmount),
                date: paymentDate || new Date().toISOString().split('T')[0]
            });
            entry.totalPaid = entry.payments.reduce((s, p) => s + p.amount, 0);
            this._saveLedger(ledger);
        },

        /**
         * Get the full ledger entry for a party in a specific month.
         */
        getPartyMonth: function(monthYear, partyName) {
            const ledger = this._getLedger();
            if (!ledger[monthYear]) return null;
            return ledger[monthYear][partyName] || null;
        },

        /**
         * Get full payment history for a party across all months.
         */
        getPartyLedger: function(partyName) {
            const ledger = this._getLedger();
            const history = [];
            for (const month of Object.keys(ledger).sort()) {
                if (ledger[month][partyName]) {
                    const entry = ledger[month][partyName];
                    const pending = entry.billed - entry.totalPaid;
                    history.push({
                        monthYear: month,
                        billed: entry.billed,
                        totalPaid: entry.totalPaid,
                        pending: pending > 0 ? pending : 0,
                        payments: entry.payments || []
                    });
                }
            }
            return history;
        },

        /**
         * Calculate total pending arrears for a party (sum of all unpaid across months).
         */
        getPendingArrears: function(partyName) {
            const history = this.getPartyLedger(partyName);
            let totalArrears = 0;
            for (const entry of history) {
                totalArrears += entry.pending;
            }
            return totalArrears;
        },

        /**
         * Get all parties with outstanding balances, across all months.
         */
        getAllPendingParties: function() {
            const ledger = this._getLedger();
            const partyMap = {};
            for (const month of Object.keys(ledger).sort()) {
                for (const party of Object.keys(ledger[month])) {
                    const entry = ledger[month][party];
                    const pending = entry.billed - entry.totalPaid;
                    if (!partyMap[party]) {
                        partyMap[party] = {
                            name: party,
                            totalBilled: 0,
                            totalPaid: 0,
                            totalPending: 0,
                            months: [],
                            lastPaymentDate: null
                        };
                    }
                    partyMap[party].totalBilled += entry.billed;
                    partyMap[party].totalPaid += entry.totalPaid;
                    if (pending > 0) {
                        partyMap[party].totalPending += pending;
                        partyMap[party].months.push({
                            monthYear: month,
                            billed: entry.billed,
                            paid: entry.totalPaid,
                            pending: pending
                        });
                    }
                    // Track last payment date
                    if (entry.payments && entry.payments.length > 0) {
                        const lastPay = entry.payments[entry.payments.length - 1].date;
                        if (!partyMap[party].lastPaymentDate || lastPay > partyMap[party].lastPaymentDate) {
                            partyMap[party].lastPaymentDate = lastPay;
                        }
                    }
                }
            }
            // Return only parties with pending amounts, sorted by highest due first
            return Object.values(partyMap)
                .filter(p => p.totalPending > 0)
                .sort((a, b) => b.totalPending - a.totalPending);
        },

        /**
         * Get all parties for a given month (for payment entry after billing).
         */
        getMonthSummary: function(monthYear) {
            const ledger = this._getLedger();
            if (!ledger[monthYear]) return [];
            const result = [];
            for (const party of Object.keys(ledger[monthYear]).sort()) {
                const entry = ledger[monthYear][party];
                result.push({
                    name: party,
                    billed: entry.billed,
                    totalPaid: entry.totalPaid,
                    pending: Math.max(0, entry.billed - entry.totalPaid),
                    payments: entry.payments || []
                });
            }
            return result;
        },

        /**
         * Get list of all months in the ledger.
         */
        getAllMonths: function() {
            const ledger = this._getLedger();
            return Object.keys(ledger).sort().reverse();
        },

        /**
         * Get dashboard summary statistics.
         */
        getDashboardStats: function() {
            const ledger = this._getLedger();
            let totalBilled = 0, totalPaid = 0, totalPending = 0;
            let partyCount = new Set();
            let monthCount = 0;

            for (const month of Object.keys(ledger)) {
                monthCount++;
                for (const party of Object.keys(ledger[month])) {
                    const entry = ledger[month][party];
                    totalBilled += entry.billed;
                    totalPaid += entry.totalPaid;
                    const pending = entry.billed - entry.totalPaid;
                    if (pending > 0) {
                        totalPending += pending;
                        partyCount.add(party);
                    }
                }
            }

            return {
                totalBilled: totalBilled,
                totalPaid: totalPaid,
                totalPending: totalPending,
                collectionPct: totalBilled > 0 ? Math.round((totalPaid / totalBilled) * 100) : 0,
                pendingParties: partyCount.size,
                totalMonths: monthCount
            };
        }
    };

    // ── IndexedDB: Generated Billing Archives ("Until User Deletes") ──
    const DB_NAME = 'WeighbridgeLogsDB';
    const DB_VERSION = 1;
    const STORE_NAME = 'archives';

    function openDB() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = function(event) {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                }
            };
            request.onsuccess = event => resolve(event.target.result);
            request.onerror = event => reject(event.target.error);
        });
    }

    const ArchiveDB = {
        saveArchive: async function(metadataAndBlob) {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction([STORE_NAME], 'readwrite');
                const store = transaction.objectStore(STORE_NAME);
                const record = {
                    id: Date.now() + Math.floor(Math.random() * 1000),
                    timestamp: new Date().toISOString(),
                    filename: metadataAndBlob.filename || 'billing_archive.zip',
                    totalParties: metadataAndBlob.totalParties || 0,
                    totalAmount: metadataAndBlob.totalAmount || 0,
                    monthYear: metadataAndBlob.monthYear || '',
                    blob: metadataAndBlob.blob
                };
                const req = store.add(record);
                req.onsuccess = () => resolve(record);
                req.onerror = () => reject(req.error);
            });
        },

        getArchives: async function() {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction([STORE_NAME], 'readonly');
                const store = transaction.objectStore(STORE_NAME);
                const index = store.index('timestamp');
                const request = index.openCursor(null, 'prev');
                const results = [];
                request.onsuccess = function(event) {
                    const cursor = event.target.result;
                    if (cursor) {
                        results.push(cursor.value);
                        cursor.continue();
                    } else {
                        resolve(results);
                    }
                };
                request.onerror = () => reject(request.error);
            });
        },

        deleteArchive: async function(id) {
            const db = await openDB();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction([STORE_NAME], 'readwrite');
                const store = transaction.objectStore(STORE_NAME);
                const req = store.delete(parseInt(id));
                req.onsuccess = () => resolve();
                req.onerror = () => reject(req.error);
            });
        }
    };

    // Export global interface
    window.WeighDB = {
        settings: SettingsDB,
        archives: ArchiveDB,
        payments: PaymentDB
    };
})(window);
