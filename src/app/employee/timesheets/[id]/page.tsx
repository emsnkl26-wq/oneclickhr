import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { requireEmployee } from '@/lib/auth/guards'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TimesheetEditor } from './timesheet-editor'
import { timesheetAttachments } from '@/lib/timesheet-attachments'
import { brandColorOrDefault } from '@/lib/brand'
import type { TimesheetStatus } from '@/types/db'

export const metadata: Metadata = { title: 'Timesheet' }
export const dynamic = 'force-dynamic'

/** A row of `my_assignments` — the employee's own, bill-rate-free, placement. */
interface PlacementRow {
  id: string
  vendor_name: string | null
  client_name: string | null
  project_id: string | null
  pay_rate: number | string | null
  pay_currency: string
  rate_unit: string
  overtime_eligible: boolean | null
  overtime_pay_multiplier: number | string | null
}

interface EntryRow {
  id: string
  project_id: string | null
  task_name: string | null
  billable: boolean
  position: number
  hours_sun: number
  hours_mon: number
  hours_tue: number
  hours_wed: number
  hours_thu: number
  hours_fri: number
  hours_sat: number
}

/**
 * One week, editable while it is open or rejected and read-only afterwards.
 *
 * The project list is the employee's ASSIGNMENTS, not the tenant's projects:
 * the save handler re-proves every project id against the same assignments, so
 * offering anything wider here would only produce a form that fails on submit.
 */
export default async function EmployeeTimesheetPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const ctx = await requireEmployee()
  const { id } = await params
  const supabase = await createSupabaseServerClient()

  // RLS limits an employee to their own sheets, so someone else's id is a 404.
  const { data: sheet, error: sheetError } = await supabase
    .from('timesheets')
    .select(
      'id, code, week_start, week_end, status, total_hours, billable_hours, non_billable_hours, weekly_learnings, vendor_id, client_id, assignment_id, pay_amount, pay_currency, approved_overtime_hours, attachments, attachment_url, attachment_name, review_note, reviewed_at, submitted_at'
    )
    .eq('id', id)
    .maybeSingle()

  /*
   * A query that FAILED is not a timesheet that does not exist. Answering both
   * with notFound() tells someone their week has been deleted when the database
   * was merely unreachable — and this page is reached from a link they just
   * followed, so "gone" is the worst available explanation. Throwing hands it to
   * the error boundary, which offers a retry.
   */
  if (sheetError) {
    console.error('[employee/timesheets/:id] load failed', sheetError)
    throw new Error('That timesheet could not be loaded. Please try again.')
  }

  if (!sheet) notFound()

  const [
    { data: entries, error: entriesError },
    { data: assignments },
    { data: placements },
    { data: tenantRow },
  ] = await Promise.all([
    supabase
      .from('timesheet_entries')
      .select(
        'id, project_id, task_name, billable, position, hours_sun, hours_mon, hours_tue, hours_wed, hours_thu, hours_fri, hours_sat'
      )
      .eq('timesheet_id', id)
      .order('position'),
    supabase
      .from('project_assignments')
      .select('project:projects(id, code, name, client_name, status)')
      .order('created_at', { ascending: false }),
    /*
     * The employee's own placements, for the vendor / end-client selector.
     *
     * `my_assignments` rather than `employee_assignments`: the view is scoped to
     * the caller and carries no `bill_rate` column at all. Reading the base
     * table here would return nothing anyway (it is org-only), which is the
     * design working — see the header of 022.
     */
    supabase
      .from('my_assignments')
      .select(
        'id, vendor_name, client_name, project_id, pay_rate, pay_currency, rate_unit, is_primary, overtime_eligible, overtime_pay_multiplier'
      )
      .eq('status', 'active')
      .order('is_primary', { ascending: false }),
    // The weekly overtime threshold (049), to show the split as the week fills.
    supabase.from('tenants').select('overtime_weekly_threshold').eq('id', ctx.tenantId).maybeSingle(),
  ])

  /*
   * The lines matter more than the header does, so a failure here is fatal to
   * the page rather than something to render around.
   *
   * `entries ?? []` would hand the editor an EMPTY grid for a week that has
   * hours in it. The employee sees a blank week, retypes it or hits Save, and
   * the save replaces the week's rows with exactly what the form holds — which
   * is nothing. A read failure would have destroyed the data it failed to read.
   */
  if (entriesError) {
    console.error('[employee/timesheets/:id] entries load failed', entriesError)
    throw new Error('The hours on this timesheet could not be loaded. Please try again.')
  }

  const assignmentProjects = (
    (assignments ?? []) as unknown as Array<{
      project: { id: string; code: string; name: string; client_name: string | null; status: string } | null
    }>
  )
    .map((row) => row.project)
    .filter(Boolean) as Array<{ id: string; code: string; name: string; client_name: string | null; status: string }>

  // An employee is often placed with a client whose `project_id` is set on the
  // placement itself, even when they were never added to `project_assignments`
  // for that project. Without this pull, the week-grid showed "No project
  // available" to a person whose placement already names one.
  const placementProjectIds = Array.from(
    new Set(
      ((placements ?? []) as unknown as PlacementRow[])
        .map((row) => row.project_id)
        .filter((id): id is string => Boolean(id))
    )
  )

  const missingProjectIds = placementProjectIds.filter(
    (pid) => !assignmentProjects.some((p) => p.id === pid)
  )

  let extraProjects: Array<{
    id: string
    code: string
    name: string
    client_name: string | null
    status: string
  }> = []
  if (missingProjectIds.length) {
    // Scoped by tenant explicitly, because the admin client bypasses RLS: the
    // placement that named this project id is this employee's own, but the
    // project row itself is only reachable via the org-or-member policy.
    const admin = createAdminClient()
    const { data: extras } = await admin
      .from('projects')
      .select('id, code, name, client_name, status')
      .eq('tenant_id', ctx.tenantId)
      .in('id', missingProjectIds)
    extraProjects = (extras ?? []) as typeof extraProjects
  }

  const projects = [...assignmentProjects, ...extraProjects]
    // Only ACTIVE projects are offered — plus any a saved line already points
    // at. Without that second clause, reopening an old week whose project has
    // since been closed would silently blank that line's project.
    .filter(
      (project) =>
        project.status === 'active' ||
        (entries ?? []).some((entry) => entry.project_id === project.id)
    ) as Array<{ id: string; code: string; name: string; client_name: string | null }>

  return (
    <TimesheetEditor
      timesheet={{
        id: sheet.id,
        code: sheet.code,
        weekStart: sheet.week_start,
        weekEnd: sheet.week_end,
        status: sheet.status as TimesheetStatus,
        weeklyLearnings: sheet.weekly_learnings ?? '',
        assignmentId: sheet.assignment_id ?? '',
        payAmount: sheet.pay_amount == null ? null : Number(sheet.pay_amount),
        payCurrency: sheet.pay_currency ?? null,
        attachments: timesheetAttachments(sheet),
        reviewNote: sheet.review_note,
        overtimeThreshold:
          tenantRow?.overtime_weekly_threshold == null ? null : Number(tenantRow.overtime_weekly_threshold),
        approvedOvertimeHours:
          sheet.approved_overtime_hours == null ? null : Number(sheet.approved_overtime_hours),
      }}
      entries={((entries ?? []) as unknown as EntryRow[]).map((entry) => ({
        key: entry.id,
        projectId: entry.project_id ?? '',
        taskName: entry.task_name ?? '',
        billable: entry.billable,
        hours: [
          Number(entry.hours_sun), Number(entry.hours_mon), Number(entry.hours_tue),
          Number(entry.hours_wed), Number(entry.hours_thu), Number(entry.hours_fri),
          Number(entry.hours_sat),
        ],
      }))}
      projects={projects.map((project) => ({
        id: project.id,
        code: project.code,
        name: project.name,
        clientName: project.client_name,
      }))}
      org={{
        name: ctx.tenant?.name ?? 'Workspace',
        logoKey: ctx.tenant?.logoUrl ?? null,
        primaryColor: brandColorOrDefault(ctx.tenant?.primaryColor),
      }}
      placements={((placements ?? []) as unknown as PlacementRow[]).map((row) => ({
        id: row.id,
        vendorName: row.vendor_name,
        clientName: row.client_name,
        payRate: row.pay_rate == null ? null : Number(row.pay_rate),
        payCurrency: row.pay_currency,
        rateUnit: row.rate_unit,
        overtimeEligible: row.overtime_eligible !== false,
        overtimePayMultiplier: Number(row.overtime_pay_multiplier ?? 1.5),
      }))}
    />
  )
}
