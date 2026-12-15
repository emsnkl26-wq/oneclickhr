import { NextRequest } from 'next/server'
import { withErrorHandler, parseBody, jsonOk, jsonError, friendlyDbError } from '@/lib/api'
import { apiRequireOrg } from '@/lib/auth/guards'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { invoiceFromTimesheetsSchema } from '@/lib/schemas'
import { billToAddressText, computeTotals, normalizeItems, suggestInvoiceNumber } from '@/lib/invoice'
import { sendInvoiceEmail } from '@/lib/invoice-email'
import { serviceLines, splitHours, type BillableWeek } from '@/lib/billing'
import { addDays } from '@/lib/time'
import { audit } from '@/lib/audit'
import type { RateUnit } from '@/types/db'

export const dynamic = 'force-dynamic'

/**
 * Turn approved weeks into an invoice for the vendor.
 *
 * ORG-ONLY, and that is not a formality: this handler reads `bill_rate` out of
 * `employee_assignments`, which is the number the whole of 022 exists to keep
 * away from employees. `apiRequireOrg()` is the only thing standing between a
 * session and that column, because the service role is not used here — the
 * caller's own client is, so RLS applies underneath the guard as well.
 *
 * FIVE THINGS ARE CHECKED, and each one is a different way of getting a wrong
 * invoice rather than a failed one:
 *
 *   1. Every week is APPROVED. Billing an unreviewed week bills hours nobody
 *      has agreed to.
 *   2. Every week is UNBILLED. `timesheets.invoice_id` plus its unique index
 *      (024) is the real guarantee; this is the friendly half.
 *   3. Every week belongs to the SAME VENDOR. An invoice goes to one company.
 *   4. Every week has an ASSIGNMENT with a bill rate. No rate, no line, and
 *      saying so beats inventing a zero.
 *   5. Nothing crosses the tenant boundary — enforced by RLS, restated by the
 *      explicit filter, and made structurally impossible by 018's composite
 *      foreign keys.
 *
 * ORDER MATTERS AT THE END. The invoice is inserted first, then the timesheets
 * are stamped with its id. If the stamp fails the invoice is DELETED, because
 * an invoice whose weeks are still marked billable is one that will be raised
 * twice — and a vendor billed twice is worse than an org that has to click
 * Generate again.
 */
async function handlePOST(request: NextRequest) {
  const gate = await apiRequireOrg()
  if (!gate.ok) return gate.response
  const { ctx } = gate

  const input = await parseBody(request, invoiceFromTimesheetsSchema)
  const supabase = await createSupabaseServerClient()

  // Deduplicated: the same id twice would otherwise bill the same week twice on
  // the same invoice, and the "already invoiced" check below would not catch it
  // because neither copy is stamped yet.
  const ids = Array.from(new Set(input.timesheetIds))

  const { data: sheets, error: loadError } = await supabase
    .from('timesheets')
    .select(
      'id, code, week_start, week_end, status, billable_hours, overtime_hours, approved_overtime_hours, pay_amount, pay_currency, invoice_id, vendor_id, client_id, assignment_id, employee_id, employee:profiles!timesheets_employee_id_fkey(full_name, email, designation)'
    )
    .in('id', ids)
    .eq('tenant_id', ctx.tenantId)

  if (loadError) return jsonError(friendlyDbError(loadError), 400)

  const rows = (sheets ?? []) as unknown as Array<{
    id: string
    code: string
    week_start: string
    week_end: string
    status: string
    billable_hours: number | string
    overtime_hours: number | string | null
    approved_overtime_hours: number | string | null
    pay_amount: number | string | null
    pay_currency: string | null
    invoice_id: string | null
    vendor_id: string | null
    client_id: string | null
    assignment_id: string | null
    employee_id: string
    employee: { full_name: string | null; email: string | null; designation: string | null } | null
  }>

  if (rows.length !== ids.length) {
    return jsonError('One of those timesheets could not be found.', 404)
  }

  const notApproved = rows.filter((row) => row.status !== 'approved')
  if (notApproved.length) {
    return jsonError(
      `${notApproved.map((r) => r.code).join(', ')} ${notApproved.length === 1 ? 'has' : 'have'} not been approved yet.`,
      409
    )
  }

  const alreadyBilled = rows.filter((row) => row.invoice_id)
  if (alreadyBilled.length) {
    return jsonError(
      `${alreadyBilled.map((r) => r.code).join(', ')} ${alreadyBilled.length === 1 ? 'has' : 'have'} already been invoiced.`,
      409
    )
  }

  const vendorIds = new Set(rows.map((row) => row.vendor_id))
  if (vendorIds.size > 1) {
    return jsonError(
      'Those timesheets are for different vendors. An invoice goes to one vendor, so generate one per vendor.',
      400
    )
  }

  const vendorId = rows[0].vendor_id
  if (!vendorId) {
    return jsonError(
      'Those timesheets are not linked to a vendor, so there is nobody to invoice. Set the placement on the employee first.',
      400
    )
  }

  const missingAssignment = rows.filter((row) => !row.assignment_id)
  if (missingAssignment.length) {
    return jsonError(
      `${missingAssignment.map((r) => r.code).join(', ')} ${missingAssignment.length === 1 ? 'has' : 'have'} no placement, so there is no rate to bill at.`,
      400
    )
  }

  /*
   * The rates. Read per assignment rather than per timesheet, because several
   * weeks of the same placement share one rate and a person can legitimately be
   * on two placements with the same vendor at different rates.
   */
  const assignmentIds = Array.from(new Set(rows.map((row) => row.assignment_id!)))
  const { data: assignments, error: rateError } = await supabase
    .from('employee_assignments')
    .select('id, bill_rate, bill_currency, rate_unit, overtime_bill_multiplier')
    .in('id', assignmentIds)
    .eq('tenant_id', ctx.tenantId)

  if (rateError) return jsonError(friendlyDbError(rateError), 400)

  const rateById = new Map(
    (assignments ?? []).map((row) => [
      row.id as string,
      {
        billRate: row.bill_rate == null ? null : Number(row.bill_rate),
        currency: row.bill_currency as string,
        unit: row.rate_unit as RateUnit,
        overtimeMultiplier: Number(row.overtime_bill_multiplier ?? 1.5),
      },
    ])
  )

  const unrated = rows.filter((row) => rateById.get(row.assignment_id!)?.billRate == null)
  if (unrated.length) {
    return jsonError(
      `There is no bill rate on the placement behind ${unrated.map((r) => r.code).join(', ')}. Add one before invoicing.`,
      400
    )
  }

  // One invoice, one currency. Mixed currencies would need a conversion rate
  // this product does not hold, and summing them regardless would be a lie.
  const currencies = new Set(assignmentIds.map((id) => rateById.get(id)!.currency))
  if (currencies.size > 1) {
    return jsonError(
      'Those placements bill in different currencies, so they cannot go on one invoice.',
      400
    )
  }
  const currency = rateById.get(assignmentIds[0])!.currency

  /*
   * Lines, grouped by assignment so each group is billed at its own rate, and
   * CONSOLIDATED — one "Services rendered for the month of …" line per
   * placement rather than one per week, which is how the invoice reads on paper.
   * The weeks themselves stay linked through `timesheets.invoice_id`. A week
   * with no billable hours contributes nothing — see `serviceLines`.
   */
  const employeeIds = new Set(rows.map((row) => row.employee_id))
  const items = assignmentIds.flatMap((assignmentId) => {
    const rate = rateById.get(assignmentId)!
    const group = rows.filter((row) => row.assignment_id === assignmentId)
    /*
     * Overtime (049): the regular hours bill at the rate, the APPROVED overtime
     * on a line of its own at rate × the placement's overtime multiplier, and
     * overtime the reviewer declined is not billed — the same split the pay
     * was fixed from at approval (`splitHours`).
     *
     * Whether overtime applied is read from the DECISION recorded at approval
     * (`approved_overtime_hours` is null when it did not), not re-derived from
     * the placement's eligibility today — an eligibility toggled since must not
     * bill a week differently from how it was paid.
     */
    const applies = rate.unit === 'hour'
    const weeks: BillableWeek[] = group.map((row) => {
      const split = splitHours(
        Number(row.billable_hours),
        Number(row.overtime_hours ?? 0),
        applies && row.approved_overtime_hours != null ? Number(row.approved_overtime_hours) : null
      )
      return {
        id: row.id,
        code: row.code,
        weekStart: row.week_start,
        weekEnd: row.week_end,
        billableHours: split.regular,
        overtimeHours: split.overtime,
        employeeName: row.employee?.full_name || row.employee?.email || 'Employee',
      }
    })
    return serviceLines(weeks, rate.billRate!, rate.unit, {
      role: group[0].employee?.designation ?? null,
      withName: employeeIds.size > 1,
      overtimeMultiplier: rate.overtimeMultiplier,
    })
  })

  // "FOR: AI/ML ENGINEER - TEJASWINI GARIKIPATI" — only when the invoice is for
  // one person; an invoice covering several names each line instead.
  const person = rows[0].employee
  const subject =
    employeeIds.size === 1 && person
      ? [person.designation, person.full_name || person.email].filter(Boolean).join(' - ') || null
      : null

  if (!items.length) {
    return jsonError('Those weeks have no billable hours, so there is nothing to invoice.', 400)
  }

  // Who is being billed, and on what terms.
  const { data: vendor } = await supabase
    .from('vendors')
    .select('id, name, email, address, payment_terms_days')
    .eq('id', vendorId)
    .eq('tenant_id', ctx.tenantId)
    .maybeSingle()

  if (!vendor) return jsonError('That vendor could not be found.', 404)

  const address = (vendor.address ?? {}) as Record<string, string | undefined>
  const issueDate = input.issueDate ?? new Date().toISOString().slice(0, 10)
  const dueDate =
    input.dueDate ?? addDays(issueDate, Number(vendor.payment_terms_days ?? 30))

  const billToAddress = billToAddressText(address)

  const [{ data: existing }, { data: tenant }] = await Promise.all([
    input.invoiceNumber
      ? Promise.resolve({ data: [] as Array<{ invoice_number: string }> })
      : supabase
          .from('invoices')
          .select('invoice_number')
          .eq('tenant_id', ctx.tenantId)
          .order('created_at', { ascending: false })
          .limit(200),
    supabase
      .from('tenants')
      .select('org_code, invoice_payment_details, auto_email_invoices')
      .eq('id', ctx.tenantId)
      .maybeSingle(),
  ])

  // Advisory, exactly as in the manual create path: `UNIQUE(tenant_id,
  // invoice_number)` is the guarantee, and a clash comes back as a 409 the
  // caller retries.
  const invoiceNumber =
    input.invoiceNumber ||
    suggestInvoiceNumber((existing ?? []).map((row) => row.invoice_number), tenant?.org_code)

  const totals = computeTotals(items, input.taxPercent, 0)

  /*
   * The payout side (043). The vendor is billed in `currency`; the person is
   * paid in whatever their placement pays in — often a different one (billed
   * USD, paid INR). Each week's pay was fixed at approval, so this is a sum of
   * those snapshots, recorded only when it is one person, every week has a
   * figure, and they share a currency. Anything less would be a guess.
   */
  const payCurrencies = new Set(rows.map((row) => row.pay_currency))
  const payout =
    employeeIds.size === 1 &&
    payCurrencies.size === 1 &&
    rows.every((row) => row.pay_amount != null && row.pay_currency)
      ? {
          amount:
            Math.round(rows.reduce((sum, row) => sum + Number(row.pay_amount) * 100, 0)) / 100,
          currency: rows[0].pay_currency!,
        }
      : null

  const periodStart = rows.reduce((min, r) => (r.week_start < min ? r.week_start : min), rows[0].week_start)
  const periodEnd = rows.reduce((max, r) => (r.week_end > max ? r.week_end : max), rows[0].week_end)

  const { data: invoice, error: insertError } = await supabase
    .from('invoices')
    .insert({
      tenant_id: ctx.tenantId,
      vendor_id: vendorId,
      client_id: rows[0].client_id,
      period_start: periodStart,
      period_end: periodEnd,
      invoice_number: invoiceNumber,
      // Always normal: this route only ever bills approved timesheet weeks,
      // and a freelancer invoice by definition has none — see 046.
      invoice_type: 'normal',
      bill_to: {
        name: vendor.name,
        email: vendor.email ?? undefined,
        address: billToAddress || undefined,
      },
      subject,
      // Snapshotted, so a later change of bank never rewrites a sent invoice.
      payment_details: tenant?.invoice_payment_details ?? null,
      items: normalizeItems(items),
      currency,
      subtotal: totals.subtotal,
      tax_percent: input.taxPercent,
      total: totals.total,
      amount_paid: 0,
      balance_due: totals.balanceDue,
      status: 'draft',
      issue_date: issueDate,
      due_date: dueDate,
      notes: input.notes,
      employee_id: employeeIds.size === 1 ? rows[0].employee_id : null,
      payout_amount: payout?.amount ?? null,
      payout_currency: payout?.currency ?? null,
      created_by: ctx.userId,
    })
    .select('id, invoice_number')
    .single()

  if (insertError) {
    if (insertError.code === '23505') {
      return jsonError('You already have an invoice with that number.', 409)
    }
    return jsonError(friendlyDbError(insertError), 400)
  }

  /*
   * Stamp the weeks as billed. `.is('invoice_id', null)` makes this the atomic
   * claim: two people generating at once, the second update matches no rows and
   * we roll the duplicate invoice back rather than bill the vendor twice.
   */
  const { data: stamped, error: stampError } = await supabase
    .from('timesheets')
    .update({ invoice_id: invoice.id, invoiced_at: new Date().toISOString() })
    .in('id', ids)
    .eq('tenant_id', ctx.tenantId)
    .is('invoice_id', null)
    .select('id')

  if (stampError || (stamped ?? []).length !== ids.length) {
    await supabase.from('invoices').delete().eq('id', invoice.id).eq('tenant_id', ctx.tenantId)
    console.error('[invoices/from-timesheets] rolled back', stampError?.message)
    return jsonError(
      'Those timesheets were invoiced by someone else a moment ago. Reload and try again.',
      409
    )
  }

  await audit({
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    actorEmail: ctx.email,
    action: 'invoice.generated_from_timesheets',
    entity: 'invoices',
    entityId: invoice.id,
    meta: {
      invoiceNumber: invoice.invoice_number,
      total: totals.total,
      currency,
      timesheets: rows.map((row) => row.code),
    },
    request,
  })

  // 067: auto-email the vendor when the workspace is opted in. Non-fatal,
  // same as on the manual create path — the invoice is already saved.
  if (tenant?.auto_email_invoices) {
    const to = (vendor.email ?? '').trim()
    if (to) {
      try {
        const result = await sendInvoiceEmail({
          to,
          orgName: ctx.tenant.name,
          brandColor: ctx.tenant.primaryColor,
          invoiceNumber: invoice.invoice_number,
          issueDate,
          dueDate,
          currency,
          billTo: { name: vendor.name, address: billToAddress || null },
          items: normalizeItems(items),
          subtotal: totals.subtotal,
          taxPercent: input.taxPercent,
          total: totals.total,
          amountPaid: 0,
          balanceDue: totals.balanceDue,
          paymentDetails: tenant?.invoice_payment_details ?? null,
          notes: input.notes ?? null,
        })
        if (!result.ok) {
          console.error('[invoices/from-timesheets] auto-email failed', result.error)
        }
      } catch (err) {
        console.error('[invoices/from-timesheets] auto-email threw', err)
      }
    }
  }

  return jsonOk({ id: invoice.id, invoiceNumber: invoice.invoice_number, total: totals.total }, 201)
}

export const POST = withErrorHandler(handlePOST)
