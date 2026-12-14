#!/usr/bin/env node
// Builds the Link Development–branded Excel log for a UI comment sweep.
// Usage: node build_log.js <findings.json> <output.xlsx>
// See SKILL.md (Step 5) for the findings JSON format.

const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');

const NAVY = 'FF1B3D72';
const GOLD = 'FFC9A84C';
const WHITE = 'FFFFFFFF';

const STATUSES = ['Issue Found', 'No Issue', 'Not Applicable', 'Could Not Check'];
const STATUS_FILL = {
  'Issue Found': 'FFFFD7D7',
  'No Issue': 'FFDFF2DF',
  'Not Applicable': 'FFEDEDED',
  'Could Not Check': 'FFFFEACC',
};
const SEVERITY_FILL = {
  Critical: 'FFFFD7D7', High: 'FFFFD7D7', 'عالية': 'FFFFD7D7',
  Major: 'FFFFEACC', Medium: 'FFFFEACC', 'متوسطة': 'FFFFEACC',
  Minor: 'FFFFFACC', Low: 'FFFFFACC', 'منخفضة': 'FFFFFACC',
};

function fill(argb) {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}
const thin = { style: 'thin', color: { argb: 'FFBFBFBF' } };
const border = { top: thin, left: thin, bottom: thin, right: thin };

function styleHeader(row) {
  row.eachCell((c) => {
    c.font = { bold: true, color: { argb: WHITE } };
    c.fill = fill(NAVY);
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = { ...border, bottom: { style: 'medium', color: { argb: GOLD } } };
  });
  row.height = 24;
}

function main() {
  const [, , inPath, outPath] = process.argv;
  if (!inPath || !outPath) {
    console.error('Usage: node build_log.js <findings.json> <output.xlsx>');
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const results = data.results || [];
  const forms = data.forms || [];

  const bad = results.filter((r) => !STATUSES.includes(r.status));
  if (bad.length) {
    console.error(`Invalid status in ${bad.length} row(s): ${[...new Set(bad.map((r) => r.status))].join(', ')}`);
    console.error(`Allowed: ${STATUSES.join(', ')}`);
    process.exit(1);
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = data.checked_by || 'portal-ui-comment-sweep';

  // ---- Summary ----
  const sum = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  sum.columns = [{ width: 28 }, { width: 18 }, { width: 18 }, { width: 18 }];
  const title = sum.addRow(['UI Comment Sweep – Summary']);
  sum.mergeCells(title.number, 1, title.number, 4);
  title.getCell(1).font = { bold: true, size: 16, color: { argb: NAVY } };
  title.getCell(1).border = { bottom: { style: 'medium', color: { argb: GOLD } } };
  sum.addRow([]);

  const fmtDur = (ms) => {
    if (!(ms >= 0)) return '';
    const m = Math.round(ms / 60000);
    return `${Math.floor(m / 60)} h ${m % 60} min`;
  };
  const started = data.started_at ? new Date(data.started_at) : null;
  const finished = data.finished_at ? new Date(data.finished_at) : null;
  const pausedMs = (data.pauses || []).reduce((acc, p) => acc + (new Date(p.to) - new Date(p.from) || 0), 0);
  const elapsedMs = started && finished ? finished - started : NaN;
  const meta = [
    ['Portal', data.portal],
    ['Scope', data.scope],
    ['Service', data.service],
    ['Draft request', data.draft_request_id],
    ['Started', data.started_at],
    ['Finished', data.finished_at],
    ['Cycle time (elapsed)', fmtDur(elapsedMs)],
    ['Paused (tokens / waiting)', pausedMs ? fmtDur(pausedMs) : ''],
    ['Active testing time', pausedMs ? fmtDur(elapsedMs - pausedMs) : ''],
    ['Comment ID', data.comment_id],
    ['Comment', data.comment],
    ['Severity', data.severity],
    ['Originally found on', data.original_location],
    ['Rule checked', data.rule],
    ['Checked by', data.checked_by],
    ['Date', data.date],
  ];
  for (const [k, v] of meta) {
    if (v === undefined || v === null || v === '') continue;
    const r = sum.addRow([k, v]);
    sum.mergeCells(r.number, 2, r.number, 4);
    r.getCell(1).font = { bold: true, color: { argb: NAVY } };
    r.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    r.getCell(1).alignment = { vertical: 'top' };
    if (k === 'Severity' && SEVERITY_FILL[v]) r.getCell(2).fill = fill(SEVERITY_FILL[v]);
  }
  sum.addRow([]);

  const hdr = sum.addRow(['Status', 'EN', 'AR', 'Total']);
  styleHeader(hdr);
  for (const s of STATUSES) {
    const en = results.filter((r) => r.status === s && String(r.language).toUpperCase() === 'EN').length;
    const ar = results.filter((r) => r.status === s && String(r.language).toUpperCase() === 'AR').length;
    const tot = results.filter((r) => r.status === s).length;
    const row = sum.addRow([s, en, ar, tot]);
    row.getCell(1).fill = fill(STATUS_FILL[s]);
    row.eachCell((c, i) => {
      c.border = border;
      if (i > 1) c.alignment = { horizontal: 'center' };
    });
  }
  const formsWithIssue = new Set(results.filter((r) => r.status === 'Issue Found').map((r) => r.form));
  sum.addRow([]);
  const fr = sum.addRow(['Forms in inventory', forms.length || new Set(results.map((r) => r.form)).size]);
  fr.getCell(1).font = { bold: true, color: { argb: NAVY } };
  const fi = sum.addRow(['Forms with issue', formsWithIssue.size]);
  fi.getCell(1).font = { bold: true, color: { argb: NAVY } };

  // ---- Results ----
  const res = wb.addWorksheet('Results', { views: [{ state: 'frozen', ySplit: 1 }] });
  res.columns = [
    { header: '#', key: 'n', width: 5 },
    { header: 'Form', key: 'form', width: 30 },
    { header: 'Path / URL', key: 'path', width: 28 },
    { header: 'Language', key: 'language', width: 10 },
    { header: 'Field / Element', key: 'element', width: 26 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'Severity', key: 'severity', width: 11 },
    { header: 'Observation', key: 'observation', width: 50 },
    { header: 'Test Data', key: 'test_data', width: 18 },
    { header: 'Screenshot', key: 'screenshot', width: 26 },
  ];
  styleHeader(res.getRow(1));
  results.forEach((r, i) => {
    const sev = r.status === 'Issue Found' ? r.severity || data.severity || '' : '';
    const row = res.addRow({
      n: i + 1,
      form: r.form,
      path: r.path || '',
      language: String(r.language || '').toUpperCase(),
      element: r.element || '',
      status: r.status,
      severity: sev,
      observation: r.observation || '',
      test_data: r.test_data || '',
      screenshot: '',
    });
    if (r.screenshot) {
      const cell = row.getCell('screenshot');
      cell.value = { text: path.basename(r.screenshot), hyperlink: r.screenshot.replace(/\\/g, '/') };
      cell.font = { color: { argb: 'FF0563C1' }, underline: true };
    }
    row.eachCell({ includeEmpty: true }, (c) => {
      c.border = border;
      c.alignment = { vertical: 'top', wrapText: true };
    });
    row.getCell('status').fill = fill(STATUS_FILL[r.status]);
    if (SEVERITY_FILL[sev]) row.getCell('severity').fill = fill(SEVERITY_FILL[sev]);
    if (row.getCell('language').value === 'AR') {
      for (const k of ['element', 'observation']) {
        if (/[؀-ۿ]/.test(String(row.getCell(k).value))) {
          row.getCell(k).alignment = { vertical: 'top', wrapText: true, horizontal: 'right', readingOrder: 'rtl' };
        }
      }
    }
  });
  res.autoFilter = { from: 'A1', to: 'J1' };
  res.dataValidations.add(`F2:F${Math.max(results.length + 1, 2)}`, {
    type: 'list',
    allowBlank: false,
    formulae: [`"${STATUSES.join(',')}"`],
  });

  // ---- Forms Inventory ----
  const inv = wb.addWorksheet('Forms Inventory', { views: [{ state: 'frozen', ySplit: 1 }] });
  inv.columns = [
    { header: '#', key: 'n', width: 5 },
    { header: 'Form (EN)', key: 'en', width: 32 },
    { header: 'Form (AR)', key: 'ar', width: 32 },
    { header: 'Path / URL', key: 'path', width: 34 },
    { header: 'Steps', key: 'steps', width: 8 },
    { header: 'Result', key: 'result', width: 16 },
  ];
  styleHeader(inv.getRow(1));
  const invForms = forms.length
    ? forms
    : [...new Map(results.map((r) => [r.form, { name_en: r.form, path: r.path }])).values()];
  invForms.forEach((f, i) => {
    const rows = results.filter((r) => r.form === f.name_en);
    let result = 'Not Checked';
    for (const s of ['Issue Found', 'Could Not Check', 'No Issue', 'Not Applicable']) {
      if (rows.some((r) => r.status === s)) { result = s; break; }
    }
    const row = inv.addRow({ n: i + 1, en: f.name_en, ar: f.name_ar || '', path: f.path || '', steps: f.steps || '', result });
    row.eachCell({ includeEmpty: true }, (c) => { c.border = border; c.alignment = { vertical: 'top', wrapText: true }; });
    row.getCell('ar').alignment = { horizontal: 'right', readingOrder: 'rtl', vertical: 'top', wrapText: true };
    if (STATUS_FILL[result]) row.getCell('result').fill = fill(STATUS_FILL[result]);
  });

  // ---- Screenshots: embed every image in <findings dir>/screenshots, linked or not ----
  const shotDir = path.join(path.dirname(path.resolve(inPath)), 'screenshots');
  const shots = fs.existsSync(shotDir)
    ? fs.readdirSync(shotDir).filter((f) => /\.(png|jpe?g)$/i.test(f)).sort()
    : [];
  if (shots.length) {
    const ss = wb.addWorksheet('Screenshots', { views: [{ showGridLines: false }] });
    ss.columns = [{ width: 140 }];
    const pngSize = (buf) => (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG'
      ? { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) } : { w: 1280, h: 720 });
    const MAX_W = 900; // px shown in the sheet
    let row = 1;
    const t = ss.getCell(row, 1);
    t.value = `Screenshots (${shots.length}) – all images in the run's screenshots folder`;
    t.font = { bold: true, size: 14, color: { argb: NAVY } };
    t.border = { bottom: { style: 'medium', color: { argb: GOLD } } };
    row += 2;
    shots.forEach((f, idx) => {
      const refs = results
        .map((r, i) => (r.screenshot && path.basename(r.screenshot) === f ? `#${i + 1} ${r.form} – ${r.element}` : null))
        .filter(Boolean);
      const head = ss.getCell(row, 1);
      head.value = { text: `${idx + 1}. ${f}`, hyperlink: `screenshots/${f}` };
      head.font = { bold: true, color: { argb: NAVY }, underline: true };
      row += 1;
      const sub = ss.getCell(row, 1);
      sub.value = refs.length ? `Results rows: ${refs.join(' | ')}` : 'Not linked to a Results row (supporting evidence)';
      sub.font = { italic: true, color: { argb: 'FF595959' } };
      sub.alignment = { wrapText: true };
      row += 1;
      const buf = fs.readFileSync(path.join(shotDir, f));
      const { w, h } = pngSize(buf);
      const scale = Math.min(1, MAX_W / w);
      const dw = Math.round(w * scale), dh = Math.round(h * scale);
      const imgId = wb.addImage({ buffer: buf, extension: /\.png$/i.test(f) ? 'png' : 'jpeg' });
      ss.addImage(imgId, { tl: { col: 0, row: row - 1 }, ext: { width: dw, height: dh } });
      row += Math.ceil(dh / 20) + 2; // default row height ≈ 20 px
    });
  }

  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  return wb.xlsx.writeFile(outPath).then(() => {
    if (shots.length) console.log(`Embedded ${shots.length} screenshot(s) in the Screenshots sheet.`);
    console.log(`Wrote ${outPath} — ${results.length} result rows, ${invForms.length} forms, ${formsWithIssue.size} with issue.`);
    if (started && finished) console.log(`Cycle time: ${fmtDur(elapsedMs)}${pausedMs ? ` (paused ${fmtDur(pausedMs)}, active ${fmtDur(elapsedMs - pausedMs)})` : ''}`);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
