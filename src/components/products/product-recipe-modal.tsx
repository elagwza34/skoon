'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { alternativeUnit } from '@/lib/recipe-units'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Modal } from '@/components/ui/modal'
import type { getProductRecipe } from '@/lib/staff-product-recipes'

type Workspace = Awaited<ReturnType<typeof getProductRecipe>>
type Ingredient = Workspace['base']['ingredients'][number] & { inputUnit?: string }
const selectStyle = 'min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm'
const blankIngredient: Ingredient = { inventoryItemId: '', quantity: '', wastePercent: '0' }
const decimalInput = (value: string) => value
  .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) - (digit <= '٩' ? '٠' : '۰').charCodeAt(0)))
  .replace('٫', '.')

export function ProductRecipeModal({ product, onClose, onSaved }: {
  product: { id: string; name: string }
  onClose: () => void
  onSaved: () => void
}) {
  const [workspace, setWorkspace] = useState<Workspace>()
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const url = `/api/staff/products/${product.id}/recipe`

  useEffect(() => {
    const controller = new AbortController()
    fetch(url, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const data = await response.json()
      if (!response.ok) throw new Error(data.error ?? 'تعذّر تحميل الريسبي.')
      if (!controller.signal.aborted) setWorkspace(data)
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'تعذّر تحميل الريسبي.')
    })
    return () => controller.abort()
  }, [url, reload])

  const variant = workspace?.variants.find(item => item.id === target)
  const modifier = workspace?.modifiers.find(item => `modifier:${item.id}` === target)
  const option = variant ?? modifier
  const base = workspace?.base
  const ingredients: Ingredient[] = option?.ingredients ?? base?.ingredients ?? []
  const showIngredients = option || base?.mode === 'recipe'

  function updateBase(changes: Partial<Workspace['base']>) {
    setSaved('')
    setWorkspace(current => current && ({ ...current, base: { ...current.base, ...changes } }))
  }

  function setIngredients(next: Ingredient[]) {
    if (!target) return updateBase({ ingredients: next })
    setSaved('')
    setWorkspace(current => current && (modifier
      ? { ...current, modifiers: current.modifiers.map(item => item.id === modifier.id ? { ...item, ingredients: next } : item) }
      : { ...current, variants: current.variants.map(item => item.id === target ? { ...item, ingredients: next } : item) }))
  }

  function updateIngredient(index: number, changes: Partial<Ingredient>) {
    setIngredients(ingredients.map((item, position) => position === index ? { ...item, ...changes } : item))
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!base || busy) return
    const amounts = ingredients.map(({ inventoryItemId, quantity, inputUnit }) => ({ inventoryItemId, quantity, inputUnit }))
    const payload = variant ? { mode: 'variant', variantId: variant.id, ingredients: amounts }
      : modifier ? { mode: 'modifier', optionId: modifier.id, ingredients: amounts }
      : base.mode === 'recipe' ? { mode: 'recipe', yieldQuantity: base.yieldQuantity, ingredients: base.ingredients }
      : base.mode === 'direct' ? { mode: 'direct', inventoryItemId: base.inventoryItemId } : { mode: 'untracked' }
    setBusy(true)
    setError('')
    setSaved('')
    try {
      const response = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error ?? 'تعذّر حفظ الريسبي.')
      setSaved(option ? `تم حفظ إعدادات ${option.name}.` : 'تم حفظ إعدادات المنتج الأساسية.')
      onSaved()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذّر حفظ الريسبي.')
    } finally {
      setBusy(false)
    }
  }

  const inventoryOptions = workspace?.inventory.map(item => (
    <option key={item.id} value={item.id}>{item.name} ({item.unit})</option>
  ))
  const inactiveItemOption = (id: string) => id && !workspace?.inventory.some(item => item.id === id)
    ? <option value={id}>صنف غير متاح — اختر بديلًا</option> : null

  return (
    <Modal aria-labelledby="product-recipe-title" onClose={onClose} dismissible={!busy} className="fixed inset-0 flex items-center justify-center bg-black/40 p-3">
      <div className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 id="product-recipe-title" className="text-lg font-bold">الريسبي والمخزون · {product.name}</h2>
        {workspace && <p className="mb-3 text-sm text-muted-foreground">{workspace.branch}</p>}
        {error && <p role="alert" className="my-3 text-sm text-destructive">{error}</p>}
        {saved && <p role="status" className="my-3 text-sm text-success">{saved}</p>}
        {!workspace || !base ? (
          <div className="mt-3 flex items-center gap-2">
            {error ? <Button onClick={() => { setError(''); setReload(value => value + 1) }}>إعادة المحاولة</Button>
              : <p role="status" className="text-sm">جاري تحميل الريسبي…</p>}
            <Button variant="outline" onClick={onClose}>إغلاق</Button>
          </div>
        ) : (
          <form onSubmit={save} className="space-y-3">
            <label className="grid gap-1 text-sm">المنتج أو الحجم أو الإضافة
              <select className={selectStyle} value={target} disabled={busy} onChange={event => { setTarget(event.target.value); setError(''); setSaved('') }}>
                <option value="">إعدادات المنتج الأساسية</option>
                {workspace.variants.length > 0 && <optgroup label="الأحجام">
                  {workspace.variants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </optgroup>}
                {workspace.modifiers.length > 0 && <optgroup label="الإضافات">
                  {workspace.modifiers.map(item => <option key={item.id} value={`modifier:${item.id}`}>{item.name}</option>)}
                </optgroup>}
              </select>
            </label>
            {!option && (
              <label className="grid gap-1 text-sm">طريقة الخصم من المخزون
                <select className={selectStyle} value={base.mode} disabled={busy} onChange={event => updateBase({ mode: event.target.value as Workspace['base']['mode'] })}>
                  <option value="untracked">بدون خصم مخزون</option>
                  <option value="recipe">خصم مكونات الريسبي</option>
                  <option value="direct">خصم وحدة من صنف جاهز</option>
                </select>
              </label>
            )}
            {!option && base.mode === 'direct' && (
              <label className="grid gap-1 text-sm">صنف المخزون الجاهز
                <select required className={selectStyle} value={base.inventoryItemId} disabled={busy} onChange={event => updateBase({ inventoryItemId: event.target.value })}>
                  <option value="">اختر صنف المخزون</option>
                  {inactiveItemOption(base.inventoryItemId)}
                  {inventoryOptions}
                </select>
              </label>
            )}
            {variant && (
              <p className="text-sm text-muted-foreground">{ingredients.length
                ? 'مقادير الحجم تحل محل إعدادات المنتج الأساسية. أضف كل المكونات اللازمة للوحدة الواحدة.'
                : 'الحجم يستخدم إعدادات المنتج الأساسية. أضف مكونات لو عايز مقادير خاصة بالحجم.'}</p>
            )}
            {modifier && <p className="text-sm text-muted-foreground">المقادير دي بتتزود على الريسبي عند اختيار الإضافة. لو الإضافة مشتركة، التعديل يطبق على كل المنتجات المرتبطة بها في الفرع.</p>}
            {!option && base.mode === 'recipe' && (
              <label className="grid gap-1 text-sm">عدد الحصص الناتجة من كل المقادير (اكتب 1 لو المقادير لكوب واحد)
                <Input required inputMode="decimal" dir="ltr" value={base.yieldQuantity} disabled={busy} onChange={event => updateBase({ yieldQuantity: decimalInput(event.target.value) })} />
              </label>
            )}
            {showIngredients && (
              <fieldset disabled={busy} className="min-w-0 space-y-2">
                <legend className="mb-1 text-sm font-medium">المكونات والكميات</legend>
                {!workspace.inventory.length && <p className="text-sm text-muted-foreground">مفيش أصناف مخزون نشطة في الفرع. أضف الأصناف من شاشة المخزون.</p>}
                {ingredients.map((item, index) => {
                  const unit = workspace.inventory.find(row => row.id === item.inventoryItemId)?.unit
                  return (
                    <div key={index} className="grid gap-2 rounded-lg border border-border p-2 sm:grid-cols-2">
                      <label className="grid gap-1 text-sm">المكوّن {index + 1}
                        <select required className={selectStyle} value={item.inventoryItemId} onChange={event => updateIngredient(index, { inventoryItemId: event.target.value, inputUnit: undefined })}>
                          <option value="">اختر المكوّن</option>
                          {inactiveItemOption(item.inventoryItemId)}
                          {inventoryOptions}
                        </select>
                      </label>
                      <label className="grid gap-1 text-sm">الكمية{unit ? ` (${item.inputUnit ?? unit})` : ''}
                        <Input required inputMode="decimal" dir="ltr" value={item.quantity} onChange={event => updateIngredient(index, { quantity: decimalInput(event.target.value) })} />
                      </label>
                      {unit && alternativeUnit(unit) && <label className="grid gap-1 text-sm">وحدة إدخال الكمية
                        <select className={selectStyle} value={item.inputUnit ?? unit}
                          onChange={event => updateIngredient(index, { inputUnit: event.target.value })}>
                          <option value={unit}>{unit} (وحدة المخزون)</option>
                          <option value={alternativeUnit(unit)}>{alternativeUnit(unit)}</option>
                        </select>
                      </label>}
                      {!option && <label className="grid gap-1 text-sm">هدر التحضير القياسي (%)
                        <Input required inputMode="decimal" dir="ltr" value={item.wastePercent} onChange={event => updateIngredient(index, { wastePercent: decimalInput(event.target.value) })} />
                      </label>}
                      <Button size="sm" variant="outline" className="self-end" onClick={() => setIngredients(ingredients.filter((_, position) => position !== index))}>إزالة المكوّن {index + 1}</Button>
                    </div>
                  )
                })}
                <Button size="sm" variant="outline" disabled={!workspace.inventory.length || ingredients.length >= 100} onClick={() => setIngredients([...ingredients, blankIngredient])}>إضافة مكوّن</Button>
              </fieldset>
            )}
            <p className="text-xs text-muted-foreground">الحفظ يطبّق على الحجوزات الجديدة. الحركات والحجوزات القائمة تفضل بالمقادير المسجّلة.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy || (!option && base.mode === 'recipe' && !ingredients.length)}>{busy ? 'جاري الحفظ…' : 'حفظ الإعدادات المعروضة'}</Button>
              <Button variant="outline" disabled={busy} onClick={onClose}>إغلاق</Button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  )
}
