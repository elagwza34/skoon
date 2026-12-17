// Disposable local fixture server as in invoice-browser.cjs. Run after its fixed-count assertions.
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { PrismaClient } = require('@prisma/client')
const fixtures = process.env.SOKOON_BROWSER_FIXTURES
assert.equal(process.env.DATABASE_URL, 'postgresql://postgres@127.0.0.1:55487/sokoon_invoice_test')
const db = new PrismaClient()
async function main() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const context = (role) =>
      browser.newContext({ baseURL: 'http://127.0.0.1:55490', storageState: path.join(fixtures, role + '.json') })
    const owner = await context('owner'),
      cashier = await context('cashier')
    await cashier.addInitScript(() => {
      window.print = () => {
        window.prints = (window.prints || 0) + 1
      }
    })
    const branchId = BigInt(process.env.SOKOON_BROWSER_BRANCH_ID || '5')
    const code = randomUUID().slice(0, 8)
    const name = 'BEAN-' + code
    const category = await db.category.create({ data: { branchId, name: code, slug: code } })
    const product = await db.product.create({
      data: { branchId, categoryId: category.id, name: 'CUP-' + code, price: 50 },
    })
    const table = await db.cafeTable.create({
      data: { branchId, number: code, publicToken: randomUUID().replaceAll('-', '').slice(0, 16) },
    })
    const stock = await db.inventoryItem.create({ data: { branchId, name, unit: 'جرام', currentStock: 100 } })
    await db.inventoryBatch.create({
      data: {
        branchId,
        inventoryItemId: stock.id,
        receivedAt: new Date(),
        originalQuantity: 100,
        remainingQuantity: 100,
        remainingCostQuantity: 100,
        unitCost: 1,
      },
    })
    const recipe = '/api/staff/products/' + product.id + '/recipe'
    const data = {
      mode: 'recipe',
      yieldQuantity: '1',
      ingredients: [{ inventoryItemId: String(stock.id), quantity: '0.018', inputUnit: 'kg', wastePercent: '0' }],
    }
    assert.equal((await cashier.request.put(recipe, { data })).status(), 403)
    const save = await owner.request.put(recipe, { data })
    assert.ok(save.ok(), await save.text())
    const dashboard = await owner.newPage()
    await dashboard.goto('/inventory', { waitUntil: 'domcontentloaded' })
    const row = dashboard.getByRole('listitem').filter({ hasText: name })
    await row.getByText('100', { exact: true }).first().waitFor()
    const placed = await cashier.request.post('/api/staff/pos/orders', {
      data: { orderType: 'dine_in', tableId: String(table.id), items: [{ productId: String(product.id), qty: 2 }] },
      headers: { 'Idempotency-Key': randomUUID() },
    })
    assert.ok(placed.ok(), await placed.text())
    const order = await placed.json()
    const page = await cashier.newPage()
    page.setDefaultTimeout(14000)
    await page.goto('/cashier', { waitUntil: 'networkidle' })
    await page.getByRole('button', { name: 'الفواتير المفتوحة' }).click()
    await page
      .getByRole('button', { name: new RegExp(order.orderNumber) })
      .first()
      .click()
    await page.getByPlaceholder(/المبلغ المستلم/).fill('100')
    const submit = async (label) => {
      const response = page.waitForResponse((r) => r.url().endsWith('/' + order.id + '/pay'))
      await page.getByRole('button', { name: label, exact: true }).click()
      return (await response).status()
    }
    assert.equal(await submit('تحصيل'), 409)
    page.once('dialog', (dialog) => dialog.accept())
    assert.equal(await submit('تأكيد التقديم والتحصيل'), 201)
    await row.getByText('64', { exact: true }).first().waitFor({ timeout: 18000 })
    await page.getByRole('button', { name: 'طباعة الفاتورة المسددة' }).click()
    await page.waitForFunction(() => window.prints === 1)
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    await page.waitForSelector('[data-thermal-target]', { state: 'detached' })
    await page.getByRole('button', { name: 'طباعة', exact: true }).click()
    await page.waitForFunction(() => window.prints === 2)
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
    const item = await db.inventoryItem.findUniqueOrThrow({ where: { id: stock.id } })
    assert.equal(Number(item.currentStock), 64)
    assert.equal(await db.inventoryTransaction.count({ where: { inventoryItemId: stock.id, type: 'consumption' } }), 1)
    console.log(
      'PASS recipe API, permissions, cashier POS, explicit service, dashboard 100 -> 64, print and reprint, one movement',
    )
  } finally {
    await browser.close()
    await db.$disconnect()
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
