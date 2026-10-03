"""Weighbridge Billing Application — Flask Backend."""

import io
import re
import zipfile
from datetime import datetime

import pandas as pd
from flask import (
    Flask, render_template, request, jsonify, send_file
)
from weasyprint import HTML

from models import db, StandardCharge, Company, Concession

# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------

app = Flask(__name__)
app.config['SQLALCHEMY_DATABASE_URI'] = 'sqlite:///weighbridge.db'
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = False
app.config['MAX_CONTENT_LENGTH'] = 16 * 1024 * 1024  # 16 MB upload limit

db.init_app(app)

with app.app_context():
    db.create_all()
    # Pre-seed default standard charge tiers if empty
    if StandardCharge.query.count() == 0:
        db.session.add_all([
            StandardCharge(max_logged_rate=125, standard_rate=100),
            StandardCharge(max_logged_rate=200, standard_rate=150),
            StandardCharge(max_logged_rate=99999, standard_rate=250),
        ])
        db.session.commit()

# ---------------------------------------------------------------------------
# Page routes
# ---------------------------------------------------------------------------


@app.route('/')
def upload_page():
    """Render the CSV upload page."""
    return render_template('upload.html')


@app.route('/settings')
def settings_page():
    """Render the settings / configuration dashboard."""
    return render_template('settings.html')


# ---------------------------------------------------------------------------
# PWA manifest & service worker
# ---------------------------------------------------------------------------


@app.route('/manifest.json')
def manifest():
    return jsonify({
        "name": "Radhaswami Computerised Weighbridge",
        "short_name": "WeighBill",
        "start_url": "/",
        "display": "standalone",
        "background_color": "#0f0e17",
        "theme_color": "#6c63ff",
        "icons": [
            {
                "src": "/static/icon-192.png",
                "sizes": "192x192",
                "type": "image/png"
            },
            {
                "src": "/static/icon-512.png",
                "sizes": "512x512",
                "type": "image/png"
            }
        ]
    })


# ---------------------------------------------------------------------------
# Standard Charges CRUD API
# ---------------------------------------------------------------------------


@app.route('/api/charges', methods=['GET'])
def get_charges():
    charges = StandardCharge.query.order_by(
        StandardCharge.max_logged_rate
    ).all()
    return jsonify([c.to_dict() for c in charges])


@app.route('/api/charges', methods=['POST'])
def add_charge():
    data = request.get_json()
    charge = StandardCharge(
        max_logged_rate=float(data['max_logged_rate']),
        standard_rate=float(data['standard_rate']),
    )
    db.session.add(charge)
    db.session.commit()
    return jsonify(charge.to_dict()), 201


@app.route('/api/charges/<int:charge_id>', methods=['PUT'])
def update_charge(charge_id):
    charge = StandardCharge.query.get_or_404(charge_id)
    data = request.get_json()
    charge.max_logged_rate = float(data['max_logged_rate'])
    charge.standard_rate = float(data['standard_rate'])
    db.session.commit()
    return jsonify(charge.to_dict())


@app.route('/api/charges/<int:charge_id>', methods=['DELETE'])
def delete_charge(charge_id):
    charge = StandardCharge.query.get_or_404(charge_id)
    db.session.delete(charge)
    db.session.commit()
    return '', 204


# ---------------------------------------------------------------------------
# Companies CRUD API
# ---------------------------------------------------------------------------


@app.route('/api/companies', methods=['GET'])
def get_companies():
    companies = Company.query.order_by(Company.name).all()
    return jsonify([c.to_dict() for c in companies])


@app.route('/api/companies', methods=['POST'])
def add_company():
    data = request.get_json()
    company = Company(name=data['name'].strip())
    for conc in data.get('concessions', []):
        company.concessions.append(Concession(
            standard_rate=float(conc['standard_rate']),
            concession_rate=float(conc['concession_rate']),
        ))
    db.session.add(company)
    db.session.commit()
    return jsonify(company.to_dict()), 201


@app.route('/api/companies/<int:company_id>', methods=['PUT'])
def update_company(company_id):
    company = Company.query.get_or_404(company_id)
    data = request.get_json()
    company.name = data['name'].strip()

    # Replace concessions
    Concession.query.filter_by(company_id=company.id).delete()
    for conc in data.get('concessions', []):
        company.concessions.append(Concession(
            standard_rate=float(conc['standard_rate']),
            concession_rate=float(conc['concession_rate']),
        ))
    db.session.commit()
    return jsonify(company.to_dict())


@app.route('/api/companies/<int:company_id>', methods=['DELETE'])
def delete_company(company_id):
    company = Company.query.get_or_404(company_id)
    db.session.delete(company)
    db.session.commit()
    return '', 204


# ---------------------------------------------------------------------------
# CSV Processing helpers
# ---------------------------------------------------------------------------


def resolve_standard_rate(logged_rate):
    """Look up the corrected standard rate from global tiers."""
    tiers = StandardCharge.query.order_by(
        StandardCharge.max_logged_rate
    ).all()
    if not tiers:
        return logged_rate

    for tier in tiers:
        if logged_rate <= tier.max_logged_rate:
            return tier.standard_rate
    return tiers[-1].standard_rate


def resolve_concession_rate(company_name, standard_rate):
    """Look up company-specific concession rate for a given standard rate."""
    company = Company.query.filter(
        db.func.lower(Company.name) == company_name.lower()
    ).first()
    if not company:
        return standard_rate  # no concession configured

    for conc in company.concessions:
        if conc.standard_rate == standard_rate:
            return conc.concession_rate
    return standard_rate  # no matching concession for this slab


# ---------------------------------------------------------------------------
# PDF generation — matching RADHASWAMI COMPUTERISED WEIGHBRIDGE style
# ---------------------------------------------------------------------------


def build_pdf_html(company_name, rows, month_year):
    """Return HTML string matching the reference DJ MALI PDF layout."""
    table_rows = ''
    grand_total = 0.0

    for idx, row in enumerate(rows, 1):
        conc = row['concession_rate']
        grand_total += conc
        table_rows += f"""
        <tr>
            <td class="center">{idx}</td>
            <td class="center">{row['rst']}</td>
            <td>{row['vehicle_no']}</td>
            <td class="center">{row['material']}</td>
            <td class="center">{row['date_in']}</td>
            <td class="center">{row['time_in']}</td>
            <td class="center">{row['date_out']}</td>
            <td class="center">{row['time_out']}</td>
            <td class="right">{row['gross_wt']:,.0f}</td>
            <td class="right">{row['tare_wt']:,.0f}</td>
            <td class="right">{row['net_wt']:,.0f}</td>
            <td class="center">Rs. {row['logged_rate']:,.0f}</td>
            <td class="center">Rs. {row['std_rate']:,.0f}</td>
            <td class="center conc"><strong>Rs. {conc:,.0f}</strong></td>
        </tr>"""

    total_trips = len(rows)

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
    @page {{
        size: A4 landscape;
        margin: 10mm 12mm;
    }}
    * {{ margin: 0; padding: 0; box-sizing: border-box; }}
    body {{
        font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
        font-size: 9px;
        color: #333;
    }}

    /* ── Header banner ── */
    .header-banner {{
        background: linear-gradient(135deg, #2e7d32, #1b5e20);
        color: #fff;
        text-align: center;
        padding: 14px 20px 10px;
        border-radius: 0;
    }}
    .header-banner h1 {{
        font-size: 18px;
        font-weight: 800;
        letter-spacing: 1.5px;
        text-transform: uppercase;
        margin-bottom: 3px;
    }}
    .header-banner .address {{
        font-size: 8.5px;
        opacity: 0.9;
        line-height: 1.4;
    }}

    /* ── Party info ── */
    .party-info {{
        margin: 14px 0 10px;
        padding-left: 8px;
        border-left: 4px solid #2e7d32;
    }}
    .party-info h2 {{
        font-size: 14px;
        color: #2e7d32;
        font-weight: 700;
        margin-bottom: 2px;
    }}
    .party-info p {{
        font-size: 10px;
        color: #555;
        font-weight: 600;
    }}

    /* ── Table ── */
    table {{
        width: 100%;
        border-collapse: collapse;
        margin-top: 8px;
    }}
    th {{
        background: #37474f;
        color: #fff;
        padding: 6px 4px;
        font-size: 7.5px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.3px;
        text-align: center;
        white-space: nowrap;
        border: 1px solid #263238;
    }}
    td {{
        padding: 4px 4px;
        font-size: 8.5px;
        border: 1px solid #cfd8dc;
        white-space: nowrap;
    }}
    tr:nth-child(even) td {{
        background: #f5f5f5;
    }}
    tr:hover td {{
        background: #e8f5e9;
    }}
    .center {{ text-align: center; }}
    .right {{ text-align: right; }}
    .conc {{ color: #1b5e20; }}

    /* ── Summary box ── */
    .summary {{
        margin-top: 20px;
        float: right;
        border: 1px solid #ccc;
        border-collapse: collapse;
    }}
    .summary td {{
        padding: 6px 18px;
        font-size: 11px;
        border: 1px solid #ccc;
    }}
    .summary .label {{
        font-weight: 700;
        color: #333;
    }}
    .summary .grand {{
        font-weight: 800;
        color: #2e7d32;
        font-size: 13px;
    }}

    /* ── Footer ── */
    .footer {{
        clear: both;
        margin-top: 40px;
        font-size: 8px;
        color: #888;
        display: flex;
        justify-content: space-between;
    }}
</style>
</head>
<body>
    <div class="header-banner">
        <h1>Radhaswami Computerised Weighbridge</h1>
        <div class="address">
            8/A, Navdurga Estate, Opp. Forge &amp; Blower, B/h. Water Tank,
            Naroda Road, Ahmedabad-380 025 | Ph: 22201695 | Mob: 9099601067
        </div>
    </div>

    <div class="party-info">
        <h2>Comprehensive Movement Log - {month_year}</h2>
        <p>Party / Supplier: {company_name}</p>
    </div>

    <table>
        <thead>
            <tr>
                <th>S.No</th>
                <th>RST</th>
                <th>Vehicle No</th>
                <th>Material</th>
                <th>Date In</th>
                <th>Time In</th>
                <th>Date Out</th>
                <th>Time Out</th>
                <th>Gross(kg)</th>
                <th>Tare(kg)</th>
                <th>Net(kg)</th>
                <th>Logged Rate</th>
                <th>Std Rate</th>
                <th>Concession</th>
            </tr>
        </thead>
        <tbody>
            {table_rows}
        </tbody>
    </table>

    <table class="summary">
        <tr>
            <td class="label">Total Trips:</td>
            <td class="right">{total_trips}</td>
        </tr>
        <tr>
            <td class="label grand">Grand Total:</td>
            <td class="right grand">Rs. {grand_total:,.0f}/-</td>
        </tr>
    </table>

    <div class="footer">
        <span>Subject to Ahmedabad Jurisdiction</span>
        <span>Operator's Signature: ___________________</span>
    </div>
</body>
</html>"""
    return html


# ---------------------------------------------------------------------------
# Upload & Process endpoint
# ---------------------------------------------------------------------------


@app.route('/api/process', methods=['POST'])
def process_csv():
    """Accept CSV upload, process billing, return ZIP of PDFs."""
    if 'file' not in request.files:
        return jsonify({'error': 'No file uploaded'}), 400

    file = request.files['file']
    if not file.filename.lower().endswith('.csv'):
        return jsonify({'error': 'Only .csv files are accepted'}), 400

    # Try multiple encodings — weighbridge software exports latin-1
    raw_bytes = file.read()
    df = None
    for encoding in ('utf-8', 'latin-1', 'cp1252', 'iso-8859-1'):
        try:
            df = pd.read_csv(io.BytesIO(raw_bytes), encoding=encoding)
            break
        except (UnicodeDecodeError, Exception):
            continue
    if df is None:
        return jsonify({
            'error': 'Failed to parse CSV with any known encoding'
        }), 400

    # Normalise column names (strip whitespace, uppercase)
    df.columns = [c.strip().upper() for c in df.columns]

    # ── Remove duplicate header rows (typo rows) ──
    if 'TOTAL CHRG' in df.columns:
        df = df[df['TOTAL CHRG'] != 'TOTAL CHRG'].copy()

    # ── Validate required columns ──
    required = {'SUPPLIER', 'TOTAL CHRG', 'NET WEIGHT KG'}
    missing = required - set(df.columns)
    if missing:
        return jsonify({
            'error': f'Missing required columns: {", ".join(missing)}'
        }), 400

    # ── Clean data ──
    for col in ['SUPPLIER', 'MATERIAL', 'VEHICLE NO', 'RST']:
        if col in df.columns:
            df[col] = df[col].astype(str).str.strip()

    # Blank / empty supplier → CASH PARTY
    df['SUPPLIER'] = df['SUPPLIER'].replace(
        ['', 'nan', 'None', 'NaN'], 'CASH PARTY'
    )
    df.loc[df['SUPPLIER'].isna(), 'SUPPLIER'] = 'CASH PARTY'

    # Purely numeric supplier names are misplaced rate values
    numeric_supplier = df['SUPPLIER'].str.match(r'^\d+$', na=False)
    df.loc[numeric_supplier, 'SUPPLIER'] = 'CASH PARTY'

    # Ensure numeric for weight/rate columns
    df['TOTAL CHRG'] = pd.to_numeric(
        df['TOTAL CHRG'], errors='coerce'
    ).fillna(0)
    df['NET WEIGHT KG'] = pd.to_numeric(
        df['NET WEIGHT KG'], errors='coerce'
    ).fillna(0)

    for wt_col in ['GROSS WEIGHT KG', 'TARE WEIGHT KG']:
        if wt_col in df.columns:
            df[wt_col] = pd.to_numeric(
                df[wt_col], errors='coerce'
            ).fillna(0)

    def resolve_dates_and_times(record):
        norm_map = {}
        for k, v in record.items():
            if pd.isna(v):
                val = ''
            else:
                val = str(v).strip()
                if val.lower() in ('nan', 'none', 'null', 'nat'):
                    val = ''
            norm_key = re.sub(r'[^A-Z0-9]', '', str(k).upper())
            norm_map[norm_key] = val

        def find_val(keys):
            for key in keys:
                if norm_map.get(key):
                    return norm_map[key]
            return ''

        has_date2 = bool(norm_map.get('DATE2'))
        has_time2 = bool(norm_map.get('TIME2'))

        date_in_keys = (
            ['DATEIN', 'INDATE', 'ENTRYDATE', 'ENTRYDT', 'INDT', 'DATE1', 'DATE', 'DATE0']
            if has_date2
            else ['DATEIN', 'INDATE', 'ENTRYDATE', 'ENTRYDT', 'INDT', 'DATE', 'DATE0']
        )
        date_in = find_val(date_in_keys)

        date_out_keys = (
            ['DATEOUT', 'OUTDATE', 'EXITDATE', 'EXITDT', 'OUTDT', 'DATE2', 'DATE1']
            if has_date2
            else ['DATEOUT', 'OUTDATE', 'EXITDATE', 'EXITDT', 'OUTDT', 'DATE1', 'DATE2', 'DATE3']
        )
        date_out = find_val(date_out_keys)

        time_in_keys = (
            ['TIMEIN', 'INTIME', 'ENTRYTIME', 'ENTRYTM', 'INTM', 'TIME1', 'TIME', 'TIME0']
            if has_time2
            else ['TIMEIN', 'INTIME', 'ENTRYTIME', 'ENTRYTM', 'INTM', 'TIME', 'TIME0']
        )
        time_in = find_val(time_in_keys)

        time_out_keys = (
            ['TIMEOUT', 'OUTTIME', 'EXITTIME', 'EXITTM', 'OUTTM', 'TIME2', 'TIME1']
            if has_time2
            else ['TIMEOUT', 'OUTTIME', 'EXITTIME', 'EXITTM', 'OUTTM', 'TIME1', 'TIME2', 'TIME3']
        )
        time_out = find_val(time_out_keys)

        # Fallback: search for keys containing OUT/EXIT/DEP/DISP and DATE/TIME
        if not date_out:
            for nk, val in norm_map.items():
                if val and any(x in nk for x in ('OUT', 'EXIT', 'DEP', 'DISP')) and any(x in nk for x in ('DATE', 'DT')):
                    date_out = val
                    break

        if not time_out:
            for nk, val in norm_map.items():
                if val and any(x in nk for x in ('OUT', 'EXIT', 'DEP', 'DISP')) and any(x in nk for x in ('TIME', 'TM')):
                    time_out = val
                    break

        if not date_in:
            for nk, val in norm_map.items():
                if val and any(x in nk for x in ('IN', 'ENTRY', 'ARR')) and any(x in nk for x in ('DATE', 'DT')):
                    date_in = val
                    break

        if not time_in:
            for nk, val in norm_map.items():
                if val and any(x in nk for x in ('IN', 'ENTRY', 'ARR')) and any(x in nk for x in ('TIME', 'TM')):
                    time_in = val
                    break

        return date_in, time_in, date_out, time_out

    # Optional columns with defaults
    for col in ['RST', 'VEHICLE NO', 'MATERIAL',
                'GROSS WEIGHT KG', 'TARE WEIGHT KG']:
        if col not in df.columns:
            df[col] = ''

    # Drop rows with zero net weight (empty/junk rows)
    df = df[df['NET WEIGHT KG'] > 0].copy()

    # Derive month/year from first valid date
    month_year = datetime.now().strftime('%B %Y')
    first_date = ''
    for _, record in df.iterrows():
        d_in, _, d_out, _ = resolve_dates_and_times(record)
        if d_in:
            first_date = d_in
            break
        elif d_out and not first_date:
            first_date = d_out
    if first_date:
        try:
            parsed = pd.to_datetime(str(first_date), dayfirst=True)
            month_year = parsed.strftime('%B %Y')
        except Exception:
            pass

    # ── Generate PDFs per supplier ──
    zip_buffer = io.BytesIO()
    company_count = 0

    with zipfile.ZipFile(zip_buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
        for supplier, group in df.groupby('SUPPLIER'):
            company_name = str(supplier).strip()
            if not company_name or company_name in ('nan', 'None'):
                company_name = 'CASH PARTY'

            rows = []
            for _, record in group.iterrows():
                logged_rate = float(record['TOTAL CHRG'])
                std_rate = resolve_standard_rate(logged_rate)
                conc_rate = resolve_concession_rate(
                    company_name, std_rate
                )

                material = str(record.get('MATERIAL', '-'))
                if material in ('', 'nan', 'None', 'NaN'):
                    material = '-'

                d_in, t_in, d_out, t_out = resolve_dates_and_times(record)

                rows.append({
                    'rst': str(record.get('RST', '')),
                    'vehicle_no': str(record.get('VEHICLE NO', '')),
                    'material': material,
                    'date_in': d_in,
                    'time_in': t_in,
                    'date_out': d_out,
                    'time_out': t_out,
                    'gross_wt': float(record.get(
                        'GROSS WEIGHT KG', 0) or 0),
                    'tare_wt': float(record.get(
                        'TARE WEIGHT KG', 0) or 0),
                    'net_wt': float(record['NET WEIGHT KG']),
                    'logged_rate': logged_rate,
                    'std_rate': std_rate,
                    'concession_rate': conc_rate,
                })

            html_content = build_pdf_html(
                company_name, rows, month_year
            )
            pdf_bytes = HTML(string=html_content).write_pdf()
            safe_name = "".join(
                c if c.isalnum() or c in (' ', '-', '_') else '_'
                for c in company_name
            ).strip()
            zf.writestr(f'{safe_name}.pdf', pdf_bytes)
            company_count += 1

    if company_count == 0:
        return jsonify({
            'error': 'No supplier data found in the CSV'
        }), 400

    zip_buffer.seek(0)
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    return send_file(
        zip_buffer,
        mimetype='application/zip',
        as_attachment=True,
        download_name=f'billing_{timestamp}.zip',
    )


# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------

if __name__ == '__main__':
    app.run(debug=True, port=5000)
