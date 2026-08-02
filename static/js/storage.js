/**
 * storage.js
 * Local device persistent storage for Radhaswami Computerised Weighbridge.
 * Combines LocalStorage (for fast settings JSON) and IndexedDB (for large ZIP Blob archives).
 */

(function(window) {
    const SETTINGS_CHARGES_KEY = 'weighbill_charges_v1';
    const SETTINGS_COMPANIES_KEY = 'weighbill_companies_v1';

    // ── LocalStorage: Settings (Global Rate Tiers & Party Concessions) ──
    const SettingsDB = {
        getCharges: function() {
            const raw = localStorage.getItem(SETTINGS_CHARGES_KEY);
            if (!raw) {
                // Pre-seed default standard charges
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
                const request = index.openCursor(null, 'prev'); // descending order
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
        archives: ArchiveDB
    };
})(window);
