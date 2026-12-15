import { NextRequest } from 'next/server'
import { z } from 'zod'
import { withErrorHandler, parseBody, jsonOk, jsonError, friendlyDbError } from '@/lib/api'
import { apiRequireOrg } from '@/lib/auth/guards'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { todayIn } from '@/lib/time'
import { invoiceWriteSchema, resolvePaidAt, payoutColumns } from './status-fields'
import { computeTotals, normalizeItems, normalizeDeductions } from '@/lib/invoice'
import { sendInvoiceEmail } from '@/lib/invoice-email'
import { audit } from '@/lib/audit'

type InvoiceInput = z.infer<typeof invoiceWriteSchema>
type ServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>

export const dynamic = 'force-dynamic'

/**
 * Create an invoice.
 *
 * Totals are RECOMPUTED here from the line items rather than accepted from the
 * client. The form shows a live preview using the same helper, so the numbers
 * always agree — but the stored figure is the one this server derived.
 */
async function handlePOST(request: NextRequest) {
  const gate = await apiRequireOrg()
  if (!gate.ok) return gate.response
  const { ctx } = gate

  const input = await parseBody(request, invoiceWriteSchema)
  // "Paid" means fully collected: the amount received follows the total rather
  // than leaving a paid invoice with a balance still showing.
  const draftTotals = computeTotals(input.items, input.taxPercent, 0, input.deductions)
  const amountPaid = input.status === 'paid' ? draftTotals.total : input.amountPaid
  const totals = computeTotals(input.items, input.taxPercent, amountPaid, input.deductions)
  const today = todayIn(ctx.tenant.timezone)

  const supabase = await createSupabaseServerClient()

  const { data, error } = await supabase
    .from('invoices')
    .insert({
      tenant_id: ctx.tenantId,
      invoice_number: input.invoiceNumber,
      invoice_type: input.invoiceType,
      // The printed format chosen in the form (modern by default, or VDart).
      // Invoices generated from an employee's timesheets keep 'classic'.
      layout: input.layout,
      bill_to: input.billTo,
      subject: input.subject,
      payment_details: input.paymentDetails,
      items: normalizeItems(input.items),
      deductions: normalizeDeductions(input.deductions),
      currency: input.currency,
      subtotal: totals.subtotal,
      tax_percent: input.taxPercent,
      total: totals.total,
      amount_paid: amountPaid,
      balance_due: totals.balanceDue,
      status: input.status,
      paid_at: resolvePaidAt(input.status, input.paidAt, null, today),
      issue_date: input.issueDate,
      due_date: input.dueDate ?? null,
      notes: input.notes,
      vendor_id: input.vendorId ?? null,
      ...payoutColumns(input),
      created_by: ctx.userId,
    })
    .select('id, invoice_number')
    .single()

  if (error) {
    if (error.code === '23505') {
      return jsonError('You already have an invoice with that number.', 409)
    }
    return jsonError(friendlyDbError(error), 400)
  }

  await audit({
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    actorEmail: ctx.email,
    action: 'invoice.created',
    entity: 'invoices',
    entityId: data.id,
    meta: { invoiceNumber: data.invoice_number, total: totals.total },
    request,
  })

  await maybeAutoEmailInvoice(supabase, ctx, input, {
    id: data.id,
    invoiceNumber: data.invoice_number,
    subtotal: totals.subtotal,
    total: totals.total,
    amountPaid,
    balanceDue: totals.balanceDue,
  })

  return jsonOk({ id: data.id }, 201)
}

/**
 * Fire off the auto-email if the workspace and this invoice agree one is
 * wanted. Deliberately after the audit log and outside the insert path: the
 * invoice already exists, so an email failure cannot roll it back. The
 * recipient is chosen in this order: the per-invoice `billTo.email`, then the
 * vendor's primary email if the invoice names one.
 */
async function maybeAutoEmailInvoice(
  supabase: ServerClient,
  ctx: { tenantId: string; tenant: { name: string; primaryColor: string | null } },
  input: InvoiceInput,
  snapshot: {
    id: string
    invoiceNumber: string
    subtotal: number
    total: number
    amountPaid: number
    balanceDue: number
  }
) {
  try {
    const { data: tenant } = await supabase
      .from('tenants')
      .select('auto_email_invoices, invoice_payment_details')
      .eq('id', ctx.tenantId)
      .maybeSingle()

    const workspaceWants = Boolean(tenant?.auto_email_invoices)
    const override = input.autoEmail
    const send = override === true ? true : override === false ? false : workspaceWants
    if (!send) return

    let recipient = (input.billTo.email ?? '').trim()
    if (!recipient && input.vendorId) {
      const { data: vendor } = await supabase
        .from('vendors')
        .select('email')
        .eq('id', input.vendorId)
        .eq('tenant_id', ctx.tenantId)
        .maybeSingle()
      recipient = (vendor?.email ?? '').trim()
    }
    if (!recipient) {
      console.warn('[invoice.auto_email] no recipient — skipped', {
        invoiceId: snapshot.id,
      })
      return
    }

    const result = await sendInvoiceEmail({
      to: recipient,
      orgName: ctx.tenant.name,
      brandColor: ctx.tenant.primaryColor,
      invoiceNumber: snapshot.invoiceNumber,
      issueDate: input.issueDate,
      dueDate: input.dueDate ?? null,
      currency: input.currency,
      billTo: { name: input.billTo.name, address: input.billTo.address ?? null },
      items: normalizeItems(input.items),
      deductions: normalizeDeductions(input.deductions),
      subtotal: snapshot.subtotal,
      taxPercent: input.taxPercent,
      total: snapshot.total,
      amountPaid: snapshot.amountPaid,
      balanceDue: snapshot.balanceDue,
      paymentDetails: input.paymentDetails ?? tenant?.invoice_payment_details ?? null,
      notes: input.notes ?? null,
    })
    if (!result.ok) {
      console.error('[invoice.auto_email] send failed', {
        invoiceId: snapshot.id,
        error: result.error,
      })
    }
  } catch (err) {
    console.error('[invoice.auto_email] threw', err)
  }
}

export const POST = withErrorHandler(handlePOST)
