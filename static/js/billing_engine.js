/**
 * billing_engine.js
 * Pure client-side JavaScript processing engine for weighbridge billing logs.
 * Uses PapaParse for CSV decoding, html2pdf.js for rendering A4 Landscape PDFs, and JSZip for bundling.
 */

(function(window) {
    const BillingEngine = {
        /**
         * Process a CSV file offline, generate PDFs, bundle into ZIP, save to IndexedDB, and download.
         * @param {File} file - The raw CSV File object uploaded by user.
         * @param {Function} onProgress - Callback (current, total, statusText).
         */
        processFile: async function(file, onProgress) {
            onProgress(0, 100, 'Reading file memory (ISO-8859-1 decoding)…');

            // 1. Read file text using ISO-8859-1 / Latin-1 encoding to prevent UTF-8 errors
            const csvText = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = e => resolve(e.target.result);
                reader.onerror = e => reject(new Error('Failed to read file from storage'));
                reader.readAsText(file, 'ISO-8859-1');
            });

            onProgress(5, 100, 'Parsing CSV data structures…');

            // 2. Parse CSV with PapaParse
            const parseResult = Papa.parse(csvText, {
                header: true,
                skipEmptyLines: true,
                transformHeader: h => h.trim().toUpperCase()
            });

            if (parseResult.errors && parseResult.errors.length > 0 && parseResult.data.length === 0) {
                throw new Error('CSV parsing failed: ' + parseResult.errors[0].message);
            }

            let rows = parseResult.data;
            if (!rows || rows.length === 0) {
                throw new Error('The CSV file appears empty.');
            }

            // Check required columns
            const firstRow = rows[0];
            const required = ['SUPPLIER', 'TOTAL CHRG', 'NET WEIGHT KG'];
            for (const col of required) {
                if (!(col in firstRow)) {
                    throw new Error(`Missing required column in CSV: ${col}`);
                }
            }

            onProgress(10, 100, 'Applying standard rates and party concessions…');

            // 3. Load global settings from local storage
            const charges = window.WeighDB.settings.getCharges();
            const companies = window.WeighDB.settings.getCompanies();

            function resolveStdRate(loggedRate) {
                if (!charges || charges.length === 0) return loggedRate;
                for (const tier of charges) {
                    if (loggedRate <= tier.max_logged_rate) {
                        return tier.standard_rate;
                    }
                }
                return charges[charges.length - 1].standard_rate;
            }

            function resolveConcRate(companyName, stdRate) {
                if (!companies) return stdRate;
                const match = companies.find(c => c.name.toLowerCase() === companyName.toLowerCase());
                if (!match || !match.concessions) return stdRate;
                const conc = match.concessions.find(c => c.standard_rate === stdRate);
                return conc ? conc.concession_rate : stdRate;
            }

            // 4. Clean data & group by supplier
            const groups = {};
            let firstValidDate = '';

            for (const r of rows) {
                let totalChrgStr = String(r['TOTAL CHRG'] || '').trim();
                // Skip duplicate header typo rows
                if (totalChrgStr === 'TOTAL CHRG') continue;

                let netWt = parseFloat(r['NET WEIGHT KG']) || 0;
                if (netWt <= 0) continue; // Skip empty or invalid rows

                let supplier = String(r['SUPPLIER'] || '').trim();
                // Blank, null, or purely numeric supplier names → CASH PARTY
                if (!supplier || ['nan', 'none', 'null'].includes(supplier.toLowerCase()) || /^\d+$/.test(supplier)) {
                    supplier = 'CASH PARTY';
                }

                let loggedRate = parseFloat(totalChrgStr) || 0;
                let stdRate = resolveStdRate(loggedRate);
                let concRate = resolveConcRate(supplier, stdRate);

                let material = String(r['MATERIAL'] || '-').trim();
                if (!material || ['nan', 'none', 'null'].includes(material.toLowerCase())) material = '-';

                let dateIn = String(r['DATE'] || '').trim();
                if (!firstValidDate && dateIn) firstValidDate = dateIn;

                const processedRow = {
                    rst: String(r['RST'] || '').trim(),
                    vehicle_no: String(r['VEHICLE NO'] || '').trim(),
                    material: material,
                    date_in: dateIn,
                    time_in: String(r['TIME'] || '').trim(),
                    date_out: String(r['DATE.1'] || '').trim(),
                    time_out: String(r['TIME.1'] || '').trim(),
                    gross_wt: parseFloat(r['GROSS WEIGHT KG']) || 0,
                    tare_wt: parseFloat(r['TARE WEIGHT KG']) || 0,
                    net_wt: netWt,
                    logged_rate: loggedRate,
                    std_rate: stdRate,
                    concession_rate: concRate
                };

                if (!groups[supplier]) groups[supplier] = [];
                groups[supplier].push(processedRow);
            }

            const suppliers = Object.keys(groups).sort();
            const totalParties = suppliers.length;
            if (totalParties === 0) {
                throw new Error('No valid supplier records found in CSV.');
            }

            // Derive month & year
            let monthYear = 'Billing Period';
            if (firstValidDate) {
                const parts = firstValidDate.split(/[-/]/);
                if (parts.length >= 2) {
                    const months = ['Jan', 'Feb', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
                    const monthIdx = parseInt(parts[1], 10) - 1;
                    const year = parts[2] ? (parts[2].length === 2 ? '20' + parts[2] : parts[2]) : new Date().getFullYear();
                    if (monthIdx >= 0 && monthIdx < 12) {
                        monthYear = `${months[monthIdx]} ${year}`;
                    }
                }
            }
            if (monthYear === 'Billing Period') {
                const now = new Date();
                monthYear = now.toLocaleString('default', { month: 'long', year: 'numeric' });
            }

            // 5. Generate PDFs using html2pdf and put into JSZip
            const zip = new JSZip();
            let totalOverallAmount = 0;

            // Ensure rendering container exists in body
            let renderDiv = document.getElementById('pdf-render-container');
            if (!renderDiv) {
                renderDiv = document.createElement('div');
                renderDiv.id = 'pdf-render-container';
                renderDiv.style.position = 'absolute';
                renderDiv.style.left = '-9999px';
                renderDiv.style.top = '0';
                renderDiv.style.width = '1050px'; // Approx A4 landscape width in px at 96 dpi
                document.body.appendChild(renderDiv);
            }

            for (let i = 0; i < totalParties; i++) {
                const partyName = suppliers[i];
                const partyRows = groups[partyName];
                onProgress(15 + Math.floor((i / totalParties) * 75), 100, `Generating PDF ${i + 1}/${totalParties}: ${partyName}…`);

                const { html, grandTotal } = this.buildInvoiceDOM(partyName, partyRows, monthYear);
                totalOverallAmount += grandTotal;

                renderDiv.innerHTML = html;

                // Configure html2pdf for A4 Landscape
                const opt = {
                    margin: [8, 10, 8, 10], // mm
                    filename: `${partyName.replace(/[^a-z0-9 _-]/gi, '_')}.pdf`,
                    image: { type: 'jpeg', quality: 0.98 },
                    html2canvas: { scale: 2, useCORS: true, logging: false },
                    jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
                };

                const pdfBlob = await html2pdf().set(opt).from(renderDiv).output('blob');
                const safeFileName = partyName.replace(/[^a-z0-9 _-]/gi, '_').trim() || 'Invoice';
                zip.file(`${safeFileName}.pdf`, pdfBlob);
            }

            renderDiv.innerHTML = '';

            onProgress(92, 100, 'Packaging offline ZIP file…');
            const zipBlob = await zip.generateAsync({ type: 'blob' });

            const timeStamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
            const zipFileName = `WeighBill_${monthYear.replace(/\s+/g, '_')}_${timeStamp}.zip`;

            onProgress(96, 100, 'Saving archive to phone permanent memory…');
            
            // 6. Save to local IndexedDB
            const savedRecord = await window.WeighDB.archives.saveArchive({
                filename: zipFileName,
                totalParties: totalParties,
                totalAmount: totalOverallAmount,
                monthYear: monthYear,
                blob: zipBlob
            });

            onProgress(100, 100, 'Done! Downloading ZIP…');

            // 7. Trigger download
            this.downloadBlob(zipBlob, zipFileName);

            return savedRecord;
        },

        downloadBlob: function(blob, filename) {
            if (window.AndroidBridge && window.AndroidBridge.saveBase64File) {
                const reader = new FileReader();
                reader.onloadend = function() {
                    const base64Data = reader.result.split(',')[1];
                    window.AndroidBridge.saveBase64File(base64Data, filename);
                };
                reader.readAsDataURL(blob);
                return;
            }
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            setTimeout(() => {
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
            }, 500);
        },

        buildInvoiceDOM: function(companyName, rows, monthYear) {
            let tableRowsHtml = '';
            let grandTotal = 0;

            rows.forEach((row, idx) => {
                grandTotal += row.concession_rate;
                tableRowsHtml += `
                <tr>
                    <td style="text-align:center;">${idx + 1}</td>
                    <td style="text-align:center;">${row.rst}</td>
                    <td><b>${row.vehicle_no}</b></td>
                    <td style="text-align:center;">${row.material}</td>
                    <td style="text-align:center;">${row.date_in}</td>
                    <td style="text-align:center;">${row.time_in}</td>
                    <td style="text-align:center;">${row.date_out}</td>
                    <td style="text-align:center;">${row.time_out}</td>
                    <td style="text-align:right;">${row.gross_wt.toLocaleString()}</td>
                    <td style="text-align:right;">${row.tare_wt.toLocaleString()}</td>
                    <td style="text-align:right;">${row.net_wt.toLocaleString()}</td>
                    <td style="text-align:center;">Rs. ${row.logged_rate.toLocaleString()}</td>
                    <td style="text-align:center;">Rs. ${row.std_rate.toLocaleString()}</td>
                    <td style="text-align:center; color:#1b5e20; font-weight:700;">Rs. ${row.concession_rate.toLocaleString()}</td>
                </tr>`;
            });

            const html = `
            <div style="font-family:'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; font-size:11px; color:#333; width:100%; background:#fff; padding:10px;">
                <!-- Header banner -->
                <div style="background:linear-gradient(135deg, #2e7d32, #1b5e20); color:#fff; text-align:center; padding:16px 20px 12px; margin-bottom:15px;">
                    <h1 style="font-size:20px; font-weight:800; letter-spacing:1.5px; text-transform:uppercase; margin:0 0 4px 0; color:#fff;">Radhaswami Computerised Weighbridge</h1>
                    <div style="font-size:10px; opacity:0.95; line-height:1.4;">
                        8/A, Navdurga Estate, Opp. Forge & Blower, B/h. Water Tank, Naroda Road, Ahmedabad-380 025 | Ph: 22201695 | Mob: 9099601067
                    </div>
                </div>

                <!-- Party info -->
                <div style="margin:10px 0; padding-left:10px; border-left:4px solid #2e7d32;">
                    <div style="font-size:15px; color:#2e7d32; font-weight:700;">Comprehensive Movement Log - ${monthYear}</div>
                    <div style="font-size:12px; color:#555; font-weight:600; margin-top:2px;">Party / Supplier: <b>${companyName}</b></div>
                </div>

                <!-- Table -->
                <table style="width:100%; border-collapse:collapse; margin-top:12px; font-size:10px;">
                    <thead>
                        <tr style="background:#37474f; color:#fff;">
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">S.No</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">RST</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Vehicle No</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Material</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Date In</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Time In</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Date Out</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Time Out</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Gross(kg)</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Tare(kg)</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Net(kg)</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Logged Rate</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Std Rate</th>
                            <th style="padding:7px 5px; border:1px solid #263238; text-transform:uppercase;">Concession</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${tableRowsHtml}
                    </tbody>
                </table>

                <!-- Summary box -->
                <div style="margin-top:20px; display:flex; justify-content:flex-end;">
                    <table style="width:250px; border-collapse:collapse; border:1px solid #ccc; font-size:12px;">
                        <tr>
                            <td style="padding:7px 15px; border:1px solid #ccc; font-weight:700; background:#f9f9f9;">Total Trips:</td>
                            <td style="padding:7px 15px; border:1px solid #ccc; text-align:right; font-weight:700;">${rows.length}</td>
                        </tr>
                        <tr>
                            <td style="padding:8px 15px; border:1px solid #ccc; font-weight:800; color:#2e7d32; background:#e8f5e9; font-size:13px;">Grand Total:</td>
                            <td style="padding:8px 15px; border:1px solid #ccc; text-align:right; font-weight:800; color:#2e7d32; background:#e8f5e9; font-size:13px;">Rs. ${grandTotal.toLocaleString()}/-</td>
                        </tr>
                    </table>
                </div>

                <!-- Footer -->
                <div style="margin-top:35px; display:flex; justify-content:space-between; font-size:10px; color:#777; padding-top:10px; border-top:1px solid #eee;">
                    <span>Subject to Ahmedabad Jurisdiction</span>
                    <span>Operator's Signature: _______________________</span>
                </div>
            </div>`;

            return { html, grandTotal };
        }
    };

    window.WeighEngine = BillingEngine;
})(window);
