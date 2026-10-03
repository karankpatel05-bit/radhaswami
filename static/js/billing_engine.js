/**
 * billing_engine.js — jsPDF + autoTable based PDF generation.
 * No html2canvas dependency. Works reliably in Android WebView.
 */
(function(window) {
    function getJsPDF() {
        var jsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
        if (!jsPDF) {
            throw new Error("PDF Engine (jsPDF) is not loaded or ready. Please ensure network connectivity for CDN libraries.");
        }
        return jsPDF;
    }

    const BRAND = {
        name: 'RADHASWAMI COMPUTERISED WEIGHBRIDGE',
        addr: '8/A, Navdurga Estate, Opp. Forge & Blower, B/h. Water Tank, Naroda Road, Ahmedabad-380 025',
        phone: 'Ph: 22201695 | Mob: 9099601067',
        accent: [230, 81, 0],    // #e65100
        accentL: [255, 243, 224], // #fff3e0
        dark: [55, 71, 79],      // #37474f
        white: [255, 255, 255],
        black: [51, 51, 51],
        grey: [153, 153, 153]
    };

    function drawHeader(doc, title, subtitle) {
        var pw = doc.internal.pageSize.getWidth();
        // Gradient-like header bar
        doc.setFillColor(BRAND.accent[0], BRAND.accent[1], BRAND.accent[2]);
        doc.rect(0, 0, pw, 28, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(16);
        doc.setFont('helvetica', 'bold');
        doc.text(BRAND.name, pw / 2, 11, { align: 'center' });
        doc.setFontSize(7);
        doc.setFont('helvetica', 'normal');
        doc.text(BRAND.addr, pw / 2, 17, { align: 'center' });
        doc.text(BRAND.phone, pw / 2, 22, { align: 'center' });
        // Title below header
        doc.setTextColor(BRAND.accent[0], BRAND.accent[1], BRAND.accent[2]);
        doc.setFontSize(13);
        doc.setFont('helvetica', 'bold');
        doc.text(title, pw / 2, 36, { align: 'center' });
        if (subtitle) {
            doc.setTextColor(BRAND.black[0], BRAND.black[1], BRAND.black[2]);
            doc.setFontSize(9);
            doc.setFont('helvetica', 'normal');
            doc.text(subtitle, pw / 2, 42, { align: 'center' });
        }
        // Accent line
        doc.setDrawColor(BRAND.accent[0], BRAND.accent[1], BRAND.accent[2]);
        doc.setLineWidth(0.8);
        doc.line(pw / 2 - 25, 44, pw / 2 + 25, 44);
    }

    function drawFooter(doc) {
        var pw = doc.internal.pageSize.getWidth();
        var ph = doc.internal.pageSize.getHeight();
        doc.setDrawColor(200, 200, 200);
        doc.setLineWidth(0.3);
        doc.line(10, ph - 15, pw - 10, ph - 15);
        doc.setFontSize(7);
        doc.setTextColor(BRAND.grey[0], BRAND.grey[1], BRAND.grey[2]);
        doc.text('Subject to Ahmedabad Jurisdiction', 10, ph - 10);
        doc.text("Operator's Signature: _______________________", pw - 10, ph - 10, { align: 'right' });
    }

    const BillingEngine = {

        analyzeCSV: async function(file) {
            var csvText = await new Promise(function(resolve, reject) {
                var reader = new FileReader();
                reader.onload = function(e) { resolve(e.target.result); };
                reader.onerror = function() { reject(new Error('Failed to read file')); };
                reader.readAsText(file, 'ISO-8859-1');
            });
            var parseResult = Papa.parse(csvText, { header: true, skipEmptyLines: true, transformHeader: function(h) { return h.trim().toUpperCase(); } });
            if (parseResult.errors && parseResult.errors.length > 0 && parseResult.data.length === 0) throw new Error('CSV parsing failed: ' + parseResult.errors[0].message);
            var rows = parseResult.data;
            if (!rows || rows.length === 0) throw new Error('The CSV file appears empty.');
            var firstRow = rows[0];
            var required = ['SUPPLIER', 'TOTAL CHRG', 'NET WEIGHT KG'];
            for (var ci = 0; ci < required.length; ci++) { if (!(required[ci] in firstRow)) throw new Error('Missing column: ' + required[ci]); }

            var charges = window.WeighDB.settings.getCharges();
            var companies = window.WeighDB.settings.getCompanies();

            function resolveStdRate(loggedRate) {
                if (!charges || charges.length === 0) return 100;
                for (var ti = 0; ti < charges.length; ti++) { if (loggedRate <= charges[ti].max_logged_rate) return charges[ti].standard_rate; }
                return charges[charges.length - 1].standard_rate;
            }
            function resolveConcRate(companyName, stdRate) {
                if (!companies) return stdRate;
                var match = companies.find(function(c) { return c.name.toLowerCase() === companyName.toLowerCase(); });
                if (!match || !match.concessions) return stdRate;
                var conc = match.concessions.find(function(c) { return c.standard_rate === stdRate; });
                return conc ? conc.concession_rate : stdRate;
            }

            function resolveDatesAndTimes(row) {
                var normMap = {};
                for (var k in row) {
                    if (!Object.prototype.hasOwnProperty.call(row, k)) continue;
                    var val = String(row[k] === null || row[k] === undefined ? '' : row[k]).trim();
                    if (val.toLowerCase() === 'nan' || val.toLowerCase() === 'none' || val.toLowerCase() === 'null') val = '';
                    var normKey = k.toUpperCase().replace(/[^A-Z0-9]/g, '');
                    normMap[normKey] = val;
                }

                function findVal(keys) {
                    for (var i = 0; i < keys.length; i++) {
                        if (normMap[keys[i]] !== undefined && normMap[keys[i]] !== '') {
                            return normMap[keys[i]];
                        }
                    }
                    return '';
                }

                var hasDate2 = !!normMap['DATE2'];
                var hasTime2 = !!normMap['TIME2'];

                var dateInKeys = hasDate2
                    ? ['DATEIN', 'INDATE', 'ENTRYDATE', 'ENTRYDT', 'INDT', 'DATE1', 'DATE', 'DATE0']
                    : ['DATEIN', 'INDATE', 'ENTRYDATE', 'ENTRYDT', 'INDT', 'DATE', 'DATE0'];
                var dateIn = findVal(dateInKeys);

                var dateOutKeys = hasDate2
                    ? ['DATEOUT', 'OUTDATE', 'EXITDATE', 'EXITDT', 'OUTDT', 'DATE2', 'DATE1']
                    : ['DATEOUT', 'OUTDATE', 'EXITDATE', 'EXITDT', 'OUTDT', 'DATE1', 'DATE2', 'DATE3'];
                var dateOut = findVal(dateOutKeys);

                var timeInKeys = hasTime2
                    ? ['TIMEIN', 'INTIME', 'ENTRYTIME', 'ENTRYTM', 'INTM', 'TIME1', 'TIME', 'TIME0']
                    : ['TIMEIN', 'INTIME', 'ENTRYTIME', 'ENTRYTM', 'INTM', 'TIME', 'TIME0'];
                var timeIn = findVal(timeInKeys);

                var timeOutKeys = hasTime2
                    ? ['TIMEOUT', 'OUTTIME', 'EXITTIME', 'EXITTM', 'OUTTM', 'TIME2', 'TIME1']
                    : ['TIMEOUT', 'OUTTIME', 'EXITTIME', 'EXITTM', 'OUTTM', 'TIME1', 'TIME2', 'TIME3'];
                var timeOut = findVal(timeOutKeys);

                // Fallback: search for keys containing OUT/EXIT/DEP/DISP and DATE/TIME
                if (!dateOut) {
                    for (var nk in normMap) {
                        if (normMap[nk] && (nk.indexOf('OUT') >= 0 || nk.indexOf('EXIT') >= 0 || nk.indexOf('DEP') >= 0 || nk.indexOf('DISP') >= 0) && (nk.indexOf('DATE') >= 0 || nk.indexOf('DT') >= 0)) {
                            dateOut = normMap[nk];
                            break;
                        }
                    }
                }
                if (!timeOut) {
                    for (var nk in normMap) {
                        if (normMap[nk] && (nk.indexOf('OUT') >= 0 || nk.indexOf('EXIT') >= 0 || nk.indexOf('DEP') >= 0 || nk.indexOf('DISP') >= 0) && (nk.indexOf('TIME') >= 0 || nk.indexOf('TM') >= 0)) {
                            timeOut = normMap[nk];
                            break;
                        }
                    }
                }
                if (!dateIn) {
                    for (var nk in normMap) {
                        if (normMap[nk] && (nk.indexOf('IN') >= 0 || nk.indexOf('ENTRY') >= 0 || nk.indexOf('ARR') >= 0) && (nk.indexOf('DATE') >= 0 || nk.indexOf('DT') >= 0)) {
                            dateIn = normMap[nk];
                            break;
                        }
                    }
                }
                if (!timeIn) {
                    for (var nk in normMap) {
                        if (normMap[nk] && (nk.indexOf('IN') >= 0 || nk.indexOf('ENTRY') >= 0 || nk.indexOf('ARR') >= 0) && (nk.indexOf('TIME') >= 0 || nk.indexOf('TM') >= 0)) {
                            timeIn = normMap[nk];
                            break;
                        }
                    }
                }

                return { dateIn: dateIn, timeIn: timeIn, dateOut: dateOut, timeOut: timeOut };
            }

            var groups = {};
            var firstValidDate = '';
            for (var ri = 0; ri < rows.length; ri++) {
                var r = rows[ri];
                var totalChrgStr = String(r['TOTAL CHRG'] || '').trim();
                if (totalChrgStr === 'TOTAL CHRG') continue;
                var netWt = parseFloat(r['NET WEIGHT KG']) || 0;
                if (netWt <= 0) continue;
                var supplier = String(r['SUPPLIER'] || '').trim();
                if (!supplier || ['nan','none','null'].indexOf(supplier.toLowerCase()) >= 0 || /^\d+$/.test(supplier)) supplier = 'CASH PARTY';
                var loggedRate = parseFloat(totalChrgStr) || 0;
                var stdRate = resolveStdRate(loggedRate);
                var concRate = resolveConcRate(supplier, stdRate);
                var material = String(r['MATERIAL'] || '-').trim();
                if (!material || ['nan','none','null'].indexOf(material.toLowerCase()) >= 0) material = '-';
                
                var dt = resolveDatesAndTimes(r);
                var dateIn = dt.dateIn;
                var dateOut = dt.dateOut;
                var timeIn = dt.timeIn;
                var timeOut = dt.timeOut;
                if (!firstValidDate && (dateIn || dateOut)) firstValidDate = dateIn || dateOut;

                var processedRow = {
                    rst: String(r['RST'] || '').trim(),
                    vehicle_no: String(r['VEHICLE NO'] || '').trim(),
                    material: material,
                    date_in: dateIn,
                    time_in: timeIn,
                    date_out: dateOut,
                    time_out: timeOut,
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
            var suppliers = Object.keys(groups).sort();
            if (suppliers.length === 0) throw new Error('No valid supplier records found in CSV.');

            var monthYear = 'Billing Period';
            if (firstValidDate) {
                var parts = firstValidDate.split(/[-\/]/);
                if (parts.length >= 2) {
                    var months = ['Jan','Feb','March','April','May','June','July','August','September','October','November','December'];
                    var monthIdx = parseInt(parts[1], 10) - 1;
                    var year = parts[2] ? (parts[2].length === 2 ? '20' + parts[2] : parts[2]) : new Date().getFullYear();
                    if (monthIdx >= 0 && monthIdx < 12) monthYear = months[monthIdx] + ' ' + year;
                }
            }
            if (monthYear === 'Billing Period') {
                var now = new Date();
                monthYear = now.toLocaleString('default', { month: 'long', year: 'numeric' });
            }
            return { groups: groups, suppliers: suppliers, monthYear: monthYear, firstValidDate: firstValidDate };
        },

        generateFromAnalysis: async function(analysis, onProgress) {
            var groups = analysis.groups, suppliers = analysis.suppliers, monthYear = analysis.monthYear;
            var totalParties = suppliers.length;
            onProgress(5, 100, 'Setting up PDF generation engine…');

            var zip = new JSZip();
            var totalOverallAmount = 0;
            var summaryData = [];

            for (var i = 0; i < totalParties; i++) {
                var partyName = suppliers[i];
                var partyRows = groups[partyName];
                onProgress(10 + Math.floor((i / totalParties) * 55), 100, 'Generating PDF ' + (i + 1) + '/' + totalParties + ': ' + partyName + '…');

                var result = this.buildInvoicePDF(partyName, partyRows, monthYear);
                totalOverallAmount += result.grandTotal;
                summaryData.push({ name: partyName, trips: partyRows.length, total: result.grandTotal });

                if (window.WeighDB && window.WeighDB.payments) {
                    window.WeighDB.payments.saveBillingRecord(monthYear, partyName, result.grandTotal);
                }

                var safeFileName = partyName.replace(/[^a-z0-9 _-]/gi, '_').trim() || 'Invoice';
                zip.file(safeFileName + '.pdf', result.blob);

                // Arrears statement
                if (partyName.toUpperCase() !== 'CASH PARTY' && window.WeighDB && window.WeighDB.payments) {
                    var arrears = window.WeighDB.payments.getPendingArrears(partyName);
                    var previousArrears = arrears - result.grandTotal;
                    if (previousArrears > 0) {
                        onProgress(10 + Math.floor((i / totalParties) * 55) + 2, 100, 'Generating arrears: ' + partyName + '…');
                        var arrearsBlob = this.buildArrearsPDF(partyName, monthYear, previousArrears, result.grandTotal);
                        zip.file('ARREARS_' + safeFileName + '.pdf', arrearsBlob);
                    }
                }
            }

            // Summary PDF
            onProgress(70, 100, 'Generating Monthly Billing Summary…');
            var summaryBlob = this.buildSummaryPDF(summaryData, monthYear, totalOverallAmount);
            zip.file('SUMMARY_ALL_PARTIES_' + monthYear.replace(/\s+/g, '_').toUpperCase() + '.pdf', summaryBlob);

            onProgress(85, 100, 'Packaging offline ZIP file…');
            var zipBlob = await zip.generateAsync({ type: 'blob' });

            var timeStamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
            var zipFileName = 'WeighBill_' + monthYear.replace(/\s+/g, '_') + '_' + timeStamp + '.zip';

            onProgress(96, 100, 'Saving archive to phone permanent memory…');
            var savedRecord = await window.WeighDB.archives.saveArchive({
                filename: zipFileName, totalParties: totalParties,
                totalAmount: totalOverallAmount, monthYear: monthYear, blob: zipBlob
            });

            onProgress(100, 100, 'Done! Downloading ZIP…');
            this.downloadBlob(zipBlob, zipFileName);
            savedRecord.analysisMonthYear = monthYear;
            savedRecord.analysisSummary = summaryData;
            return savedRecord;
        },

        processFile: async function(file, onProgress) {
            onProgress(0, 100, 'Reading file memory (ISO-8859-1 decoding)…');
            var analysis = await this.analyzeCSV(file);
            return await this.generateFromAnalysis(analysis, onProgress);
        },

        downloadBlob: function(blob, filename) {
            if (window.AndroidBridge && window.AndroidBridge.saveBase64File) {
                var reader = new FileReader();
                reader.onloadend = function() {
                    window.AndroidBridge.saveBase64File(reader.result.split(',')[1], filename);
                };
                reader.readAsDataURL(blob);
                return;
            }
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url; a.download = filename;
            document.body.appendChild(a); a.click();
            setTimeout(function() { document.body.removeChild(a); URL.revokeObjectURL(url); }, 500);
        },

        /** Build individual party invoice PDF using jsPDF + autoTable */
        buildInvoicePDF: function(companyName, rows, monthYear) {
            var jsPDF = getJsPDF();
            var doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
            drawHeader(doc, 'Comprehensive Movement Log — ' + monthYear, 'Party / Supplier: ' + companyName);

            var grandTotal = 0;
            var tableBody = [];
            for (var i = 0; i < rows.length; i++) {
                var row = rows[i];
                grandTotal += row.concession_rate;
                tableBody.push([
                    i + 1, row.rst, row.vehicle_no, row.material,
                    row.date_in, row.time_in, row.date_out, row.time_out,
                    row.gross_wt.toLocaleString(), row.tare_wt.toLocaleString(),
                    row.net_wt.toLocaleString(),
                    'Rs.' + row.std_rate, 'Rs.' + row.concession_rate
                ]);
            }

            doc.autoTable({
                startY: 48,
                head: [['S.No', 'RST', 'Vehicle No', 'Material', 'Date In', 'Time In', 'Date Out', 'Time Out', 'Gross(kg)', 'Tare(kg)', 'Net(kg)', 'Std Rate', 'Concession']],
                body: tableBody,
                theme: 'grid',
                headStyles: { fillColor: BRAND.dark, textColor: BRAND.white, fontSize: 7, fontStyle: 'bold', halign: 'center', cellPadding: 2 },
                bodyStyles: { fontSize: 7, cellPadding: 1.5, textColor: BRAND.black },
                columnStyles: {
                    0: { halign: 'center' },
                    1: { halign: 'center' },
                    4: { halign: 'center' },
                    5: { halign: 'center' },
                    6: { halign: 'center' },
                    7: { halign: 'center' },
                    8: { halign: 'right' },
                    9: { halign: 'right' },
                    10: { halign: 'right' },
                    11: { halign: 'center' },
                    12: { halign: 'center', textColor: BRAND.accent, fontStyle: 'bold' }
                },
                alternateRowStyles: { fillColor: [250, 250, 250] },
                margin: { left: 8, right: 8 },
                didDrawPage: function() { drawFooter(doc); }
            });

            // Summary box at bottom
            var finalY = doc.lastAutoTable.finalY + 8;
            var pw = doc.internal.pageSize.getWidth();
            var boxX = pw - 80;
            doc.setFillColor(249, 249, 249);
            doc.rect(boxX, finalY, 70, 10, 'F');
            doc.setDrawColor(200, 200, 200);
            doc.rect(boxX, finalY, 70, 10, 'S');
            doc.setFontSize(9); doc.setFont('helvetica', 'bold');
            doc.setTextColor(BRAND.black[0], BRAND.black[1], BRAND.black[2]);
            doc.text('Total Trips:', boxX + 3, finalY + 7);
            doc.text(String(rows.length), boxX + 67, finalY + 7, { align: 'right' });

            finalY += 10;
            doc.setFillColor(BRAND.accentL[0], BRAND.accentL[1], BRAND.accentL[2]);
            doc.rect(boxX, finalY, 70, 12, 'F');
            doc.setDrawColor(BRAND.accent[0], BRAND.accent[1], BRAND.accent[2]);
            doc.rect(boxX, finalY, 70, 12, 'S');
            doc.setFontSize(11); doc.setFont('helvetica', 'bold');
            doc.setTextColor(BRAND.accent[0], BRAND.accent[1], BRAND.accent[2]);
            doc.text('Grand Total:', boxX + 3, finalY + 8);
            doc.text('Rs. ' + grandTotal.toLocaleString() + '/-', boxX + 67, finalY + 8, { align: 'right' });

            var blob = doc.output('blob');
            return { blob: blob, grandTotal: grandTotal };
        },

        /** Build Monthly Billing Summary PDF */
        buildSummaryPDF: function(summaryData, monthYear, grandTotal) {
            var jsPDF = getJsPDF();
            var doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
            drawHeader(doc, 'MONTHLY BILLING SUMMARY — ' + monthYear.toUpperCase(), null);

            var tableBody = [];
            var totalTrips = 0;
            for (var i = 0; i < summaryData.length; i++) {
                var p = summaryData[i];
                totalTrips += p.trips;
                tableBody.push([i + 1, p.name, p.trips, 'Rs. ' + p.total.toLocaleString() + '/-']);
            }

            doc.autoTable({
                startY: 48,
                head: [['#', 'Party / Supplier', 'Total Trips', 'Total Amount (Rs.)']],
                body: tableBody,
                foot: [['', 'GRAND TOTAL', totalTrips + ' trips', 'Rs. ' + grandTotal.toLocaleString() + '/-']],
                theme: 'grid',
                headStyles: { fillColor: [245, 245, 245], textColor: BRAND.accent, fontSize: 9, fontStyle: 'bold', cellPadding: 3 },
                bodyStyles: { fontSize: 9, cellPadding: 3, textColor: BRAND.black },
                footStyles: { fillColor: BRAND.accentL, textColor: BRAND.accent, fontSize: 10, fontStyle: 'bold', cellPadding: 4 },
                columnStyles: {
                    0: { halign: 'center', cellWidth: 12 },
                    1: { cellWidth: 80 },
                    2: { halign: 'center', cellWidth: 30 },
                    3: { halign: 'right', cellWidth: 45 }
                },
                alternateRowStyles: { fillColor: [252, 252, 252] },
                margin: { left: 15, right: 15 },
                didDrawPage: function() { drawFooter(doc); }
            });

            return doc.output('blob');
        },

        /** Build Arrears Statement PDF */
        buildArrearsPDF: function(partyName, currentMonth, previousArrears, currentMonthBilled) {
            var jsPDF = getJsPDF();
            var doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
            drawHeader(doc, 'ARREARS STATEMENT', 'Party: ' + partyName + ' | Current Period: ' + currentMonth);

            var historyBody = [];
            if (window.WeighDB && window.WeighDB.payments) {
                var history = window.WeighDB.payments.getPartyLedger(partyName);
                for (var i = 0; i < history.length; i++) {
                    var entry = history[i];
                    historyBody.push([entry.monthYear, 'Rs. ' + entry.billed.toLocaleString(), 'Rs. ' + entry.totalPaid.toLocaleString(), 'Rs. ' + entry.pending.toLocaleString()]);
                }
            }

            if (historyBody.length > 0) {
                doc.autoTable({
                    startY: 48,
                    head: [['Month', 'Billed', 'Paid', 'Pending']],
                    body: historyBody,
                    theme: 'grid',
                    headStyles: { fillColor: [245, 245, 245], textColor: BRAND.accent, fontSize: 9, fontStyle: 'bold', cellPadding: 3 },
                    bodyStyles: { fontSize: 9, cellPadding: 3, textColor: BRAND.black },
                    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right', fontStyle: 'bold' } },
                    margin: { left: 15, right: 15 }
                });
            }

            // Summary box
            var netPayable = previousArrears + currentMonthBilled;
            var startY = (historyBody.length > 0 ? doc.lastAutoTable.finalY : 48) + 15;
            var pw = doc.internal.pageSize.getWidth();
            var boxX = pw - 105;
            var bw = 90;

            // Previous arrears row
            doc.setFillColor(BRAND.accentL[0], BRAND.accentL[1], BRAND.accentL[2]);
            doc.rect(boxX, startY, bw, 10, 'FD');
            doc.setFontSize(9); doc.setFont('helvetica', 'bold');
            doc.setTextColor(BRAND.black[0], BRAND.black[1], BRAND.black[2]);
            doc.text('Previous Arrears:', boxX + 3, startY + 7);
            doc.setTextColor(BRAND.accent[0], BRAND.accent[1], BRAND.accent[2]);
            doc.text('Rs. ' + previousArrears.toLocaleString() + '/-', boxX + bw - 3, startY + 7, { align: 'right' });

            // Current month row
            startY += 10;
            doc.setFillColor(255, 255, 255);
            doc.rect(boxX, startY, bw, 10, 'FD');
            doc.setTextColor(BRAND.black[0], BRAND.black[1], BRAND.black[2]);
            doc.text('Current (' + currentMonth + '):', boxX + 3, startY + 7);
            doc.text('Rs. ' + currentMonthBilled.toLocaleString() + '/-', boxX + bw - 3, startY + 7, { align: 'right' });

            // Net payable row
            startY += 10;
            doc.setFillColor(BRAND.accent[0], BRAND.accent[1], BRAND.accent[2]);
            doc.rect(boxX, startY, bw, 12, 'F');
            doc.setTextColor(255, 255, 255);
            doc.setFontSize(11); doc.setFont('helvetica', 'bold');
            doc.text('NET PAYABLE:', boxX + 3, startY + 8);
            doc.text('Rs. ' + netPayable.toLocaleString() + '/-', boxX + bw - 3, startY + 8, { align: 'right' });

            drawFooter(doc);
            return doc.output('blob');
        }
    };

    window.WeighEngine = BillingEngine;
})(window);
