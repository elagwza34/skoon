import { strToU8, zipSync } from 'fflate'
import type { InvoiceReport } from './invoice-report'
import {
  analysisHeaders,
  analysisRows,
  dateText,
  explanation,
  filterText,
  invoiceCells,
  invoiceTable,
  missing,
  methods,
} from './invoice-report-tables'

const escape = (value: unknown) =>
  String(value ?? missing)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
type Cell = string | number | null
function tables(r: InvoiceReport) {
  const cancelled = r.filters.report === 'cancelled'
  return [
    {
      name: 'الملخص',
      rows: [
        ['SOKOON Café', r.title],
        ['من', r.from],
        ['إلى', r.to],
        ['التاريخ', r.basis],
        ['المرشحات', filterText(r)],
        ['أنشأ التقرير', r.by],
        ['وقت الإنشاء', dateText(r.generated)],
        ...Object.entries(r.summary),
        ...r.analysis.flatMap((g): Cell[][] => {
          if (cancelled && g.group === 'التقدم') return [[g.group + ' · ' + g.key, g.count]]
          if (g.group !== 'الدفع') return []
          const method = methods[g.key] ?? g.key
          return [
            ['مدفوعات · ' + method, g.amount],
            ['مرتجعات · ' + method, g.refund],
            ['صافي التحصيل · ' + method, g.collected],
          ]
        }),
        ['الأساس', explanation],
      ],
    },
    { name: 'الفواتير', rows: [invoiceTable(cancelled), ...r.rows.map((row) => invoiceCells(row, cancelled))] },
    {
      name: 'تفاصيل المنتجات',
      rows: [
        ['الفاتورة', 'الصنف', 'المتغير', 'الكمية', 'سعر الوحدة', 'قبل الخصم', 'خصم الصنف', 'بعد خصم الصنف'],
        ...r.rows.flatMap((row) =>
          row.items.map((i) => [row.number, i.name, i.variant, i.quantity, i.unit, i.gross, i.discount, i.net]),
        ),
      ],
    },
    {
      name: 'التحليلات',
      rows: [
        analysisHeaders,
        ...analysisRows(r),
        ...r.highest.map((row) => [
          'أعلى الخصومات',
          row.number,
          1,
          row.gross,
          row.discount,
          null,
          null,
          row.total,
          row.refund,
          row.net,
          cancelled ? null : row.collected,
          cancelled ? row.waste : null,
        ]),
      ],
    },
  ]
}

export function printReport(report: InvoiceReport) {
  const sheets = tables(report)
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>SOKOON · ${report.title}</title>
  <style>@page{size:A4 landscape;margin:12mm 8mm 15mm;@bottom-center{content:counter(page)}}body{font:10pt Arial;color:#32241d}
  img{width:54px;vertical-align:middle}table{border-collapse:collapse;width:100%;font-size:8pt}th,td{text-align:right;border:1px solid #ccc;padding:4px;overflow-wrap:anywhere}
  thead{display:table-header-group;background:#f1eee8}tr{break-inside:avoid}h2{break-after:avoid}h1{font-size:16pt}
  dl{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}dl div{border-bottom:1px solid #ccc;padding:4px}dd{font-weight:bold;margin:3px 0}</style>
  <h1><img src="/logo.png" alt=""> SOKOON Café · ${report.title}</h1>
  <dl>${sheets[0].rows
    .slice(1)
    .map(([label, v]) => `<div><dt>${escape(label)}</dt><dd>${escape(v)}</dd></div>`)
    .join('')}</dl>
  ${[sheets[1], sheets[3]]
    .map(
      (s) =>
        `<h2>${s.name}</h2><table><thead><tr>${s.rows[0].map((v) => '<th>' + escape(v) + '</th>').join('')}</tr></thead><tbody>${s.rows
          .slice(1)
          .map((row) => '<tr>' + row.map((v) => '<td>' + escape(v) + '</td>').join('') + '</tr>')
          .join('')}</tbody></table>`,
    )
    .join('')}
  <script>window.onload=()=>window.print()</script></html>`
}

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
const col = (i: number) => String.fromCharCode(65 + i)
function cell(sheet: number, row: number, index: number, value: Cell, label: Cell) {
  const ref = col(index) + (row + 1)
  const numeric =
    [[], [7, 8, 9, 10, 14, 15], [4, 5, 6, 7], [3, 4, 5, 6, 7, 8, 9, 10, 11]][sheet].includes(index) ||
    (sheet === 0 && index === 1 && row >= 7)
  const percent = (sheet === 3 && index === 6) || (sheet === 0 && String(label).endsWith('%'))
  if (row && value !== null) {
    if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`
    if (numeric && /^-?\d+\.\d{2}$/.test(value))
      return `<c r="${ref}" s="${percent ? 3 : 2}"><v>${percent ? value + 'E-2' : value}</v></c>`
    if (
      ((sheet === 1 && index === 3) || (sheet === 0 && [1, 2, 6].includes(row) && index === 1)) &&
      /^\d{4}-\d\d-\d\d/.test(value)
    )
      return `<c r="${ref}" s="4"><v>${Date.parse(value.replace(' ', 'T') + 'Z') / 86400000 + 25569}</v></c>`
  }
  // Explicit inline strings keep user input inert, even with a leading formula character.
  return `<c r="${ref}" t="inlineStr" s="${row ? 0 : 1}"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
}
export function workbook(report: InvoiceReport) {
  const sheets = tables(report)
  const files: Record<string, Uint8Array> = {}
  function file(path: string, xml: string) {
    files[path] = strToU8('<?xml version="1.0" encoding="UTF-8"?>' + xml)
  }
  const relationships = (entries: string[]) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map((target, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/${target.includes('sheet') ? 'worksheet' : target.includes('styles') ? 'styles' : 'officeDocument'}" Target="${target}"/>`).join('')}</Relationships>`
  const paths = sheets.map((_, i) => 'worksheets/sheet' + (i + 1) + '.xml')
  file('_rels/.rels', relationships(['xl/workbook.xml']))
  file('xl/_rels/workbook.xml.rels', relationships([...paths, 'styles.xml']))
  file(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${mime}styles+xml"/>${paths.map((p) => `<Override PartName="/xl/${p}" ContentType="${mime}worksheet+xml"/>`).join('')}</Types>`,
  )
  file(
    'xl/workbook.xml',
    `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
  )
  file(
    'xl/styles.xml',
    `<styleSheet xmlns="${ns}"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00 &quot;EGP&quot;"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>
    <fonts count="2"><font><name val="Arial"/><sz val="11"/></font><font><b/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts>
    <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF51382D"/></patternFill></fill></fills>
    <borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf/><xf fontId="1" fillId="2"/><xf numFmtId="164"/><xf numFmtId="10"/><xf numFmtId="165"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  )
  sheets.forEach((s, i) => {
    const last = col(s.rows[0].length - 1) + s.rows.length
    file(
      'xl/' + paths[i],
      `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0" rightToLeft="1"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <cols><col min="1" max="${s.rows[0].length}" width="${i ? 24 : 52}" customWidth="1"/></cols>
      <sheetData>${s.rows.map((row, j) => `<row r="${j + 1}">${row.map((v, k) => cell(i, j, k, v, row[0])).join('')}</row>`).join('')}</sheetData><autoFilter ref="A1:${last}"/></worksheet>`,
    )
  })
  return zipSync(files, { level: 3 })
}
