import 'server-only'

/**
 * Deliver a just-created invoice to its Bill To contact (or the vendor
 * fallback) as an email, when the workspace has that toggle on or the
 * invoice form opted in.
 *
 * The PDF is a client-only artefact (src/lib/invoice-pdf.ts), so this email
 * carries the figures in-line instead of attaching a file: the recipient sees
 * the full breakdown without needing a sign-in, and the org can still send
 * the printed PDF afterwards. Failures never bubble up — the invoice has
 * already been saved, and losing an email is a notice, not a data loss.
 */
import { sendEmail } from '@/lib/email'
import { layout, esc } from '@/lib/email-layout'
import { brandColorOrDefault } from '@/lib/brand'
import { invoiceDate, invoiceMoney } from '@/lib/invoice'
import type { InvoiceItem, InvoiceDeduction } from '@/types/db'

interface InvoiceEmailArgs {
  to: string
  bcc?: string[]
  orgName: string
  brandColor?: string | null
  invoiceNumber: string
  issueDate: string
  dueDate?: string | null
  currency: string
  billTo: { name: string; address?: string | null }
  items: InvoiceItem[]
  deductions?: InvoiceDeduction[]
  subtotal: number
  taxPercent: number
  total: number
  amountPaid?: number
  balanceDue: number
  paymentDetails?: string | null
  notes?: string | null
}

export async function sendInvoiceEmail(args: InvoiceEmailArgs) {
  const brand = brandColorOrDefault(args.brandColor ?? undefined)
  const rows = args.items
    .map(
      (item) => `
      <tr>
        <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0;font-size:13px;">${esc(item.description || '')}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0;font-size:13px;text-align:right;">${esc(String(item.quantity ?? ''))}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0;font-size:13px;text-align:right;">${esc(invoiceMoney(Number(item.rate ?? 0), args.currency))}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #E2E8F0;font-size:13px;text-align:right;">${esc(invoiceMoney(Number(item.amount ?? 0), args.currency))}</td>
      </tr>`
    )
    .join('')

  const deductionRows = (args.deductions ?? [])
    .map(
      (d) => `
      <tr>
        <td style="padding:6px 10px;font-size:13px;color:#64748B;" colspan="3">${esc(d.label || 'Deduction')}</td>
        <td style="padding:6px 10px;font-size:13px;text-align:right;color:#64748B;">&minus; ${esc(invoiceMoney(Number(d.amount ?? 0), args.currency))}</td>
      </tr>`
    )
    .join('')

  const html = layout(
    `
    <h1 style="margin:0 0 14px;font-size:21px;font-weight:700;letter-spacing:-0.3px;">Invoice ${esc(args.invoiceNumber)}</h1>
    <p style="margin:0 0 18px;">Hi ${esc(args.billTo.name)}, please find invoice <strong>${esc(args.invoiceNumber)}</strong> from ${esc(args.orgName)} below. The balance due is <strong>${esc(invoiceMoney(args.balanceDue, args.currency))}</strong>${args.dueDate ? ` by <strong>${esc(invoiceDate(args.dueDate))}</strong>` : ''}.</p>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;font-size:13px;">
      <tr>
        <td style="padding:6px 0;color:#64748B;">Issue date</td>
        <td style="padding:6px 0;text-align:right;">${esc(invoiceDate(args.issueDate))}</td>
      </tr>
      ${args.dueDate ? `
      <tr>
        <td style="padding:6px 0;color:#64748B;">Due date</td>
        <td style="padding:6px 0;text-align:right;">${esc(invoiceDate(args.dueDate))}</td>
      </tr>` : ''}
    </table>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:10px;overflow:hidden;margin:0 0 16px;">
      <thead>
        <tr style="background:#F1F5F9;">
          <th style="padding:10px;text-align:left;font-size:12px;letter-spacing:0.5px;text-transform:uppercase;color:#64748B;">Description</th>
          <th style="padding:10px;text-align:right;font-size:12px;letter-spacing:0.5px;text-transform:uppercase;color:#64748B;">Qty</th>
          <th style="padding:10px;text-align:right;font-size:12px;letter-spacing:0.5px;text-transform:uppercase;color:#64748B;">Rate</th>
          <th style="padding:10px;text-align:right;font-size:12px;letter-spacing:0.5px;text-transform:uppercase;color:#64748B;">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
        <tr>
          <td colspan="3" style="padding:8px 10px;text-align:right;font-size:13px;color:#64748B;">Subtotal</td>
          <td style="padding:8px 10px;text-align:right;font-size:13px;">${esc(invoiceMoney(args.subtotal, args.currency))}</td>
        </tr>
        ${args.taxPercent ? `
        <tr>
          <td colspan="3" style="padding:6px 10px;text-align:right;font-size:13px;color:#64748B;">Tax (${esc(String(args.taxPercent))}%)</td>
          <td style="padding:6px 10px;text-align:right;font-size:13px;">${esc(invoiceMoney((args.subtotal * args.taxPercent) / 100, args.currency))}</td>
        </tr>` : ''}
        ${deductionRows}
        <tr>
          <td colspan="3" style="padding:10px;text-align:right;font-weight:700;background:#F8FAFC;">Total due</td>
          <td style="padding:10px;text-align:right;font-weight:700;background:#F8FAFC;color:${brand};">${esc(invoiceMoney(args.balanceDue, args.currency))}</td>
        </tr>
      </tbody>
    </table>

    ${args.paymentDetails ? `
    <h2 style="margin:0 0 6px;font-size:13px;letter-spacing:0.5px;text-transform:uppercase;color:#64748B;">Payment details</h2>
    <pre style="margin:0 0 16px;white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:10px;">${esc(args.paymentDetails)}</pre>` : ''}

    ${args.notes ? `
    <h2 style="margin:0 0 6px;font-size:13px;letter-spacing:0.5px;text-transform:uppercase;color:#64748B;">Notes</h2>
    <p style="margin:0 0 16px;font-size:13px;white-space:pre-wrap;">${esc(args.notes)}</p>` : ''}

    <p style="margin:0;font-size:13px;color:#64748B;">
      This message was sent automatically from ${esc(args.orgName)}. Reply to this email if you have
      any questions.
    </p>
  `,
    {
      brandName: args.orgName,
      brandColor: brand,
      preheader: `Invoice ${args.invoiceNumber} — ${invoiceMoney(args.balanceDue, args.currency)}`,
    }
  )

  return sendEmail({
    to: args.to,
    cc: args.bcc,
    subject: `Invoice ${args.invoiceNumber} from ${args.orgName}`,
    html,
  })
}
