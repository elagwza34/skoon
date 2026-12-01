'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { ROLE } from '@/lib/authz'
import { customerContactSchema } from '@/lib/customer-contact'
import { prisma } from '@/lib/prisma'
import { getStaffSession } from '@/lib/session'

export async function addManualCustomer(form: FormData) {
  const session = await getStaffSession()
  if (session?.role !== ROLE.OWNER) return { error: 'إضافة العملاء متاحة للأونر فقط.' }

  const contact = customerContactSchema.safeParse(Object.fromEntries(form))
  if (!contact.success) return { error: 'اكتب اسم العميل ورقم هاتف صحيح.' }

  try {
    const { name, phone } = contact.data
    await prisma.manualCustomer.upsert({
      where: { phone_name: { name, phone } },
      create: { name, phone },
      update: { deleted: false },
    })
  } catch {
    return { error: 'تعذّر حفظ العميل. حاول مرة أخرى.' }
  }

  revalidatePath('/customers')
  return { success: 'تم حفظ العميل.' }
}

const deleteCustomerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  phone: z.string().max(30).nullable(),
})

export async function deleteCustomer(input: { name: string; phone: string | null }) {
  const session = await getStaffSession()
  if (session?.role !== ROLE.OWNER) return { error: 'حذف العملاء متاح للأونر فقط.' }

  const parsed = deleteCustomerSchema.safeParse(input)
  if (!parsed.success) return { error: 'تعذّر التعرّف على العميل.' }
  const { name, phone: customerPhone } = parsed.data
  const phone = customerPhone ?? ''

  try {
    await prisma.manualCustomer.upsert({
      where: { phone_name: { name, phone } },
      create: { name, phone, deleted: true },
      update: { deleted: true },
    })
  } catch {
    return { error: 'تعذّر حذف العميل. حاول مرة أخرى.' }
  }

  revalidatePath('/customers')
  return { success: true }
}

const occasionSchema = customerContactSchema.extend({
  occasion: z.string().trim().min(1).max(60),
  date: z.string().date(),
  time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/),
  guests: z.coerce.number().int().min(1).max(1000),
  notes: z.string().trim().max(1000),
})

const cairoClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short',
})

export async function submitOccasionRequest(form: FormData) {
  const parsed = occasionSchema.safeParse(Object.fromEntries(form))
  if (!parsed.success) return { error: 'راجع بيانات التواصل والموعد وعدد الضيوف.' }

  const { date, time, notes, ...request } = parsed.data
  if (`${date} ${time}` <= cairoClock.format(new Date())) {
    return { error: 'اختَر موعدًا في المستقبل بتوقيت القاهرة.' }
  }

  // Store the requested Cairo wall time in a PostgreSQL timestamp without time zone.
  const scheduledAt = new Date(`${date}T${time}:00Z`)
  try {
    const result = await prisma.occasionRequest.createMany({
      data: { ...request, scheduledAt, notes: notes || null },
      skipDuplicates: true,
    })
    if (!result.count) return { success: 'سبق إرسال طلب لنفس الرقم والمناسبة والموعد.' }
  } catch {
    return { error: 'تعذّر إرسال الطلب. حاول مرة أخرى.' }
  }

  revalidatePath('/owner')
  return { success: 'تم إرسال طلب المناسبة. سنتواصل معك لتأكيد الحجز.' }
}
