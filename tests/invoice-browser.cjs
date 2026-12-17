// Run against the isolated Next.js fixture server with Playwright on NODE_PATH.
// Supply only disposable browser storage files from the local test provider.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const path = require('node:path')
const baseURL = 'http://127.0.0.1:55490'
const fixtures = process.env.SOKOON_BROWSER_FIXTURES
if (!fixtures) throw Error('Local browser fixture directory required')

async function verify(browser, role) {
  const context = await browser.newContext({ baseURL, storageState: path.join(fixtures, role + '.json') })
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  const endpoint = '/api/staff/invoices?report='
  const get = async (query) => context.request.get(endpoint + query)
  if (role === 'waiter') {
    for (const format of ['json', 'xlsx', 'print']) assert.equal((await get('paid&format=' + format)).status(), 403)
  } else if (role === 'cashier') {
    assert.equal((await get('discount')).status(), 403)
    assert.equal((await get('paid&branchId=0')).status(), 400)
    // The independent checkout/cancellation race may also produce one cash sale.
    const cohort = 'paid&method=card'
    const first = await (await get(cohort)).json()
    const next = await (await get(cohort + '&page=2')).json()
    assert.equal(first.count, 27)
    assert.equal(next.rows.length, 2)
    assert.deepEqual(next.summary, first.summary)
    assert.equal(first.summary['صافي المبالغ المحصلة'], '23200.00')
    assert.equal(first.analysis.find(g => g.group === 'الدفع' && g.key === 'card').collected, '23200.00')
    const response = await get(cohort + '&format=xlsx')
    assert.equal(response.status(), 200)
    require('node:fs').writeFileSync(path.join(fixtures, 'verified.xlsx'), await response.body())
    await page.addInitScript(() => {
      window.print = () => {
        document.documentElement.dataset.requested = 'true'
      }
    })
    await page.goto(endpoint + cohort + '&format=print')
    await page.waitForSelector('html[data-requested=true]')
    assert.equal(await page.locator('html').getAttribute('dir'), 'rtl')
    assert.equal(await page.locator('button,nav,aside,form').count(), 0)
    assert.equal(await page.locator('table').first().locator('tbody tr').count(), first.count)
    assert.ok((await page.locator('dl').innerText()).includes('23200.00'))
    assert.ok((await page.locator('table').last().innerText()).includes('23200.00'))
    await page.pdf({ path: path.join(fixtures, 'report.pdf'), preferCSSPageSize: true, printBackground: true })
    await page.goto('/cashier', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: 'فواتير مدفوعة' }).click()
    await page.getByRole('combobox', { name: 'الاسترداد' }).selectOption('partial')
    await page.getByRole('button', { name: 'بحث وتطبيق' }).click()
    await page.getByText('700.00', { exact: true }).first().waitFor()
    await page.getByRole('button', { name: 'التفاصيل', exact: true }).first().click()
    await page
      .getByRole('dialog')
      .getByText(/صافي التحصيل 700/)
      .waitFor()
    await page.getByRole('button', { name: 'إغلاق', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: 'فواتير ملغاة' }).click()
    await page.getByText('تكلفة الهالك', { exact: true }).first().waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  } else {
    await page.goto('/finance', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: 'تحليل الخصومات' }).click()
    await page.getByText('الاتجاه اليومي للخصم والمبيعات').waitFor()
  }
  await context.close()
  console.log(role, 'verified')
}
async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    for (const role of ['waiter', 'cashier', 'owner']) await verify(browser, role)
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
