'use client'

import { Modal } from '@/components/ui/modal'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Segmented } from '@/components/ui/segmented'
import { EmptyState } from '@/components/ui/empty-state'
import { Icon } from '@/components/ui/icon'
import { formatCurrency } from '@/lib/format'
import { cn } from '@/lib/utils'
import type { StaffCatalog } from '@/lib/staff-catalog'
import { ProductRecipeModal } from './product-recipe-modal'

/**
 * Products board — real branch catalog from the DB.
 * Search + category filter client-side; availability toggle via API.
 */
interface ProductDraft {
  id?: string
  name: string
  description: string
  price: string
  categoryId: string
  isAvailable: boolean
  taxRate: string
  inventoryItemId: string
  attributeIds: string[]
  variants: { valueIds: string[]; price: string; inventoryItemId: string }[]
  modifierGroupIds: string[]
  __newModGroupName?: string
  __newModOpt?: Record<string, { label: string; price: string }>
}

const EMPTY_DRAFT: ProductDraft = { name: '', description: '', price: '', categoryId: '', isAvailable: true, taxRate: '0', inventoryItemId: '', attributeIds: [], variants: [], modifierGroupIds: [] }
type VariantAttribute = { id: string; name: string; values: { id: string; label: string }[] }

export function ProductsBoard({
  catalog,
  initialQuery = '',
  selectedProductId,
  canEdit,
  canManageRecipe = false,
  canToggle,
  canManageCategories = false,
  canCreateCategories = false,
  branches = [],
}: {
  initialQuery?: string
  selectedProductId?: string
  catalog: StaffCatalog
  canEdit: boolean
  canManageRecipe?: boolean
  canToggle?: boolean
  canManageCategories?: boolean
  canCreateCategories?: boolean
  branches?: { id: string; name: string }[]
}) {
  const router = useRouter()
  const formError = useRef<HTMLParagraphElement>(null)
  const [query, setQuery] = useState(initialQuery)
  useEffect(() => setQuery(initialQuery), [initialQuery])
  const [category, setCategory] = useState('all')
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [, startTransition] = useTransition()

  // Product create/edit form state (owner/manager)
  const [showForm, setShowForm] = useState(false)
  const [recipeProduct, setRecipeProduct] = useState<StaffCatalog['products'][number] | null>(null)
  useEffect(() => { if (error && showForm) formError.current?.focus() }, [error, showForm])
  const [draft, setDraft] = useState<ProductDraft>(EMPTY_DRAFT)
  const [createBranchId, setCreateBranchId] = useState(branches.length === 1 ? branches[0].id : '')
  const [saving, setSaving] = useState(false)
  const [archivingId, setArchivingId] = useState<string | null>(null)
  const [variantAttributes, setVariantAttributes] = useState<VariantAttribute[]>([])
  const [newAttrName, setNewAttrName] = useState('')
  const [newValueLabel, setNewValueLabel] = useState<Record<string, string>>({})
  const [variantBusy, setVariantBusy] = useState(false)

  // Category management state (owner/manager)
  const [newCategory, setNewCategory] = useState('')
  const [catBusy, setCatBusy] = useState(false)

  const options = useMemo(
    () => [
      { value: 'all', label: 'الكل' },
      ...catalog.categories.map((c) => ({ value: c.id, label: `${c.name} (${c.productsCount})` })),
    ],
    [catalog.categories],
  )

  const rows = useMemo(() => {
    const q = query.trim()
    return catalog.products.filter(
      (p) =>
        (category === 'all' || p.categoryId === category) &&
        (!selectedProductId || query !== initialQuery || p.id === selectedProductId) &&
        (!q || p.name.includes(q)),
    )
  }, [catalog.products, category, query, initialQuery, selectedProductId])

  function refresh() {
    startTransition(() => router.refresh())
  }

  async function loadVariantAttributes(branchId: string) {
    if (!branchId) { setVariantAttributes([]); return }
    const response = await fetch(`/api/staff/product-configuration?branchId=${encodeURIComponent(branchId)}`, { cache: 'no-store' })
    if (!response.ok) { setVariantAttributes([]); return }
    const body = await response.json()
    const attrs = (body.attributes ?? []) as VariantAttribute[]
    setVariantAttributes(attrs)
    return attrs
  }

  function syncDraftVariants(attrs: VariantAttribute[], current: ProductDraft): ProductDraft {
    const validAttrIds = current.attributeIds.filter((id) => attrs.some((attr) => attr.id === id))
    const variants = current.variants.map((variant) => ({
      ...variant,
      valueIds: validAttrIds.map((attrId, index) => {
        const attr = attrs.find((item) => item.id === attrId)
        const existing = variant.valueIds[index]
        return attr?.values.some((value) => value.id === existing) ? existing : (attr?.values[0]?.id ?? '')
      }),
    })).filter((variant) => variant.valueIds.length === validAttrIds.length && variant.valueIds.every(Boolean))
    return { ...current, attributeIds: validAttrIds, variants }
  }

  async function createAttributeInline() {
    const branchId = draft.id ? catalog.products.find((item) => item.id === draft.id)?.branchId : createBranchId
    if (!branchId || !newAttrName.trim() || variantBusy) return
    setVariantBusy(true); setError(null)
    try {
      const res = await fetch('/api/staff/product-configuration', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'attribute', branchId, name: newAttrName.trim() }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'تعذر إضافة الخاصية')
      setNewAttrName('')
      await loadVariantAttributes(branchId)
      setSuccess('تمت إضافة الخاصية')
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر إضافة الخاصية') } finally { setVariantBusy(false) }
  }

  async function createValueInline(attributeId: string) {
    const branchId = draft.id ? catalog.products.find((item) => item.id === draft.id)?.branchId : createBranchId
    const label = (newValueLabel[attributeId] ?? '').trim()
    if (!branchId || !label || variantBusy) return
    setVariantBusy(true); setError(null)
    try {
      const res = await fetch('/api/staff/product-configuration', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'value', attributeId, label }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'تعذر إضافة القيمة')
      setNewValueLabel((current) => ({ ...current, [attributeId]: '' }))
      await loadVariantAttributes(branchId)
      setSuccess('تمت إضافة القيمة')
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر إضافة القيمة') } finally { setVariantBusy(false) }
  }

  async function toggle(id: string) {
    setPendingId(id)
    setError(null)
    setSuccess(null)
    try {
      const res = await fetch(`/api/staff/products/${id}/toggle`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'فشل التحديث')
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل التحديث')
    } finally {
      setPendingId(null)
    }
  }

  function openCreate() {
    setError(null)
    setSuccess(null)
    const initialBranchId = branches.length === 1 ? branches[0].id : ''
    const initialCategory = initialBranchId
      ? catalog.categories.find((item) => item.branchId === initialBranchId)
      : catalog.categories[0]
    setCreateBranchId(initialBranchId)
    setDraft({ ...EMPTY_DRAFT, categoryId: initialCategory?.id ?? '', modifierGroupIds: [] })
    setShowForm(true)
    void loadVariantAttributes(initialBranchId).then((attrs) => { if (attrs) setDraft((current) => syncDraftVariants(attrs, current)) }).catch(() => undefined)
  }

  function openEdit(p: StaffCatalog['products'][number]) {
    setError(null)
    setSuccess(null)
    setDraft({
      id: p.id,
      name: p.name,
      description: p.description ?? '',
      price: p.price,
      categoryId: p.categoryId,
      isAvailable: p.isAvailable,
      taxRate: p.taxRate,
      inventoryItemId: p.inventoryItemId ?? '',
      attributeIds: [], variants: [], modifierGroupIds: p.modifierGroupIds ?? [],
    })
    setShowForm(true)
    void loadVariantAttributes(p.branchId).then((attrs) => { if (attrs) setDraft((current) => syncDraftVariants(attrs, current)) }).catch(() => undefined)
  }

  async function saveProduct() {
    if (saving) return
    const hasVariantPrices = draft.variants.length > 0
    const priceNum = Number(draft.price)
    const taxRate = Number(draft.taxRate || '0')
    if (!hasVariantPrices && (!Number.isFinite(priceNum) || priceNum <= 0)) {
      setError('السعر يجب أن يكون رقماً موجباً')
      return
    }
    if (hasVariantPrices && draft.variants.some((variant) => !Number.isFinite(Number(variant.price)) || Number(variant.price) <= 0)) {
      setError('سعر كل متغير مطلوب ويجب أن يكون موجباً')
      return
    }
    if (hasVariantPrices && draft.variants.some((variant) => variant.valueIds.length !== draft.attributeIds.length || variant.valueIds.some((id) => !id))) {
      setError('اختر قيمة لكل خاصية داخل كل متغير')
      return
    }
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      setError('نسبة الضريبة يجب أن تكون بين 0 و100')
      return
    }
    if (!draft.categoryId) {
      setError('اختر التصنيف')
      return
    }
    if (!draft.id && branches.length > 0 && !createBranchId) {
      setError('اختر الفرع')
      return
    }
    if (!draft.name.trim()) {
      setError('اسم المنتج مطلوب')
      return
    }
    setSaving(true)
    setError(null)
    setSuccess(null)
    try {
      const isEdit = Boolean(draft.id)
      const body = {
        name: draft.name.trim(),
        description: draft.description.trim() || undefined,
        ...(hasVariantPrices ? {} : { price: priceNum }),
        categoryId: draft.categoryId,
        isAvailable: draft.isAvailable,
        taxRate,
        ...(!isEdit && canManageRecipe ? { inventoryItemId: draft.inventoryItemId || null } : {}),
        ...(draft.modifierGroupIds?.length ? { modifierGroupIds: draft.modifierGroupIds } : { modifierGroupIds: [] }),
        ...(draft.attributeIds.length ? {
          attributes: draft.attributeIds.map((attributeId) => ({ attributeId, isRequired: true, minSelections: 1, maxSelections: 1 })),
          variants: draft.variants.map((variant) => ({ valueIds: variant.valueIds.map((valueId) => ({ valueId })), price: Number(variant.price), inventoryItemId: variant.inventoryItemId || null })),
        } : {}),
        ...(isEdit || branches.length <= 1 ? {} : { branchId: createBranchId }),
      }
      const res = await fetch(isEdit ? `/api/staff/products/${draft.id}` : '/api/staff/products', {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'فشل الحفظ')
      setShowForm(false)
      setSuccess(isEdit ? 'تم تحديث المنتج' : 'تم إضافة المنتج')
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل الحفظ')
    } finally {
      setSaving(false)
    }
  }

  const formCategories = draft.id
    ? catalog.categories
    : createBranchId ? catalog.categories.filter((item) => item.branchId === createBranchId) : []
  const formInventoryItems = draft.id
    ? catalog.inventoryItems
    : createBranchId ? catalog.inventoryItems.filter((item) => item.branchId === createBranchId) : []

  async function archiveProduct(id: string) {
    if (archivingId || !window.confirm('Archive this product? It will remain in historical orders.')) return
    setArchivingId(id)
    setError(null)
    setSuccess(null)
    try {
      const res = await fetch(`/api/staff/products/${id}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Archive failed')
      setSuccess('Product archived')
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Archive failed')
    } finally {
      setArchivingId(null)
    }
  }

  async function addCategory() {
    if (catBusy) return
    const name = newCategory.trim()
    if (!name) return
    setCatBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const res = await fetch('/api/staff/categories', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, ...(branches.length > 1 ? { branchId: createBranchId } : {}) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'فشل إضافة التصنيف')
      setNewCategory('')
      setSuccess('تم إضافة التصنيف')
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل إضافة التصنيف')
    } finally {
      setCatBusy(false)
    }
  }

  async function deleteCategory(id: string) {
    if (catBusy) return
    setCatBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const res = await fetch(`/api/staff/categories/${id}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'فشل حذف التصنيف')
      setSuccess('تم حذف التصنيف')
      refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'فشل حذف التصنيف')
    } finally {
      setCatBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          icon="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="ابحث عن منتج…" aria-label="بحث المنتجات" className="max-w-xs"
        />
        <Segmented options={options} value={category} onChange={setCategory} ariaLabel="تصفية التصنيف" />
        {canEdit ? (
          <Button size="sm" className="ms-auto" onClick={openCreate}>
            <Icon name="plus" size={16} /> منتج جديد
          </Button>
        ) : null}
      </div>

      {success ? (
        <p role="status" className="rounded-md bg-success/10 px-3 py-2 text-sm text-success">{success}</p>
      ) : null}
      {error && !showForm ? (
        <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>
      ) : null}

      {canEdit && showForm ? (
        <Modal aria-label={draft.id ? 'تعديل منتج' : 'إضافة منتج'} className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClose={() => setShowForm(false)} dismissible={!saving}>
        <Card className="flex w-full max-w-3xl flex-col border-primary/40 max-h-[92dvh] rounded-b-none sm:rounded-b-xl overflow-hidden">
          <CardHeader className="sticky top-0 z-10 border-b bg-card/95 backdrop-blur px-4 py-3">
            <CardTitle>{draft.id ? 'تعديل منتج' : 'منتج جديد'}</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2 overflow-y-auto px-4 py-4 pb-24">
            {error && <p ref={formError} tabIndex={-1} role="alert" className="rounded border border-destructive p-3 text-sm text-destructive sm:col-span-2">{error}</p>}
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">الاسم</span>
              <Input
                value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="اسم المنتج" aria-label="اسم المنتج" maxLength={150}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Tax rate (%)</span>
              <Input type="number" inputMode="decimal" min="0" max="100" step="0.01"
                value={draft.taxRate} onChange={(e) => setDraft({ ...draft, taxRate: e.target.value })}
                aria-label="Tax rate" />
            </label>
            {!draft.id && canManageRecipe && <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Inventory mapping</span>
              <select value={draft.inventoryItemId} onChange={(e) => setDraft({ ...draft, inventoryItemId: e.target.value })}
                aria-label="Inventory mapping"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background">
                <option value="">No direct inventory item</option>
                {formInventoryItems.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>}
            {!draft.id && branches.length > 1 ? (
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-muted-foreground">الفرع</span>
                <select
                  value={createBranchId}
                  onChange={(e) => {
                    const branchId = e.target.value
                    const firstCategory = catalog.categories.find((item) => item.branchId === branchId)
                    setCreateBranchId(branchId)
                    setDraft((current) => ({ ...current, categoryId: firstCategory?.id ?? '', inventoryItemId: '' }))
                    void loadVariantAttributes(branchId).then((attrs) => { if (attrs) setDraft((current) => syncDraftVariants(attrs, { ...current, attributeIds: [], variants: [] })) })
                  }}
                  aria-label="فرع المنتج"
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
                >
                  <option value="">اختر الفرع…</option>
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </select>
              </label>
            ) : null}
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">السعر (ج.م)</span>
              <Input
                type="number" inputMode="decimal" step="0.01" min="0"
                value={draft.price} disabled={draft.variants.length > 0} onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                placeholder="0.00" aria-label="سعر المنتج"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">التصنيف</span>
              <select
                value={draft.categoryId} onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}
                aria-label="تصنيف المنتج"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
              >
                <option value="" disabled>اختر التصنيف…</option>
                {formCategories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input
                type="checkbox" checked={draft.isAvailable}
                onChange={(e) => setDraft({ ...draft, isAvailable: e.target.checked })}
                className="h-4 w-4 accent-[hsl(var(--primary))]"
              />
              <span className="text-muted-foreground">متاح للطلب</span>
            </label>
            <label className="flex flex-col gap-1 text-sm sm:col-span-2">
              <span className="text-muted-foreground">الوصف (اختياري)</span>
              <Input
                value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="وصف مختصر" aria-label="وصف المنتج" maxLength={500}
              />
            </label>
            {/* MODIFIERS_SECTION */}
            <div className="space-y-3 rounded-xl border border-amber-300/30 bg-amber-500/[0.03] p-4 sm:col-span-2">
              <div className="space-y-1">
                <p className="font-semibold">الإضافات (داخل المنتج)</p>
                <p className="text-xs text-muted-foreground">اختر مجموعات الإضافات التي تظهر لهذا المنتج أثناء الطلب (مثل: درجة السكر، نوع الحليب، إضافات). يمكنك إنشاء مجموعة وخياراتها من هنا ثم تفعيلها للمنتج.</p>
              </div>
              {(() => {
                const branch = draft.id ? (catalog.products.find((item) => item.id === draft.id)?.branchId ?? '') : createBranchId
                const groups = (catalog.modifierGroups ?? []).filter((g) => !branch || g.branchId === branch)
                return (
                  <>
                    <div className="rounded-lg border bg-background p-3 space-y-2">
                      <p className="text-sm font-medium">إنشاء مجموعة إضافات جديدة</p>
                      <div className="flex flex-wrap gap-2">
                        <Input value={draft.__newModGroupName ?? ''} onChange={(e) => setDraft((c)=>({...c,__newModGroupName:e.target.value}))} placeholder="مثال: درجة السكر" className="max-w-xs" disabled={variantBusy || !branch} />
                        <Button type="button" size="sm" variant="outline" disabled={variantBusy || !branch || !(draft.__newModGroupName ?? '').trim()} onClick={async () => {
                          const gname=(draft.__newModGroupName??'').trim(); if(!gname||!branch) return;
                          setVariantBusy(true); setError(null);
                          try{
                            const res=await fetch('/api/staff/product-modifiers',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'group.create',branchId:branch,name:gname,type:'single',isRequired:false,minSelections:0,maxSelections:1})});
                            const data=await res.json().catch(()=>({})); if(!res.ok) throw new Error(data?.error??'تعذر إنشاء المجموعة');
                            setDraft((c)=>({...c,__newModGroupName:''})); setSuccess('تم إنشاء مجموعة الإضافات'); refresh();
                          }catch(e){setError(e instanceof Error?e.message:'تعذر إنشاء المجموعة')}finally{setVariantBusy(false)}
                        }}>إضافة مجموعة</Button>
                      </div>
                    </div>
                    {groups.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد مجموعات إضافات لهذا الفرع بعد. أنشئ مجموعة من الأعلى.</p> : (
                      <div className="space-y-3">
                        {groups.map((group) => {
                          const checked = (draft.modifierGroupIds ?? []).includes(group.id)
                          return (
                            <div key={group.id} className={`rounded-lg border bg-background p-3 space-y-2 ${checked ? 'border-primary/50' : ''}`}>
                              <label className="flex items-center gap-2 font-medium text-sm cursor-pointer">
                                <input type="checkbox" checked={checked} onChange={() => setDraft((current) => ({ ...current, modifierGroupIds: checked ? (current.modifierGroupIds ?? []).filter((id) => id !== group.id) : [...(current.modifierGroupIds ?? []), group.id] }))} />
                                <span>{group.name}</span>
                                <span className="text-xs text-muted-foreground font-normal">({group.type === 'single' ? 'اختيار واحد' : 'متعدد'}{group.isRequired ? ' · إلزامية' : ''})</span>
                              </label>
                              <div className="flex flex-wrap gap-2">
                                {group.options.length ? group.options.map((opt) => <span key={opt.id} className="rounded border px-2 py-1 text-xs">{opt.label}{Number(opt.priceAdjustment) ? ` (${opt.priceAdjustment})` : ''}</span>) : <span className="text-xs text-muted-foreground">لا توجد خيارات بعد.</span>}
                              </div>
                              <div className="flex flex-wrap gap-2 items-center">
                                <Input value={(draft.__newModOpt?.[group.id]?.label) ?? ''} onChange={(e)=>setDraft((c)=>({...c,__newModOpt:{...(c.__newModOpt??{}),[group.id]:{...((c.__newModOpt??{})[group.id]??{label:'',price:'0'}),label:e.target.value}}}))} placeholder="خيار جديد لهذه المجموعة" className="h-8 max-w-xs" />
                                <Input type="number" step="0.01" value={(draft.__newModOpt?.[group.id]?.price) ?? '0'} onChange={(e)=>setDraft((c)=>({...c,__newModOpt:{...(c.__newModOpt??{}),[group.id]:{...((c.__newModOpt??{})[group.id]??{label:'',price:'0'}),price:e.target.value}}}))} className="h-8 w-28" aria-label="تعديل السعر" />
                                <Button type="button" size="sm" variant="outline" disabled={variantBusy || !((draft.__newModOpt?.[group.id]?.label) ?? '').trim()} onClick={async ()=>{
                                  const od=(draft.__newModOpt?.[group.id])??{label:'',price:'0'}; const label=(od.label||'').trim(); if(!label) return;
                                  setVariantBusy(true); setError(null);
                                  try{
                                    const res=await fetch('/api/staff/product-modifiers',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'option.create',groupId:group.id,label,priceAdjustment:Number(od.price||0),sortOrder:group.options.length})});
                                    const data=await res.json().catch(()=>({})); if(!res.ok) throw new Error(data?.error??'تعذر إضافة الخيار');
                                    setDraft((c)=>({...c,__newModOpt:{...(c.__newModOpt??{}),[group.id]:{label:'',price:'0'}}})); setSuccess('تمت إضافة الخيار'); refresh();
                                  }catch(e){setError(e instanceof Error?e.message:'تعذر إضافة الخيار')}finally{setVariantBusy(false)}
                                }}>إضافة خيار</Button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </>
                )
              })()}
            </div>
            <div className="space-y-4 rounded-xl border border-primary/25 bg-primary/[0.02] p-4 sm:col-span-2">
              <div className="space-y-1">
                <p className="font-semibold">المتغيرات (داخل المنتج)</p>
                <p className="text-xs text-muted-foreground">كل إعدادات المتغيرات تتم هنا أثناء إضافة/تعديل المنتج: أنشئ الخاصية وقيمها، اختر الخصائص المستخدمة، ثم أضف سعر كل متغير. اترك القسم فارغًا إذا كان المنتج بسيطًا بدون متغيرات.</p>
              </div>
              <div className="rounded-lg border bg-background p-3 space-y-2">
                <p className="text-sm font-medium">إضافة خاصية جديدة للفرع</p>
                <div className="flex flex-wrap gap-2">
                  <Input value={newAttrName} onChange={(e) => setNewAttrName(e.target.value)} placeholder="مثال: الحجم / اللون / النوع" className="max-w-xs" disabled={variantBusy || (!draft.id && !createBranchId)} />
                  <Button type="button" size="sm" variant="outline" disabled={variantBusy || !newAttrName.trim() || (!draft.id && !createBranchId)} onClick={() => void createAttributeInline()}>إضافة خاصية</Button>
                </div>
              </div>
              {variantAttributes.length === 0 ? (
                <p className="text-sm text-muted-foreground">لا توجد خصائص لهذا الفرع بعد. أضف خاصية وقيمها من الأعلى، ثم ستظهر هنا.</p>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm font-medium">اختر الخصائص المستخدمة لهذا المنتج</p>
                  <div className="flex flex-wrap gap-2">
                    {variantAttributes.map((attribute) => (
                      <label key={attribute.id} className="flex items-center gap-2 rounded border bg-background px-3 py-2 text-sm">
                        <input type="checkbox" checked={draft.attributeIds.includes(attribute.id)} onChange={(event) => setDraft((current) => {
                          const attributeIds = event.target.checked ? [...current.attributeIds, attribute.id] : current.attributeIds.filter((id) => id !== attribute.id)
                          return syncDraftVariants(variantAttributes, { ...current, attributeIds, variants: [] })
                        })} />
                        <span>{attribute.name}</span>
                        <span className="text-xs text-muted-foreground">({attribute.values.length} قيمة)</span>
                      </label>
                    ))}
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                    {draft.attributeIds.map((attributeId) => {
                      const attribute = variantAttributes.find((item) => item.id === attributeId)
                      if (!attribute) return null
                      return (
                        <div key={attributeId} className="rounded-lg border bg-background p-3 space-y-2">
                          <p className="text-sm font-medium">قيم «{attribute.name}»</p>
                          <p className="text-xs text-muted-foreground">{attribute.values.length ? attribute.values.map((value) => value.label).join('، ') : 'لا توجد قيم بعد.'}</p>
                          <div className="flex gap-2">
                            <Input value={newValueLabel[attributeId] ?? ''} onChange={(e) => setNewValueLabel((current) => ({ ...current, [attributeId]: e.target.value }))} placeholder={`قيمة جديدة لـ ${attribute.name}`} className="h-9" disabled={variantBusy} />
                            <Button type="button" size="sm" variant="outline" disabled={variantBusy || !(newValueLabel[attributeId] ?? '').trim()} onClick={() => void createValueInline(attributeId)}>إضافة</Button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              {draft.attributeIds.length > 0 ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={draft.attributeIds.some((id) => !(variantAttributes.find((attribute) => attribute.id === id)?.values.length))} onClick={() => setDraft((current) => ({ ...current, variants: [...current.variants, { valueIds: current.attributeIds.map((id) => variantAttributes.find((attribute) => attribute.id === id)?.values[0]?.id ?? ''), price: current.price, inventoryItemId: '' }] }))}><Icon name="plus" size={14} /> إضافة متغير</Button>
                    <p className="text-xs text-muted-foreground">كل صف يمثل متغيرًا (توليفة قيم) بسعر مستقل. السعر الأساسي يُستخدم كمرجع فقط عند وجود متغيرات.</p>
                  </div>
                  {draft.variants.map((variant, index) => (
                    <div key={index} className="grid gap-2 rounded-lg border bg-background p-3 md:grid-cols-[1fr_10rem_auto]">
                      <div className="grid gap-2 sm:grid-cols-2">
                        {draft.attributeIds.map((attributeId, valueIndex) => {
                          const attribute = variantAttributes.find((item) => item.id === attributeId)
                          return (
                            <label key={attributeId} className="flex flex-col gap-1 text-sm">
                              <span className="text-muted-foreground">{attribute?.name}</span>
                              <select value={variant.valueIds[valueIndex] ?? ''} onChange={(event) => setDraft((current) => ({ ...current, variants: current.variants.map((item, itemIndex) => itemIndex !== index ? item : { ...item, valueIds: item.valueIds.map((value, currentIndex) => currentIndex === valueIndex ? event.target.value : value) }) }))} className="h-10 rounded border bg-background px-2 text-sm">
                                <option value="">اختر {attribute?.name}</option>
                                {attribute?.values.map((value) => <option key={value.id} value={value.id}>{value.label}</option>)}
                              </select>
                            </label>
                          )
                        })}
                      </div>
                      <label className="flex flex-col gap-1 text-sm">
                        <span className="text-muted-foreground">سعر المتغير</span>
                        <Input type="number" min="0.01" step="0.01" value={variant.price} onChange={(event) => setDraft((current) => ({ ...current, variants: current.variants.map((item, itemIndex) => itemIndex === index ? { ...item, price: event.target.value } : item) }))} aria-label="سعر المتغير" />
                      </label>
                      <div className="flex items-end">
                        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setDraft((current) => ({ ...current, variants: current.variants.filter((_, itemIndex) => itemIndex !== index) }))}>حذف</Button>
                      </div>
                    </div>
                  ))}
                  {draft.variants.length === 0 ? <p className="text-sm text-muted-foreground">لم تضف متغيرات بعد. المنتج سيُحفظ كمنتج بسيط ما لم تضف متغيرًا واحدًا على الأقل بسعر.</p> : null}
                </div>
              ) : null}
            </div>
            <div className="sticky bottom-0 z-10 -mx-4 mt-2 flex items-center justify-end gap-2 border-t bg-card/95 px-4 py-3 backdrop-blur sm:col-span-2">
              <Button size="sm" disabled={saving} onClick={saveProduct}>
                <Icon name="check" size={16} /> {saving ? 'جاري الحفظ…' : 'حفظ'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setShowForm(false)} disabled={saving}>
                إلغاء
              </Button>
            </div>
          </CardContent>
        </Card>
        </Modal>
      ) : null}

      {canCreateCategories ? (
        <Card>
          <CardHeader>
            <CardTitle>التصنيفات</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={newCategory} onChange={(e) => setNewCategory(e.target.value)}
                placeholder="تصنيف جديد…" aria-label="اسم تصنيف جديد" maxLength={100} className="max-w-xs"
              />
              <Button size="sm" variant="outline" disabled={catBusy || !newCategory.trim() || (branches.length > 1 && !createBranchId)} onClick={addCategory}>
                <Icon name="plus" size={16} /> إضافة
              </Button>
            </div>
            {branches.length > 1 ? (
              <label className="flex max-w-xs flex-col gap-1 text-sm">
                <span className="text-muted-foreground">الفرع</span>
                <select value={createBranchId} onChange={(e) => setCreateBranchId(e.target.value)} aria-label="فرع التصنيف"
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground">
                  <option value="">اختر الفرع…</option>
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </select>
              </label>
            ) : null}
            {catalog.categories.length === 0 ? (
              <p className="text-sm text-muted-foreground">لا توجد تصنيفات بعد.</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {catalog.categories.map((c) => (
                  <li key={c.id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-sm">
                    <span className="text-foreground">{c.name}</span>
                    <Badge tone="muted">{c.productsCount}</Badge>
                    {canManageCategories ? <button
                      type="button" onClick={() => deleteCategory(c.id)} disabled={catBusy}
                      aria-label={`حذف تصنيف ${c.name}`}
                      className="text-muted-foreground hover:text-destructive disabled:opacity-50"
                    >
                      <Icon name="trash" size={14} />
                    </button> : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      ) : null}

      {recipeProduct && <ProductRecipeModal product={recipeProduct} onClose={() => setRecipeProduct(null)} onSaved={refresh} />}
      {rows.length === 0 ? (
        <EmptyState icon="products" title="لا توجد منتجات مطابقة" description="جرّب بحثاً أو تصنيفاً آخر." />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((p) => (
            <Card key={p.id} className={cn(!p.isAvailable && 'opacity-70')}>
              <CardHeader className="flex-row items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                  <CardTitle className="truncate text-base">{p.name}</CardTitle>
                  <span className="text-xs text-muted-foreground">{p.categoryName}</span>
                </div>
                <Badge tone={p.isAvailable ? 'success' : 'muted'}>
                  {p.isAvailable ? 'متاح' : 'غير متاح'}
                </Badge>
              </CardHeader>
              <CardContent className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-base font-bold text-primary">{formatCurrency(Number(p.price))}</span>
                {canEdit || canToggle || canManageRecipe ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {canManageRecipe && <Button size="sm" variant="outline" aria-label={`الريسبي والمخزون: ${p.name}`} onClick={() => setRecipeProduct(p)}>الريسبي والمخزون</Button>}
                    {canEdit ? (
                      <Button
                        size="sm" variant="ghost" onClick={() => openEdit(p)}
                        aria-label={`تعديل ${p.name}`}
                      >
                        <Icon name="settings" size={14} /> تعديل
                      </Button>
                    ) : null}
                    {canToggle ? (
                      <Button
                        size="sm" variant="outline" disabled={pendingId === p.id}
                        onClick={() => toggle(p.id)}
                      >
                        <Icon name={p.isAvailable ? 'close' : 'check'} size={14} />
                        {pendingId === p.id ? 'جاري الحفظ…' : p.isAvailable ? 'إخفاء' : 'إظهار'}
                      </Button>
                    ) : null}
                    {canEdit ? (
                      <Button size="sm" variant="ghost" disabled={archivingId === p.id} onClick={() => archiveProduct(p.id)}>
                        <Icon name="trash" size={14} /> {archivingId === p.id ? 'Archiving…' : 'Archive'}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
