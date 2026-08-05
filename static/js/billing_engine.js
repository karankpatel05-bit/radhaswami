/**
 * billing_engine.js
 * Pure client-side JavaScript processing engine for weighbridge billing logs.
 * Uses PapaParse for CSV decoding, html2pdf.js for rendering A4 Landscape PDFs, and JSZip for bundling.
 *
 * 2-Stage Workflow:
 *   Stage 1: analyzeCSV(file) → parse CSV, detect parties, compute preliminary totals
 *   Stage 2: generateFromAnalysis(analysis, onProgress) → render PDFs with confirmed rates, package ZIP
 */

(function(window) {
    const BillingEngine = {

        /**
         * Stage 1: Analyze CSV file — parse, detect parties, compute preliminary rates.
         * Does NOT generate PDFs yet. Returns analysis data for interactive review.
         * @param {File} file - The raw CSV File object.
         * @returns {Object} analysis - { rows, groups, suppliers, monthYear, firstValidDate }
         */
        analyzeCSV: async function(file) {
            // 1. Read file text using ISO-8859-1 / Latin-1 encoding
            const csvText = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = e => resolve(e.target.result);
                reader.onerror = e => reject(new Error('Failed to read file from storage'));
                reader.readAsText(file, 'ISO-8859-1');
            });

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
                    throw new Error('Missing required column in CSV: ' + col);
                }
            }

            // 3. Load global settings from local storage
            const charges = window.WeighDB.settings.getCharges();
            const companies = window.WeighDB.settings.getCompanies();

            function resolveStdRate(netWeight) {
                if (!charges || charges.length === 0) return 100;
                // Use net weight to determine rate slab
                for (const tier of charges) {
                    if (netWeight <= tier.max_logged_rate) {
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
                if (netWt <= 0) continue;

                let supplier = String(r['SUPPLIER'] || '').trim();
                // Blank, null, or purely numeric supplier names → CASH PARTY
                if (!supplier || ['nan', 'none', 'null'].includes(supplier.toLowerCase()) || /^\d+$/.test(supplier)) {
                    supplier = 'CASH PARTY';
                }

                let loggedRate = parseFloat(totalChrgStr) || 0;
                let stdRate = resolveStdRate(netWt);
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
            if (suppliers.length === 0) {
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
                        monthYear = months[monthIdx] + ' ' + year;
                    }
                }
            }
            if (monthYear === 'Billing Period') {
                const now = new Date();
                monthYear = now.toLocaleString('default', { month: 'long', year: 'numeric' });
            }

            return { groups, suppliers, monthYear, firstValidDate };
        },

        /**
         * Stage 2: Generate PDFs from confirmed analysis data.
         * Uses user-adjusted concession rates from the review panel.
         * @param {Object} analysis - Result from analyzeCSV, possibly with modified concession rates.
         * @param {Function} onProgress - Callback (current, total, statusText).
         * @returns {Object} savedRecord - The IndexedDB archive record.
         */
        generateFromAnalysis: async function(analysis, onProgress) {
            const { groups, suppliers, monthYear } = analysis;
            const totalParties = suppliers.length;

            onProgress(5, 100, 'Setting up PDF generation engine…');

            const zip = new JSZip();
            let totalOverallAmount = 0;
            const summaryData = [];

            // Ensure rendering container exists in body
            let renderDiv = document.getElementById('pdf-render-container');
            if (!renderDiv) {
                renderDiv = document.createElement('div');
                renderDiv.id = 'pdf-render-container';
                renderDiv.style.position = 'fixed';
                renderDiv.style.left = '0';
                renderDiv.style.top = '0';
                renderDiv.style.zIndex = '2000';
                renderDiv.style.width = '1050px';
                renderDiv.style.background = '#ffffff';
                renderDiv.style.pointerEvents = 'none';
                document.body.appendChild(renderDiv);
            }

            for (let i = 0; i < totalParties; i++) {
                const partyName = suppliers[i];
                const partyRows = groups[partyName];
                onProgress(10 + Math.floor((i / totalParties) * 55), 100, 'Generating PDF ' + (i + 1) + '/' + totalParties + ': ' + partyName + '…');

                const { html, grandTotal } = this.buildInvoiceDOM(partyName, partyRows, monthYear);
                totalOverallAmount += grandTotal;

                summaryData.push({
                    name: partyName,
                    trips: partyRows.length,
                    total: grandTotal
                });

                // Save billing record to payment ledger (CASH PARTY auto-excluded inside PaymentDB)
                if (window.WeighDB && window.WeighDB.payments) {
                    window.WeighDB.payments.saveBillingRecord(monthYear, partyName, grandTotal);
                }

                renderDiv.innerHTML = html;
                await new Promise(resolve => setTimeout(resolve, 350));

                const opt = {
                    margin: [8, 10, 8, 10],
                    filename: partyName.replace(/[^a-z0-9 _-]/gi, '_') + '.pdf',
                    image: { type: 'jpeg', quality: 0.98 },
                    html2canvas: { scale: 1.5, useCORS: true, allowTaint: true, logging: false, scrollX: 0, scrollY: 0, windowWidth: 1200 },
                    jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
                };

                const pdfBlob = await html2pdf().set(opt).from(renderDiv).output('blob');
                const safeFileName = partyName.replace(/[^a-z0-9 _-]/gi, '_').trim() || 'Invoice';
                zip.file(safeFileName + '.pdf', pdfBlob);

                // Generate arrears statement if party has pending arrears (skip CASH PARTY)
                if (partyName.toUpperCase() !== 'CASH PARTY' && window.WeighDB && window.WeighDB.payments) {
                    const arrears = window.WeighDB.payments.getPendingArrears(partyName);
                    // Arrears = previous unpaid; current month billed is already recorded but unpaid
                    // We want arrears from PREVIOUS months only (exclude current)
                    const previousArrears = arrears - grandTotal;
                    if (previousArrears > 0) {
                        onProgress(10 + Math.floor((i / totalParties) * 55) + 2, 100, 'Generating arrears statement: ' + partyName + '…');
                        const arrearsHtml = this.buildArrearsDOM(partyName, monthYear, previousArrears, grandTotal);
                        renderDiv.innerHTML = arrearsHtml;
                        await new Promise(resolve => setTimeout(resolve, 350));

                        const arrearsOpt = {
                            margin: [10, 12, 10, 12],
                            image: { type: 'jpeg', quality: 0.98 },
                            html2canvas: { scale: 1.5, useCORS: true, allowTaint: true, logging: false, scrollX: 0, scrollY: 0, windowWidth: 1200 },
                            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
                        };

                        const arrearsPdf = await html2pdf().set(arrearsOpt).from(renderDiv).output('blob');
                        zip.file('ARREARS_' + safeFileName + '.pdf', arrearsPdf);
                    }
                }
            }

            // Generate Monthly Billing Summary PDF
            onProgress(70, 100, 'Generating Monthly Billing Summary…');
            const summaryHtml = this.buildSummaryDOM(summaryData, monthYear, totalOverallAmount);
            renderDiv.innerHTML = summaryHtml;
            await new Promise(resolve => setTimeout(resolve, 350));

            const summaryOpt = {
                margin: [10, 12, 10, 12],
                filename: 'SUMMARY_ALL_PARTIES_' + monthYear.replace(/\s+/g, '_').toUpperCase() + '.pdf',
                image: { type: 'jpeg', quality: 0.98 },
                html2canvas: { scale: 1.5, useCORS: true, allowTaint: true, logging: false, scrollX: 0, scrollY: 0, windowWidth: 1200 },
                jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
            };

            const summaryBlob = await html2pdf().set(summaryOpt).from(renderDiv).output('blob');
            zip.file('SUMMARY_ALL_PARTIES_' + monthYear.replace(/\s+/g, '_').toUpperCase() + '.pdf', summaryBlob);

            renderDiv.innerHTML = '';

            onProgress(85, 100, 'Packaging offline ZIP file…');
            const zipBlob = await zip.generateAsync({ type: 'blob' });

            const timeStamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
            const zipFileName = 'WeighBill_' + monthYear.replace(/\s+/g, '_') + '_' + timeStamp + '.zip';

            onProgress(96, 100, 'Saving archive to phone permanent memory…');

            const savedRecord = await window.WeighDB.archives.saveArchive({
                filename: zipFileName,
                totalParties: totalParties,
                totalAmount: totalOverallAmount,
                monthYear: monthYear,
                blob: zipBlob
            });

            onProgress(100, 100, 'Done! Downloading ZIP…');
            this.downloadBlob(zipBlob, zipFileName);

            // Return analysis info alongside saved record for Step 3 payment entry
            savedRecord.analysisMonthYear = monthYear;
            savedRecord.analysisSummary = summaryData;
            return savedRecord;
        },

        /**
         * Legacy single-step processFile for backward compat.
         */
        processFile: async function(file, onProgress) {
            onProgress(0, 100, 'Reading file memory (ISO-8859-1 decoding)…');
            const analysis = await this.analyzeCSV(file);
            return await this.generateFromAnalysis(analysis, onProgress);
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

        /**
         * Build Monthly Billing Summary PDF DOM — matches official SUMMARY_ALL_PARTIES template.
         * Clean white background, terracotta header, professional tabular summary.
         */
        buildSummaryDOM: function(summaryData, monthYear, grandTotal) {
            let rowsHtml = '';
            summaryData.forEach((party, idx) => {
                rowsHtml += '<tr style="border-bottom:1px solid #e0e0e0;">' +
                    '<td style="padding:10px 12px; text-align:center; color:#555; font-size:12px;">' + (idx + 1) + '</td>' +
                    '<td style="padding:10px 12px; font-weight:500; font-size:12px;">' + party.name + '</td>' +
                    '<td style="padding:10px 12px; text-align:center; font-size:12px;">' + party.trips + '</td>' +
                    '<td style="padding:10px 12px; text-align:right; font-weight:600; font-size:12px;">Rs. ' + party.total.toLocaleString() + '/-</td>' +
                    '</tr>';
            });

            return '<div style="font-family:\'Segoe UI\',Tahoma,Geneva,Verdana,sans-serif; background:#fff; color:#333; padding:20px; width:100%;">' +
                '<div style="text-align:center; margin-bottom:20px;">' +
                    '<div style="background:linear-gradient(135deg,#e65100,#ef6c00); color:#fff; padding:18px 20px 14px; border-radius:4px;">' +
                        '<h1 style="margin:0; font-size:22px; font-weight:800; letter-spacing:1.5px; text-transform:uppercase; color:#fff;">RADHASWAMI COMPUTERISED WEIGHBRIDGE</h1>' +
                        '<div style="font-size:11px; opacity:0.95; margin-top:4px; line-height:1.5;">8/A, Navdurga Estate, Opp. Forge & Blower, B/h. Water Tank, Naroda Road, Ahmedabad-380 025 | Ph: P.P. 22201695 | Mob: 9099601067</div>' +
                    '</div>' +
                '</div>' +
                '<h2 style="text-align:center; font-size:16px; font-weight:700; color:#333; margin-bottom:3px;">MONTHLY BILLING SUMMARY — ' + monthYear.toUpperCase() + '</h2>' +
                '<div style="width:80px; height:3px; background:linear-gradient(135deg,#e65100,#ef6c00); margin:0 auto 18px;"></div>' +
                '<table style="width:100%; border-collapse:collapse; font-size:12px;">' +
                    '<thead><tr style="background:#f5f5f5; border-bottom:2px solid #e65100;">' +
                        '<th style="padding:10px 12px; text-align:center; font-weight:700; color:#e65100; font-size:11px; text-transform:uppercase;">#</th>' +
                        '<th style="padding:10px 12px; text-align:left; font-weight:700; color:#e65100; font-size:11px; text-transform:uppercase;">Party / Supplier</th>' +
                        '<th style="padding:10px 12px; text-align:center; font-weight:700; color:#e65100; font-size:11px; text-transform:uppercase;">Total Trips</th>' +
                        '<th style="padding:10px 12px; text-align:right; font-weight:700; color:#e65100; font-size:11px; text-transform:uppercase;">Total Amount (Rs.)</th>' +
                    '</tr></thead>' +
                    '<tbody>' + rowsHtml + '</tbody>' +
                    '<tfoot><tr style="border-top:2px solid #e65100; background:#fff3e0;">' +
                        '<td colspan="2" style="padding:12px; font-weight:800; font-size:14px; color:#e65100;">GRAND TOTAL</td>' +
                        '<td style="padding:12px; text-align:center; font-weight:800; font-size:13px;">' + summaryData.reduce((s,p) => s + p.trips, 0) + ' trips</td>' +
                        '<td style="padding:12px; text-align:right; font-weight:800; font-size:14px; color:#e65100;">Rs. ' + grandTotal.toLocaleString() + '/-</td>' +
                    '</tr></tfoot>' +
                '</table>' +
                '<div style="margin-top:25px; text-align:center; font-size:10px; color:#999; border-top:1px solid #eee; padding-top:10px;">Subject to Ahmedabad Jurisdiction</div>' +
            '</div>';
        },

        /**
         * Build individual party invoice DOM — Warm Terracotta/Amber professional template.
         */
        buildInvoiceDOM: function(companyName, rows, monthYear) {
            let tableRowsHtml = '';
            let grandTotal = 0;

            rows.forEach((row, idx) => {
                grandTotal += row.concession_rate;
                tableRowsHtml +=
                '<tr style="border-bottom:1px solid #e0e0e0;">' +
                    '<td style="text-align:center; padding:6px 5px;">' + (idx + 1) + '</td>' +
                    '<td style="text-align:center; padding:6px 5px;">' + row.rst + '</td>' +
                    '<td style="padding:6px 5px;"><b>' + row.vehicle_no + '</b></td>' +
                    '<td style="text-align:center; padding:6px 5px;">' + row.material + '</td>' +
                    '<td style="text-align:center; padding:6px 5px;">' + row.date_in + '</td>' +
                    '<td style="text-align:center; padding:6px 5px;">' + row.time_in + '</td>' +
                    '<td style="text-align:center; padding:6px 5px;">' + row.date_out + '</td>' +
                    '<td style="text-align:center; padding:6px 5px;">' + row.time_out + '</td>' +
                    '<td style="text-align:right; padding:6px 5px;">' + row.gross_wt.toLocaleString() + '</td>' +
                    '<td style="text-align:right; padding:6px 5px;">' + row.tare_wt.toLocaleString() + '</td>' +
                    '<td style="text-align:right; padding:6px 5px;">' + row.net_wt.toLocaleString() + '</td>' +
                    '<td style="text-align:center; padding:6px 5px;">Rs. ' + row.std_rate.toLocaleString() + '</td>' +
                    '<td style="text-align:center; padding:6px 5px; color:#e65100; font-weight:700;">Rs. ' + row.concession_rate.toLocaleString() + '</td>' +
                '</tr>';
            });

            const html =
            '<div style="font-family:\'Segoe UI\', Tahoma, Geneva, Verdana, sans-serif; font-size:11px; color:#333; width:100%; background:#fff; padding:10px;">' +
                '<!-- Header banner -->' +
                '<div style="background:linear-gradient(135deg, #e65100, #ef6c00); color:#fff; text-align:center; padding:16px 20px 12px; margin-bottom:15px; border-radius:3px;">' +
                    '<h1 style="font-size:20px; font-weight:800; letter-spacing:1.5px; text-transform:uppercase; margin:0 0 4px 0; color:#fff;">Radhaswami Computerised Weighbridge</h1>' +
                    '<div style="font-size:10px; opacity:0.95; line-height:1.4;">' +
                        '8/A, Navdurga Estate, Opp. Forge & Blower, B/h. Water Tank, Naroda Road, Ahmedabad-380 025 | Ph: 22201695 | Mob: 9099601067' +
                    '</div>' +
                '</div>' +
                '<!-- Party info -->' +
                '<div style="margin:10px 0; padding-left:10px; border-left:4px solid #e65100;">' +
                    '<div style="font-size:15px; color:#e65100; font-weight:700;">Comprehensive Movement Log - ' + monthYear + '</div>' +
                    '<div style="font-size:12px; color:#555; font-weight:600; margin-top:2px;">Party / Supplier: <b>' + companyName + '</b></div>' +
                '</div>' +
                '<!-- Table -->' +
                '<table style="width:100%; border-collapse:collapse; margin-top:12px; font-size:10px;">' +
                    '<thead>' +
                        '<tr style="background:#37474f; color:#fff;">' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">S.No</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">RST</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Vehicle No</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Material</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Date In</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Time In</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Date Out</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Time Out</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Gross(kg)</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Tare(kg)</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Net(kg)</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Std Rate</th>' +
                            '<th style="padding:7px 5px; border:1px solid #455a64; text-transform:uppercase;">Concession</th>' +
                        '</tr>' +
                    '</thead>' +
                    '<tbody>' + tableRowsHtml + '</tbody>' +
                '</table>' +
                '<!-- Summary box -->' +
                '<div style="margin-top:20px; display:flex; justify-content:flex-end;">' +
                    '<table style="width:250px; border-collapse:collapse; border:1px solid #ccc; font-size:12px;">' +
                        '<tr>' +
                            '<td style="padding:7px 15px; border:1px solid #ccc; font-weight:700; background:#f9f9f9;">Total Trips:</td>' +
                            '<td style="padding:7px 15px; border:1px solid #ccc; text-align:right; font-weight:700;">' + rows.length + '</td>' +
                        '</tr>' +
                        '<tr>' +
                            '<td style="padding:8px 15px; border:1px solid #ccc; font-weight:800; color:#e65100; background:#fff3e0; font-size:13px;">Grand Total:</td>' +
                            '<td style="padding:8px 15px; border:1px solid #ccc; text-align:right; font-weight:800; color:#e65100; background:#fff3e0; font-size:13px;">Rs. ' + grandTotal.toLocaleString() + '/-</td>' +
                        '</tr>' +
                    '</table>' +
                '</div>' +
                '<!-- Footer -->' +
                '<div style="margin-top:35px; display:flex; justify-content:space-between; font-size:10px; color:#777; padding-top:10px; border-top:1px solid #eee;">' +
                    '<span>Subject to Ahmedabad Jurisdiction</span>' +
                    '<span>Operator\'s Signature: _______________________</span>' +
                '</div>' +
            '</div>';

            return { html, grandTotal };
        },

        /**
         * Build Arrears Statement PDF DOM for parties with unpaid balances from previous months.
         */
        buildArrearsDOM: function(partyName, currentMonth, previousArrears, currentMonthBilled) {
            const netPayable = previousArrears + currentMonthBilled;
            let historyHtml = '';

            // Get payment history from ledger
            if (window.WeighDB && window.WeighDB.payments) {
                const history = window.WeighDB.payments.getPartyLedger(partyName);
                history.forEach(function(entry, idx) {
                    const paidColor = entry.pending > 0 ? '#e65100' : '#43a047';
                    historyHtml +=
                        '<tr style="border-bottom:1px solid #e0e0e0;">' +
                            '<td style="padding:8px 12px; font-size:12px;">' + entry.monthYear + '</td>' +
                            '<td style="padding:8px 12px; text-align:right; font-size:12px;">Rs. ' + entry.billed.toLocaleString() + '</td>' +
                            '<td style="padding:8px 12px; text-align:right; font-size:12px; color:#43a047;">Rs. ' + entry.totalPaid.toLocaleString() + '</td>' +
                            '<td style="padding:8px 12px; text-align:right; font-size:12px; font-weight:700; color:' + paidColor + ';">Rs. ' + entry.pending.toLocaleString() + '</td>' +
                        '</tr>';
                });
            }

            return '<div style="font-family:\'Segoe UI\',Tahoma,Geneva,Verdana,sans-serif; background:#fff; color:#333; padding:20px; width:100%;">' +
                '<div style="background:linear-gradient(135deg,#e65100,#ef6c00); color:#fff; text-align:center; padding:18px 20px 14px; border-radius:4px; margin-bottom:20px;">' +
                    '<h1 style="margin:0; font-size:20px; font-weight:800; letter-spacing:1.5px; text-transform:uppercase; color:#fff;">RADHASWAMI COMPUTERISED WEIGHBRIDGE</h1>' +
                    '<div style="font-size:11px; opacity:0.95; margin-top:4px;">8/A, Navdurga Estate, Opp. Forge & Blower, B/h. Water Tank, Naroda Road, Ahmedabad-380 025</div>' +
                '</div>' +
                '<h2 style="text-align:center; font-size:16px; font-weight:700; color:#e65100; margin-bottom:5px;">ARREARS STATEMENT</h2>' +
                '<div style="text-align:center; font-size:12px; color:#555; margin-bottom:15px;">Party: <b>' + partyName + '</b> | Current Period: <b>' + currentMonth + '</b></div>' +
                '<div style="width:60px; height:3px; background:linear-gradient(135deg,#e65100,#ef6c00); margin:0 auto 20px;"></div>' +
                '<table style="width:100%; border-collapse:collapse; margin-bottom:20px;">' +
                    '<thead><tr style="background:#f5f5f5; border-bottom:2px solid #e65100;">' +
                        '<th style="padding:10px 12px; text-align:left; font-size:11px; color:#e65100; text-transform:uppercase;">Month</th>' +
                        '<th style="padding:10px 12px; text-align:right; font-size:11px; color:#e65100; text-transform:uppercase;">Billed</th>' +
                        '<th style="padding:10px 12px; text-align:right; font-size:11px; color:#e65100; text-transform:uppercase;">Paid</th>' +
                        '<th style="padding:10px 12px; text-align:right; font-size:11px; color:#e65100; text-transform:uppercase;">Pending</th>' +
                    '</tr></thead>' +
                    '<tbody>' + historyHtml + '</tbody>' +
                '</table>' +
                '<div style="display:flex; justify-content:flex-end;">' +
                    '<table style="width:300px; border-collapse:collapse; border:2px solid #e65100; font-size:13px;">' +
                        '<tr style="background:#fff3e0;">' +
                            '<td style="padding:10px 15px; font-weight:700; border:1px solid #e65100;">Previous Arrears:</td>' +
                            '<td style="padding:10px 15px; text-align:right; font-weight:800; color:#e65100; border:1px solid #e65100;">Rs. ' + previousArrears.toLocaleString() + '/-</td>' +
                        '</tr>' +
                        '<tr>' +
                            '<td style="padding:10px 15px; font-weight:700; border:1px solid #e65100;">Current Month (' + currentMonth + '):</td>' +
                            '<td style="padding:10px 15px; text-align:right; font-weight:700; border:1px solid #e65100;">Rs. ' + currentMonthBilled.toLocaleString() + '/-</td>' +
                        '</tr>' +
                        '<tr style="background:#e65100; color:#fff;">' +
                            '<td style="padding:12px 15px; font-weight:800; font-size:14px; border:1px solid #e65100;">NET PAYABLE:</td>' +
                            '<td style="padding:12px 15px; text-align:right; font-weight:800; font-size:14px; border:1px solid #e65100;">Rs. ' + netPayable.toLocaleString() + '/-</td>' +
                        '</tr>' +
                    '</table>' +
                '</div>' +
                '<div style="margin-top:30px; font-size:10px; color:#999; border-top:1px solid #eee; padding-top:10px; text-align:center;">Subject to Ahmedabad Jurisdiction</div>' +
            '</div>';
        }
    };

    window.WeighEngine = BillingEngine;
})(window);
