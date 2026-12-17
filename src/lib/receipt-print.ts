type Trigger = 'paid-list' | 'invoice' | 'payment' | 'manual'

export function receiptRequest(invoiceId: string, source: Trigger, cashierId?: string) {
  const request = {
    operationId: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    invoiceId,
    cashierId,
    source,
    // One browser document. Copy selection belongs to the workstation.
    requestedCopies: 1,
    submittedAt: null as string | null,
    finished: false,
  }
  logReceipt(request, 'requested')
  return request
}

export type ReceiptRequest = ReturnType<typeof receiptRequest>
type Status = 'requested' | 'duplicate-suppressed' | 'fetch-failed' | 'cancelled' |
  'browser-call' | 'dialog-ended' | 'submission-error' | 'unknown'

export function logReceipt(job: ReceiptRequest, status: Status) {
  const terminal = !['requested', 'duplicate-suppressed', 'browser-call'].includes(status)
  if (terminal) job.finished = true
  console.info('receipt.print', {
    ...job, status, timestamp: new Date().toISOString(),
    submittedCopies: job.submittedAt && status !== 'submission-error' ? 1 : 0,
    printerAcknowledgement: 'unavailable',
  })
}

// Browser print events have no job identifier. Keep a single owner per document.
let active: ReceiptRequest | undefined

export function submitReceipt(job: ReceiptRequest, preview: HTMLElement, done: (uncertain: boolean) => void) {
  if (active || job.finished || job.submittedAt) {
    logReceipt(job, 'duplicate-suppressed')
    done(true)
    return
  }
  // The fixed preview can repeat on every sheet when the workspace paginates.
  // Freeze just the rendered receipt in normal flow, outside the top layer.
  const target = document.createElement('div')
  target.className = 'hidden'
  target.dataset.thermalTarget = job.operationId
  const sheet = preview.cloneNode(true) as HTMLElement
  delete sheet.dataset.thermalPreview
  sheet.dataset.thermalReceipt = ''
  target.append(sheet)
  active = job
  document.body.append(target)
  document.body.classList.add('skoon-thermal-printing')
  function finish(status: 'dialog-ended' | 'submission-error' | 'unknown') {
    if (active !== job) return
    window.removeEventListener('afterprint', afterPrint)
    window.clearTimeout(timeout)
    target.remove()
    document.body.classList.remove('skoon-thermal-printing')
    active = undefined
    logReceipt(job, status)
    done(status !== 'dialog-ended')
  }
  const afterPrint = () => finish('dialog-ended')
  window.addEventListener('afterprint', afterPrint)
  const timeout = window.setTimeout(() => finish('unknown'), 60000)
  // Consume before invoking the browser, even if it throws or never acknowledges.
  job.submittedAt = new Date().toISOString()
  logReceipt(job, 'browser-call')
  try {
    window.print()
  } catch {
    finish('submission-error')
  }
  return () => finish('unknown')
}
