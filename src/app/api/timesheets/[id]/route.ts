import { NextRequest } from 'next/server'
import { withErrorHandler, parseBody, jsonOk, jsonError, friendlyDbError, uuidSchema } from '@/lib/api'
import { apiRequireEmployee } from '@/lib/auth/guards'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { saveTimesheetSchema, isBlankEntry } from '@/lib/schemas'
import { keyBelongsToTenant } from '@/lib/r2'
import { notifyOrgAdmins } from '@/lib/notify'
import { audit } from '@/lib/audit'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/**
 * Save the week — as a draft, or submitted for review.
 *
 * WHY THE ENTRIES ARE REPLACED WHOLESALE. The grid is edited as one thing: rows
 * are added, removed and re-ordered before anything is saved. Diffing them would
 * need a stable client-side id per line and would still leave the interesting
 * question — a line the person deleted — to a second request that might not
 * arrive. Deleting the week's lines and writing exactly what the form holds
 * makes the saved state identical to the state on screen, always.
 *
 * That is safe here because `timesheet_entries` carries no history: the totals
 * are recomputed by `tg_timesheet_rollup` from whatever rows exist, and the
 * approval record lives on the parent row, which is not touched by the replace.
 *
 * The replace goes through `save_timesheet_entries()` rather than a DELETE
 * request followed by an INSERT request, because those would be two separate
 * transactions — and a failure between them would leave the week emptied, with
 * the hours the person just typed gone. The function does both in one, running
 * as the caller so the same RLS policies still decide what may be written.
 *
 * WHAT STOPS AN EMPLOYEE APPROVING THEMSELVES. Three things, and the last is the
 * one that matters: the schema has no status field; RLS lets an employee update
 * only their own row; and `tg_timesheets_guard` refuses any status other than
 * `open` or `submitted` from the employee's own session.
 */
async function handlePATCH(request: NextRequest, { params }: Params) {
  const gate = await apiRequireEmployee()
  if (!gate.ok) return gate.response
  const { ctx } = gate

  const id = uuidSchema.parse((await params).id)
  const input = await parseBody(request, saveTimesheetSchema)
  const supabase = await createSupabaseServerClient()

  const { data: sheet } = await supabase
    .from('timesheets')
    .select('id, code, status, week_start, week_end')
    .eq('id', id)
    .eq('employee_id', ctx.userId)
    .maybeSingle()

  if (!sheet) return jsonError('That timesheet was not found.', 404)
  if (sheet.status !== 'open' && sheet.status !== 'rejected') {
    return jsonError('This timesheet has been submitted and can no longer be edited.', 409)
  }

  // The full list when the client sends one (044); otherwise the legacy single
  // file. Deduplicated by key so a double drop does not list a file twice.
  const attachments = input.attachments
    ? Array.from(new Map(input.attachments.map((file) => [file.key, file])).values())
    : input.attachmentKey
      ? [{ key: input.attachmentKey, name: input.attachmentName || 'Attachment' }]
      : []

  if (attachments.some((file) => !keyBelongsToTenant(file.key, ctx.tenantId))) {
    return jsonError('That file does not belong to this workspace.', 403)
  }

  // A line with nothing on it is the empty row the form always keeps at the
  // bottom. Dropping it here means "Save" on an untouched grid stores nothing
  // rather than a row of zeroes the totals would have to ignore later. The
  // schema exempts the same shape from the "name the task" rule, so the two
  // agree on what "blank" means.
  const entries = input.entries.filter((entry) => !isBlankEntry(entry))

  if (input.submit && entries.length === 0) {
    return jsonError('Add at least one line before submitting.', 400)
  }

  // Every project id is re-proved against this employee's assignments. RLS
  // already hides other tenants' projects; this also stops someone logging hours
  // against a project inside their own org that they are not on.
  const projectIds = Array.from(
    new Set(entries.map((entry) => entry.projectId).filter(Boolean) as string[])
  )
  if (projectIds.length) {
    // A project is "the employee's" if they are on it directly OR the project
    // is already named by one of their active placements — placements with a
    // project id implicitly staff them on that project for timesheet hours.
    const [{ data: viaAssignments }, { data: viaPlacements }] = await Promise.all([
      supabase
        .from('project_assignments')
        .select('project_id')
        .eq('employee_id', ctx.userId)
        .in('project_id', projectIds),
      supabase
        .from('my_assignments')
        .select('project_id')
        .eq('status', 'active')
        .in('project_id', projectIds),
    ])

    const allowedIds = new Set<string>([
      ...(viaAssignments ?? []).map((row) => row.project_id as string),
      ...(viaPlacements ?? []).map((row) => row.project_id as string),
    ])
    if (projectIds.some((id) => !allowedIds.has(id))) {
      return jsonError('You are not assigned to one of those projects.', 403)
    }
  }

  const { error: saveError } = await supabase.rpc('save_timesheet_entries', {
    p_timesheet_id: id,
    p_entries: entries,
  })

  if (saveError) return jsonError(friendlyDbError(saveError), 400)

  /*
   * The header update goes LAST, and deliberately does not set the totals:
   * `tg_timesheet_rollup` has already written them from the rows above, and a
   * number computed in Node could only ever disagree with the grid.
   *
   * Resubmitting a rejected week clears the old decision. Leaving it would show
   * the employee a rejection note against a sheet they have since fixed, and the
   * org a "rejected" stamp on something waiting for them.
   */
  const patch: Record<string, unknown> = {
    weekly_learnings: input.weeklyLearnings,
    attachments,
    // Mirrored to the first file for the pages that only ask "is there one?".
    attachment_url: attachments[0]?.key ?? null,
    attachment_name: attachments[0]?.name ?? null,
  }

  /*
   * Who the week was worked for. Only accepted from an assignment that is
   * genuinely this employee's — the ids arrive from a form and a form is not
   * evidence. Sending an assignment id belonging to a colleague would otherwise
   * attach their vendor (and, at invoice time, their bill rate) to this week.
   */
  if (input.assignmentId !== undefined) {
    if (input.assignmentId === null) {
      patch.assignment_id = null
      patch.vendor_id = null
      patch.client_id = null
    } else {
      const { data: assignment } = await supabase
        .from('my_assignments')
        .select('id, vendor_id, client_id')
        .eq('id', input.assignmentId)
        .maybeSingle()

      if (!assignment) return jsonError('That placement is not one of yours.', 403)

      patch.assignment_id = assignment.id
      patch.vendor_id = assignment.vendor_id
      patch.client_id = assignment.client_id
    }
  }
  if (input.submit) {
    patch.status = 'submitted'
    patch.submitted_at = new Date().toISOString()
    patch.review_note = null
    patch.reviewed_at = null
    patch.reviewed_by = null
  }

  const { error } = await supabase.from('timesheets').update(patch).eq('id', id)
  if (error) return jsonError(friendlyDbError(error), 400)

  if (input.submit) {
    await notifyOrgAdmins(supabase, {
      tenantId: ctx.tenantId,
      createdBy: ctx.userId,
      event: 'timesheet.submitted',
      subjectId: id,
      title: `Timesheet ${sheet.code} submitted for review`,
      description: `${ctx.fullName || ctx.email} · week of ${sheet.week_start}`,
    })
  }

  await audit({
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    actorEmail: ctx.email,
    action: input.submit ?'timesheet.submitted' : 'timesheet.saved',
    entity: 'timesheets',
    entityId: id,
    meta: { code: sheet.code, weekStart: sheet.week_start, lines: entries.length },
    request,
  })

  return jsonOk({ ok: true, status: input.submit ? 'submitted' : sheet.status })
}

/** Withdraw a week that has not been submitted. */
async function handleDELETE(request: NextRequest, { params }: Params) {
  const gate = await apiRequireEmployee()
  if (!gate.ok) return gate.response
  const { ctx } = gate

  const id = uuidSchema.parse((await params).id)
  const supabase = await createSupabaseServerClient()

  const { data: sheet } = await supabase
    .from('timesheets')
    .select('id, code, status')
    .eq('id', id)
    .eq('employee_id', ctx.userId)
    .maybeSingle()

  if (!sheet) return jsonError('That timesheet was not found.', 404)
  if (sheet.status === 'submitted' || sheet.status === 'approved') {
    return jsonError('A submitted timesheet cannot be deleted.', 409)
  }

  const { error } = await supabase.from('timesheets').delete().eq('id', id)
  if (error) return jsonError(friendlyDbError(error), 400)

  await audit({
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    actorEmail: ctx.email,
    action: 'timesheet.deleted',
    entity: 'timesheets',
    entityId: id,
    meta: { code: sheet.code },
    request,
  })

  return jsonOk({ ok: true })
}

export const PATCH = withErrorHandler(handlePATCH)
export const DELETE = withErrorHandler(handleDELETE)
