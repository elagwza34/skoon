// Run only with disposable invoice-browser.cjs fixtures. No request can reach a physical printer.
const { chromium } = require('playwright')
const { build } = require('esbuild')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const fixtures = process.env.SOKOON_BROWSER_FIXTURES
const baseURL = 'http://127.0.0.1:55490'
const db = process.env.DATABASE_URL
assert.equal(new URL(db).hostname, '127.0.0.1')
assert.equal(new URL(db).pathname, '/sokoon_invoice_test')

function snapshot() {
  const tables = ('orders order_items order_status_history payments shifts refunds financial_movements ' +
    'financial_operations cash_handovers inventory_transactions inventory_items inventory_batches ' +
    'inventory_reservations inventory_batch_allocations invoice_debts waste_events audit_logs').split(' ')
  return execFileSync('psql', [db, '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', tables.map(table =>
    "select '" + table + "', count(*), md5(string_agg(rowhash, '' order by rowhash)) from " +
    '(select md5(to_jsonb(t)::text) rowhash from ' + table + ' t) s').join(';')]).toString()
}

async function verify(browser) {
  const context = await browser.newContext({ baseURL, storageState: path.join(fixtures, 'cashier.json') })
  await context.addInitScript(() => {
    window.jobs = []
    window.events = []
    const info = console.info
    console.info = (name, ...args) => {
      if (name === 'receipt.print') window.events.push(args[0])
      else info(name, ...args)
    }
    window.print = () => {
      const targets = document.querySelectorAll('[data-thermal-target] [data-thermal-receipt]')
      window.jobs.push({ count: targets.length, text: targets[0]?.innerText, rtl: targets[0]?.dir })
      if (window.disconnected) throw Error('simulated disconnect')
    }
    const timer = window.setTimeout
    window.setTimeout = (fn, delay, ...args) =>
      timer(fn, delay === window.shorten ? 250 : delay, ...args)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const before = snapshot()
  const writes = []
  const gets = []
  page.on('request', r => {
    if (r.url().includes('receipt=')) gets.push(r.url())
    if (r.url().includes('/api/staff/') && r.method() !== 'GET') writes.push(r.url())
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const paid = async () => {
    await button('فواتير مدفوعة').click()
    await button('إيصال').first().waitFor()
  }
  const count = () => page.evaluate(() => window.jobs.length)
  const ended = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.waitForSelector('[data-thermal-target]', { state: 'detached' })
  }
  const close = async () => {
    await ended()
    await button('إغلاق').click()
  }
  await page.goto('/cashier', { waitUntil: 'networkidle' })
  await paid()
  const issue = async (clicks, index = 0) => {
    const previous = await count()
    const n = gets.length
    const el = button('إيصال').nth(index)
    if (clicks === 1) await el.click()
    else await el.evaluate((element, times) => {
      for (let i = 0; i < times; i++) element.click()
    }, clicks)
    await page.waitForFunction(n => window.jobs.length > n, previous)
    assert.equal(gets.length, n + 1)
    assert.equal(await count(), previous + 1)
  }
  const render = async (width, label) => {
    await page.emulateMedia({ media: 'print' })
    const receipt = page.locator('[data-thermal-receipt]')
    const bounds = await receipt.boundingBox()
    assert.ok(Math.abs(bounds.width * 25.4 / 96 - (width === 80 ? 71.5 : 50)) < 0.1)
    const job = await page.evaluate(() => window.jobs.at(-1))
    assert.equal(job.count, 1)
    assert.equal(job.rtl, 'rtl')
    assert.match(job.text, /الإجمالي النهائي/)
    assert.match(job.text, /coffee/)
    const pdf = await page.pdf({ path: path.join(fixtures, label + '.pdf'), width: width + 'mm', height: '297mm' })
    const pages = pdf.toString('latin1').match(/\/MediaBox/g).length
    assert.equal(pages, 1)
    // The mock workstation is the sole copy multiplier.
    const documents = await page.evaluate(() => window.jobs.slice(-1))
    const spool = documents.flatMap(document => Array(2).fill(document.text))
    assert.equal(spool.length, 2)
    assert.equal(spool[0], spool[1])
    await page.emulateMedia({ media: null })
    await ended()
  }
  await issue(1)
  assert.ok(await page.locator('button:disabled').filter({ hasText: 'إيصال' }).count())
  await render(80, 'after80')
  await page.getByLabel('عرض الورق').selectOption('58mm')
  await button('طباعة').click()
  await page.waitForFunction(() => window.jobs.length === 2)
  await render(58, 'after58')
  await close()
  await issue(2)
  await close()
  await issue(20)
  await close()
  await issue(1, 1)
  assert.equal(gets[0], gets[2])
  assert.notEqual(gets[2], gets[3])
  await ended()
  await page.waitForResponse(r => r.url().includes('/cashier?') && r.ok())
  await page.waitForTimeout(500)
  assert.equal(await count(), 5)
  await close()
  await button('بحث وتطبيق').click()
  await button('إيصال').first().waitFor()
  await button('الفواتير المفتوحة').click()
  await paid()
  assert.equal(await count(), 5)
  const events = await page.evaluate(() => window.events)
  const calls = events.filter(e => e.status === 'browser-call')
  assert.equal(new Set(calls.map(c => c.operationId)).size, 5)
  assert.ok(calls.every(c => c.cashierId && c.submittedCopies === 1))
  assert.equal(events.filter(e => e.status === 'requested').length, 5)
  assert.equal(events.filter(e => e.status === 'dialog-ended').length, 5)
  console.log('single, manual, double, burst, different, refresh, navigation and PDFs passed')
  await page.reload({ waitUntil: 'networkidle' })
  await paid()
  const duplicates = await Promise.all([context.request.get(gets[0]), context.request.get(gets[0])])
  assert.deepEqual(duplicates.map(r => r.status()), [200, 200])
  const invoice = await duplicates[0].json()
  const waiter = await browser.newContext({ storageState: path.join(fixtures, 'waiter.json') })
  assert.equal((await waiter.request.get(gets[0])).status(), 403)
  await waiter.close()
  assert.equal(await count(), 0)
  const pattern = '**/api/staff/invoices?receipt=*'
  await page.route(pattern, async route => {
    await new Promise(resolve => setTimeout(resolve, 750))
    await route.fulfill({ json: invoice }).catch(() => {})
  })
  await page.evaluate(() => window.shorten = 15000)
  await button('إيصال').first().click()
  await page.waitForFunction(() => window.events.some(e => e.status === 'fetch-failed'))
  await page.waitForTimeout(800)
  assert.equal(await count(), 0)
  await page.unroute(pattern)
  await page.evaluate(() => window.disconnected = true)
  await issue(1)
  await page.waitForFunction(() => window.events.some(e => e.status === 'submission-error'))
  await page.evaluate(() => { window.disconnected = false; window.dispatchEvent(new Event('online')) })
  await page.waitForTimeout(500)
  assert.equal(await count(), 1)
  await close()
  await page.evaluate(() => window.shorten = 60000)
  await issue(1)
  await page.waitForFunction(() => window.events.some(e => e.status === 'unknown'))
  await page.waitForTimeout(500)
  assert.equal(await count(), 2)
  await close()
  await page.evaluate(() => window.shorten = undefined)
  // A long receipt may continue onto new sheets, but no item or header may repeat.
  const long = { ...invoice, notes: 'بدون سكر', items: Array.from({ length: 42 }, (_, i) =>
    ({ ...invoice.items[0], id: String(i), name: 'ROW' + String(i).padStart(3, '0') })) }
  await page.route(pattern, route => route.fulfill({ json: long }))
  await issue(1)
  assert.match(await page.locator('[data-thermal-receipt]').innerText(), /بدون سكر/)
  const longPdf = await page.pdf({ path: path.join(fixtures, 'long.pdf'), width: '80mm', height: '297mm' })
  assert.ok(longPdf.toString('latin1').match(/\/MediaBox/g).length > 1)
  await close()
  // Optional PDF text check for Chromium's repeated native dialog regression.
  if (process.env.RECEIPT_PYTHON) {
    execFileSync(process.env.RECEIPT_PYTHON, ['-c', `
import pymupdf, sys
for filename in sys.argv[1:]:
    pages = pymupdf.open(filename)
    text = ''.join(page.get_text() for page in pages)
    assert text.count('01500379339') == 1
    assert 'طريقة الدفع' in text
    if filename.endswith('long.pdf'):
        assert all(text.count('ROW%03d' % i) == 1 for i in range(42))
    else:
        assert text.count('coffee') == 1
`, ...['long.pdf', 'after80.pdf', 'after58.pdf'].map(name => path.join(fixtures, name))])
    console.log('PDF text verified including 42 unique long receipt rows')
  }
  await page.unroute(pattern)
  assert.deepEqual(writes, [])
  assert.equal(snapshot(), before)
  console.log('reload, duplicate GET, RBAC, timeout, disconnect, recovery, unknown and DB invariants passed')
  // Exercise the real settlement UI with an isolated successful electronic response.
  await button('الفواتير المفتوحة').click()
  const open = page.getByRole('button', { name: /DEMO-/ }).first()
  const number = (await open.innerText()).match(/DEMO-\d+/)[0]
  await open.click()
  await page.getByLabel('طريقة الدفع', { exact: true }).selectOption('card')
  await page.getByRole('checkbox', { name: /أؤكد استلام/ }).check()
  await page.getByPlaceholder(/مرجع المعاملة/).fill('TEST-ONLY')
  let payments = 0
  await page.route('**/api/staff/orders/*/pay', route => {
    payments++
    const id = route.request().url().split('/').at(-2)
    return route.fulfill({ json: { method: 'card', amount: '90', invoice: {
      ...invoice, id, number, paid: '90', total: '90', remaining: '0', paymentStatus: 'paid',
    } } })
  })
  await button('تحصيل').click()
  await page.waitForFunction(() => window.jobs.length === 4)
  assert.equal(payments, 1)
  assert.ok(await page.evaluate(n => window.jobs.at(-1).text.includes(n), number))
  assert.equal(await page.evaluate(() => window.events.at(-1).source), 'payment')
  await ended()
  assert.equal(snapshot(), before)
  console.log('successful electronic payment response printed once')
  const bundle = await build({
    stdin: { contents: `
      import {StrictMode} from 'react'
      import {createRoot} from 'react-dom/client'
      import {ThermalReceiptPreview} from './src/components/cashier/thermal-receipt-preview'
      import {receiptRequest,submitReceipt} from './src/lib/receipt-print'
      const root = createRoot(document.getElementById('root'))
      let request
      window.resubmit = () => submitReceipt(request, document.querySelector('[data-thermal-preview]'), () => {})
      window.render = (invoice, key, trigger) => {
        if(trigger) request = receiptRequest(invoice.id, 'paid-list')
        root.render(<StrictMode><ThermalReceiptPreview key={key} invoice={invoice} request={request} onClose={() => {}}/></StrictMode>)
      }
    `, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'image', setup(builder) {
      builder.onResolve({ filter: /^next\/image$/ }, args => ({ path: args.path, namespace: 'fixture' }))
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ resolveDir: process.cwd(), loader: 'jsx',
        contents: 'import React from "react";export default function Image({priority,...props}){return <img {...props}/>}'
      }))
    } }],
  })
  await page.route('**/strict-receipt', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }))
  await page.goto('/strict-receipt')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.evaluate(i => window.render(i, 1, false), invoice)
  await page.waitForSelector('dialog')
  assert.equal(await count(), 0)
  await page.evaluate(i => window.render(i, 2, true), invoice)
  await page.waitForFunction(() => window.jobs.length === 1)
  await page.evaluate(() => window.resubmit())
  await ended()
  await page.evaluate(() => window.resubmit())
  assert.equal(await page.evaluate(() => window.events.filter(e => e.status === 'duplicate-suppressed').length), 2)
  await page.evaluate(i => window.render(i, 2, false), invoice)
  await page.waitForTimeout(250)
  await page.evaluate(i => window.render(i, 3, false), invoice)
  await page.waitForTimeout(1700)
  assert.equal(await count(), 1)
  console.log('Strict Mode, plain mount, rerender and remount passed')
}

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try { await verify(browser) } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
