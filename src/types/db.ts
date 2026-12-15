/**
 * Domain row types mirroring supabase/migrations/001_schema.sql.
 *
 * Hand-written rather than generated so the shapes stay readable and reviewable.
 * If you prefer generated types, run:
 *   npx supabase gen types typescript --project-id <ref> > src/types/supabase.ts
 * and pass `Database` as the generic to the clients in src/lib/supabase/.
 */

/** 052: `candidate` is a job seeker from the public portal — no workspace. */
export type UserRole = 'super_admin' | 'org' | 'employee' | 'candidate'
export type TenantStatus = 'active' | 'suspended'
export type LeaveStatus = 'pending' | 'approved' | 'rejected'
export type NotificationTarget = 'all' | 'department' | 'employee'

/** 035. `normal` = in-app + web push; `important` = those plus an email. */
export type NotificationImportance = 'normal' | 'important'
export type NotificationChannel = 'push' | 'email'
export type NotificationDeliveryStatus = 'sent' | 'failed' | 'skipped'
export type InvoiceStatus =
  | 'draft' | 'sent' | 'partially_paid' | 'paid' | 'overdue' | 'cancelled'
/** 046. `normal` is hourly/timesheet-backed; `freelancer` is entered by hand, no timesheet. */
export type InvoiceType = 'normal' | 'freelancer'
export type CalendarStatus = 'connected' | 'needs_reauth' | 'revoked'
export type MeetingSource = 'app' | 'google'
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent'
export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'in_review' | 'done' | 'cancelled'
export type TaskActivityKind =
  | 'created' | 'moved' | 'status_changed' | 'priority_changed' | 'assigned'
  | 'unassigned' | 'due_date_changed' | 'renamed' | 'commented' | 'completed'
  | 'reopened' | 'archived' | 'restored'
export type DocumentKind = 'general' | 'employee_doc' | 'work_auth' | 'payslip'

export interface Tenant {
  id: string
  name: string
  slug: string
  /**
   * The org's own short prefix, e.g. `NKL` — what generated employee and
   * invoice codes are built from (031_org_code.sql). Null for a workspace whose
   * name no code could be derived from, and for those the old `EMP-`/`INV-`
   * series stays in use.
   */
  org_code: string | null
  logo_url: string | null
  primary_color: string
  status: TenantStatus
  timezone: string
  work_start_time: string

  /** Null until an org chooses. Null means no restriction — see 025. */
  default_tracking_mode: TrackingMode | null
  /** Weekly billable hours above which hours are overtime (049). Null = off. */
  overtime_weekly_threshold: number | null
  onboarded_at: string | null
  /**
   * The company website this workspace claims — bare host, already normalized
   * (013_domain_verification.sql). A CLAIM: unverified ones may collide.
   */
  domain: string | null
  /** When the claim was PROVEN. Unique across the platform while non-null. */
  domain_verified_at: string | null
  domain_verification_method: 'meta' | 'dns' | null
  /** The secret the org publishes. Server-side reads only — never in a payload. */
  domain_token: string
  /**
   * When the claim must be proven by. As of 061 this is a KILL SWITCH, not a
   * banner tone: an unverified workspace past this instant is paused until it
   * verifies or support moves the date. See `src/lib/domain-lock.ts`.
   */
  domain_verify_due_at: string
  /**
   * How many employee accounts this workspace may hold (061). 20 by default;
   * raised per customer from the super-admin console. Platform-owned — the
   * workspace can read it and never write it.
   */
  employee_limit: number
  created_at: string
  updated_at: string
}

export interface Profile extends Partial<ProfileOnboardingFields> {
  id: string
  tenant_id: string | null
  role: UserRole
  full_name: string | null
  email: string | null
  phone: string | null
  employee_code: string | null
  designation: string | null
  department_id: string | null
  photo_url: string | null
  is_active: boolean
  must_change_password: boolean
  timezone: string
  date_of_joining: string | null

  /** Null until an org assigns one. Null means no restriction — see 025. */
  tracking_mode: TrackingMode | null
  /** How often they are paid (050). Null = automatic, by country. */
  pay_schedule: 'monthly' | 'semi_monthly' | null
  /** True when the org has granted this employee job portal access (058). */
  is_recruiter: boolean
  /** True for the one profile per tenant that created the workspace (027). */
  is_owner: boolean
  /** Free-text skill tags, editable by the employee (012_profiles_and_letters). */
  skills: string[]
  created_at: string
  updated_at: string
}

/**
 * The columns 008_employee_onboarding.sql adds to `profiles`.
 *
 * Kept as a separate interface merged into `Profile` so the original 001 shape
 * stays readable — this is the onboarding wizard's payload, not core identity.
 * `account_number_enc` is AES-256-GCM ciphertext and is not selectable by an
 * ordinary session at all; it appears here for service-role code only.
 */
export interface ProfileOnboardingFields {
  preferred_first_name: string | null
  preferred_last_name: string | null
  pronouns: string | null
  date_of_birth: string | null
  gender: string | null
  street_address: string | null
  apartment: string | null
  city: string | null
  state_province: string | null
  zip_postal: string | null
  country: string | null
  home_phone: string | null
  work_phone: string | null
  work_email: string | null
  hire_date: string | null
  employment_status: string | null
  reporting_manager_id: string | null
  pay_type: string | null
  pay_rate: number | null
  /** ISO code the pay rate is in (045). Null on rows from before it. */
  pay_currency: string | null
  pay_frequency: string | null
  employment_type: string | null
  bank_name: string | null
  account_holder_name: string | null
  account_number_enc: string | null
  routing_code: string | null
  account_type: string | null
  emergency_contact_name: string | null
  emergency_relationship: string | null
  emergency_phone: string | null
  emergency_email: string | null
  resume_url: string | null
  offer_letter_url: string | null
  id_proof_type: string | null
  id_proof_url: string | null
  additional_docs: OnboardingAdditionalDoc[]
  internal_notes: string | null
  compliance_notes: string | null
}

export interface OnboardingAdditionalDoc {
  key: string
  fileName: string
  label?: string | null
  sizeBytes?: number
}

/**
 * Where an onboarding has got to.
 *
 * `invited` and `submitted` (014) are the self-service path: the account exists
 * and the employee is filling in their own details, or has finished and is
 * waiting on an org admin to review them. Both always carry an
 * `employee_profile_id` — the constraint in 014 makes that a database fact.
 */
export type OnboardingStatus =
  | 'draft'
  | 'invited'
  | 'submitted'
  | 'completed'
  | 'cancelled'

/** A row of `employee_onboarding` — the resumable draft behind the wizard. */
export interface EmployeeOnboarding extends ProfileOnboardingFields {
  id: string
  tenant_id: string
  created_by: string
  status: OnboardingStatus
  first_name: string | null
  middle_name: string | null
  last_name: string | null
  personal_email: string | null
  phone: string | null
  work_auth_status: string | null
  visa_type: string | null
  visa_number: string | null
  visa_start_date: string | null
  visa_expiry_date: string | null
  auth_document_url: string | null
  employee_code: string | null
  department_id: string | null
  designation: string | null
  photo_url: string | null
  current_step: number
  completed_steps: number[]
  employee_profile_id: string | null
  completed_at: string | null
  /** 014 — the self-service timeline. */
  invited_at: string | null
  submitted_at: string | null
  reviewed_at: string | null
  /** What the org asked the employee to fix. Shown to the employee. */
  review_notes: string | null
  employee_step: number
  employee_completed_steps: number[]
  created_at: string
  updated_at: string
}

export interface Department {
  id: string
  tenant_id: string
  name: string
  created_at: string
}

export interface Attendance {
  id: string
  tenant_id: string
  employee_id: string
  date: string
  login_time: string
  logout_time: string | null
  total_hours: number | null
  is_late: boolean
  created_at: string
}

export interface Leave {
  id: string
  tenant_id: string
  employee_id: string
  start_date: string
  end_date: string
  days: number
  reason: string
  status: LeaveStatus
  approver_id: string | null
  decision_note: string | null
  decided_at: string | null
  created_at: string
}

export interface Payslip {
  id: string
  tenant_id: string
  employee_id: string
  month: number
  year: number
  file_url: string
  file_name: string | null
  uploaded_by: string | null
  created_at: string
}

/** What a line's quantity counts. Absent on lines written before 042 — read as 'item'. */
export type InvoiceUnit = 'hour' | 'day' | 'month' | 'year' | 'item'

export interface InvoiceItem {
  description: string
  quantity: number
  rate: number
  amount: number
  unit?: InvoiceUnit
  /**
   * Optional service period for the line (010-dates). When both are set on an
   * hourly line the form auto-fills the quantity (hours) from the span, and the
   * dates print on the invoice. `YYYY-MM-DD`.
   */
  startDate?: string | null
  endDate?: string | null
}

/**
 * A deduction on an invoice (063): a named amount taken OFF the total — a
 * discount, a retainer already paid, a withholding, an adjustment. Stored as a
 * jsonb array; absent on invoices written before 063, read as none.
 */
export interface InvoiceDeduction {
  label: string
  amount: number
}

export type InvoiceLayout = 'classic' | 'modern' | 'vdart'

export interface Invoice {
  id: string
  tenant_id: string
  /** The vendor being billed, once an invoice comes from timesheets (024). */
  vendor_id: string | null
  client_id: string | null
  period_start: string | null
  period_end: string | null
  invoice_number: string
  /** Normal (timesheet-backed) or freelancer (hand-entered), chosen per invoice (046). */
  invoice_type: InvoiceType
  bill_to: { name?: string; email?: string; address?: string }
  /** The "FOR:" line on the printed invoice (042). */
  subject: string | null
  /**
   * Which printed page it uses (056): 'classic' for invoices generated from an
   * employee's timesheets, 'modern' for those written on the Invoices page,
   * 'vdart' for the VDart vendor format (chosen per invoice in the form).
   */
  layout?: InvoiceLayout | null
  /** The bank block printed at the foot, snapshotted per invoice (042). */
  payment_details: string | null
  items: InvoiceItem[]
  /** Named amounts subtracted from the total (063). Empty on pre-063 rows. */
  deductions?: InvoiceDeduction[] | null
  currency: string
  subtotal: number
  tax_percent: number
  total: number
  amount_paid: number
  balance_due: number
  status: InvoiceStatus
  /** When the (last) payment arrived (039). Null until something is paid. */
  paid_at: string | null
  issue_date: string
  due_date: string | null
  notes: string | null
  /** Who the invoice is for, when it is for one person (043). */
  employee_id?: string | null
  /** What the org pays that person, in their currency. Never printed (043). */
  payout_amount?: number | null
  payout_currency?: string | null
  /** 1 `currency` = this many `payout_currency`, as booked (043). */
  exchange_rate?: number | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface AppNotification {
  id: string
  tenant_id: string
  title: string
  description: string | null
  send_to_type: NotificationTarget
  target_id: string | null
  /**
   * Optional picture (032): an R2 object key, or an external https:// URL.
   * Resolve it with `notificationImageSrc` rather than reading it directly —
   * the two shapes load by different routes.
   */
  image_url: string | null
  /**
   * Whether this one also warranted an email (035). Written by the server from
   * the catalog in `lib/notifications/events.ts`, never by a client.
   */
  importance: NotificationImportance
  created_by: string | null
  created_at: string
}

// ---------------------------------------------------------------------------
// Expenses (033_expenses.sql)
// ---------------------------------------------------------------------------

export type ExpenseCategory =
  | 'payroll' | 'software' | 'rent' | 'utilities' | 'travel' | 'marketing'
  | 'equipment' | 'professional_services' | 'taxes' | 'insurance' | 'other'

/** `manual` was typed by a person; `recurring` was minted by a rule. */
export type ExpenseSource = 'manual' | 'recurring'

export interface Expense {
  id: string
  tenant_id: string
  title: string
  description: string | null
  category: ExpenseCategory
  vendor: string | null
  amount: number
  currency: string
  spent_on: string
  /** An R2 object key, never a URL — read it through /api/files/view. */
  receipt_url: string | null
  source: ExpenseSource
  recurring_id: string | null
  /** First of the month this line belongs to. Null unless `source` is recurring. */
  recurring_period: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface RecurringExpense {
  id: string
  tenant_id: string
  title: string
  description: string | null
  category: ExpenseCategory
  vendor: string | null
  amount: number
  currency: string
  /** 1–28, so the rule fires in every month of every year. */
  day_of_month: number
  start_date: string
  end_date: string | null
  is_active: boolean
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface WorkAuthorization {
  id: string
  tenant_id: string
  employee_id: string
  visa_type: string
  visa_number: string | null
  start_date: string | null
  expiry_date: string
  document_url: string | null
  notes: string | null
  created_at: string
  updated_at: string
}

export type VisaMilestone = 90 | 30 | 7 | 0

export interface VisaReminderLog {
  id: string
  tenant_id: string
  employee_id: string
  work_auth_id: string
  milestone: VisaMilestone
  sent_at: string
}

export interface CalendarConnection {
  id: string
  tenant_id: string
  connected_by: string | null
  google_email: string | null
  google_channel_id: string | null
  google_resource_id: string | null
  channel_expires_at: string | null
  sync_token: string | null
  last_synced_at: string | null
  status: CalendarStatus
  expires_at: string | null
  created_at: string
  updated_at: string
}

export interface MeetingAttendee {
  email: string
  name?: string
  responseStatus?: string
}

export interface Meeting {
  id: string
  tenant_id: string
  title: string
  description: string | null
  location: string | null
  meet_link: string | null
  start_time: string
  end_time: string
  google_event_id: string | null
  organizer_id: string | null
  attendees: MeetingAttendee[]
  source: MeetingSource
  read_only: boolean
  /** 048. A Google all-day event: the times are UTC midnights standing for dates. */
  all_day: boolean
  cancelled_at: string | null
  created_at: string
  updated_at: string
}

export interface Board {
  id: string
  tenant_id: string
  name: string
  description: string | null
  /** Theme colour (#RRGGBB) for the board card and page header. 038. */
  color: string
  /** Running counter behind `Task.reference`. Bumped by the insert trigger. */
  task_seq: number
  created_by: string | null
  created_at: string
  updated_at: string
}

/** A row of `board_members` (038): who is on a board. Employees see only these boards. */
export interface BoardMemberRow {
  board_id: string
  profile_id: string
  tenant_id: string
  added_by: string | null
  created_at: string
}

export interface BoardColumn {
  id: string
  tenant_id: string
  board_id: string
  name: string
  position: number
  color: string | null
  /** A soft ceiling the UI warns about; deliberately not a constraint. */
  wip_limit: number | null
  /** The status a card takes on when dropped here. Null = no opinion. */
  applies_status: TaskStatus | null
  is_backlog: boolean
  created_at: string
}

export interface Task {
  id: string
  tenant_id: string
  board_id: string
  column_id: string
  title: string
  description: string | null
  position: number
  priority: TaskPriority
  status: TaskStatus
  /** Per-board running number — what people call the card out loud. */
  reference: number | null
  due_date: string | null
  start_date: string | null
  estimate_hours: number | null
  completed_at: string | null
  archived_at: string | null
  /** Maintained by trigger so the board's badge costs no extra query. */
  comment_count: number
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

export interface TaskWithAssignees extends Task {
  assignees: Array<Pick<Profile, 'id' | 'full_name' | 'email' | 'photo_url'>>
}

export interface TaskLabel {
  id: string
  tenant_id: string
  board_id: string
  name: string
  color: string
  created_at: string
}

export interface TaskComment {
  id: string
  tenant_id: string
  task_id: string
  /** One level only: a reply's parent is always a root comment. */
  parent_id: string | null
  author_id: string | null
  /** Snapshot, so the thread still reads after the author's account is gone. */
  author_name: string | null
  author_role: UserRole
  body: string
  edited_at: string | null
  deleted_at: string | null
  created_at: string
}

export interface TaskChecklistItem {
  id: string
  tenant_id: string
  task_id: string
  content: string
  is_done: boolean
  position: number
  done_at: string | null
  done_by: string | null
  created_at: string
}

export interface TaskActivity {
  id: string
  tenant_id: string
  task_id: string
  actor_id: string | null
  actor_name: string | null
  kind: TaskActivityKind
  meta: Record<string, unknown>
  created_at: string
}

export interface AppDocument {
  id: string
  tenant_id: string
  owner_id: string | null
  employee_id: string | null
  kind: DocumentKind
  file_url: string
  file_name: string | null
  mime_type: string | null
  size_bytes: number | null
  extracted_text: string | null
  created_at: string
}

export interface AuditLog {
  id: string
  tenant_id: string | null
  actor_id: string | null
  actor_email: string | null
  action: string
  entity: string | null
  entity_id: string | null
  ip: string | null
  meta: Record<string, unknown>
  created_at: string
}

export interface CronRun {
  id: string
  job: string
  ok: boolean
  duration_ms: number | null
  detail: Record<string, unknown>
  created_at: string
}

/** Shape returned by the `current_profile()` RPC (003_auth_hook_and_triggers.sql). */
export interface CurrentProfile {
  id: string
  tenant_id: string | null
  role: UserRole
  full_name: string | null
  email: string | null
  is_active: boolean
  must_change_password: boolean
  tenant_name: string | null
  tenant_slug: string | null
  tenant_status: TenantStatus | null
  tenant_logo_url: string | null
  tenant_primary_color: string | null
  tenant_timezone: string | null
  tenant_domain: string | null
  tenant_domain_verified: boolean | null
  tenant_domain_due_at: string | null
  /** Added by 034. Optional so a database without it applied still type-checks. */
  tenant_default_currency?: string | null
  /**
   * Added by 060. Is the session behind the caller's JWT still live?
   *
   * `true` live, `false` revoked, `null` cannot tell. OPTIONAL, and the
   * optionality is load-bearing rather than cosmetic: `undefined` is what a
   * database without 060 applied returns, and src/lib/auth/context.ts treats
   * that exactly like `null` — no evidence — and re-verifies against the auth
   * server instead. Never narrow this to `boolean`.
   */
  session_active?: boolean | null
  /**
   * Added by 064. Does this user have an ENABLED authenticator (org 2FA)?
   *
   * Optional for the same reason as `session_active`: a database without 064
   * applied returns `undefined`, which the gate reads as "not enrolled" — the
   * behaviour before the feature existed.
   */
  two_factor_enabled?: boolean | null
}

// ---------------------------------------------------------------------------
// Projects & timesheets (010_projects_timesheets.sql)
// ---------------------------------------------------------------------------

export type ProjectStatus = 'active' | 'inactive' | 'completed'
export type TimesheetStatus = 'open' | 'submitted' | 'approved' | 'rejected'

export interface Project {
  id: string
  tenant_id: string
  /** `PRJ-001`. Generated per tenant by a trigger — never sent by the client. */
  code: string
  name: string
  client_name: string | null
  /** The client's client. Common in staffing, and the timesheet has to name it. */
  end_client_name: string | null
  description: string | null
  start_date: string | null
  end_date: string | null
  status: ProjectStatus
  /** Project manager — a profile in the same tenant (040). */
  manager_id: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

/** The project manager's contact card, as the project pages show it. */
export interface ProjectManagerContact {
  id: string
  full_name: string | null
  email: string | null
  phone: string | null
  work_phone: string | null
  photo_url: string | null
  designation: string | null
}

/** A person on a project, as the assignment picker and avatar stack need them. */
export interface ProjectMember {
  id: string
  full_name: string | null
  email: string | null
  photo_url: string | null
  designation: string | null
}

export interface ProjectWithMembers extends Project {
  members: ProjectMember[]
  /** Approved hours only — see `project_hour_totals()`. */
  totalHours: number
}

export interface Timesheet {
  id: string
  tenant_id: string
  employee_id: string
  /** `TS-00001`. */
  code: string
  /** Sunday of the week, in the org's calendar. */
  week_start: string
  /** Saturday. Always `week_start + 6`; a DB constraint enforces it. */
  week_end: string
  status: TimesheetStatus
  total_hours: number
  billable_hours: number
  non_billable_hours: number
  /** Renamed from `comments` in 023. Mandatory before a week may be submitted. */
  weekly_learnings: string | null
  /** Who the week was worked for (023). */
  vendor_id: string | null
  client_id: string | null
  assignment_id: string | null
  /**
   * What the EMPLOYEE earns from this week, snapshotted at approval.
   *
   * There is deliberately no bill amount here — this row is readable by the
   * employee it belongs to. See the header of 023.
   */
  pay_rate_snapshot: number | null
  pay_amount: number | null
  pay_currency: string | null
  /** Billable hours above the weekly threshold, computed from the grid (049). */
  overtime_hours: number
  /** How much of the overtime the reviewer approved. Null until reviewed, or when overtime did not apply. */
  approved_overtime_hours: number | null
  /** The overtime share of pay_amount (049). */
  overtime_pay_amount: number | null
  /** Set once the week has been billed (024). Bills exactly once. */
  invoice_id: string | null
  invoiced_at: string | null
  /** R2 object key of the client's own timesheet export, when one is required. */
  attachment_url: string | null
  attachment_name: string | null
  submitted_at: string | null
  reviewed_by: string | null
  review_note: string | null
  reviewed_at: string | null
  created_at: string
  updated_at: string
}

/** One task/project line of the weekly grid. */
export interface TimesheetEntry {
  id: string
  tenant_id: string
  timesheet_id: string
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
  created_at: string
}

export interface TimesheetWithEntries extends Timesheet {
  entries: TimesheetEntry[]
}

// ---------------------------------------------------------------------------
// Help desk (011_helpdesk.sql)
// ---------------------------------------------------------------------------

export type TicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed'
export type TicketPriority = 'low' | 'medium' | 'high'

export interface Ticket {
  id: string
  tenant_id: string
  employee_id: string
  /** `TKT-001`. */
  code: string
  subject: string
  description: string
  priority: TicketPriority
  status: TicketStatus
  attachment_url: string | null
  attachment_name: string | null
  last_activity_at: string
  created_at: string
  updated_at: string
}

export interface TicketMessage {
  id: string
  tenant_id: string
  ticket_id: string
  author_id: string | null
  /** Denormalised so the thread still reads right after an account is closed. */
  author_role: UserRole
  body: string
  attachment_url: string | null
  attachment_name: string | null
  created_at: string
}

// ---------------------------------------------------------------------------
// Employee profile & generated documents (012_profiles_and_letters.sql)
// ---------------------------------------------------------------------------

export interface EmployeeExperience {
  id: string
  tenant_id: string
  employee_id: string
  company_name: string
  role_title: string
  start_date: string | null
  end_date: string | null
  is_current: boolean
  summary: string | null
  created_at: string
  updated_at: string
}

export interface EmployeeEducation {
  id: string
  tenant_id: string
  employee_id: string
  institution: string
  degree: string
  field_of_study: string | null
  completion_year: number | null
  created_at: string
  updated_at: string
}

export type GeneratedDocumentType =
  | 'offer_letter'
  | 'employment_agreement'
  | 'internship_offer'
  | 'experience_letter'

export interface GeneratedDocument {
  id: string
  tenant_id: string
  employee_id: string
  doc_type: GeneratedDocumentType
  title: string
  /** R2 object key. Read through `/api/files/view`, never linked directly. */
  file_url: string
  file_name: string | null
  document_id: string | null
  payload: Record<string, unknown>
  created_by: string | null
  created_at: string
  updated_at: string
}

/**
 * The letterhead block a generated document prints.
 *
 * Every field is optional because a document must never invent one: an org that
 * has not entered a registration number gets a letterhead without that line, not
 * a placeholder and certainly not ours.
 */
export interface CompanyDetails {
  name: string
  logoUrl: string | null
  /**
   * The short prefix generated employee and invoice codes are built from.
   * Optional because the letterhead does not print it — only the settings form
   * reads and writes it, and the document builders have no reason to select it.
   */
  orgCode?: string | null
  /** The currency expenses, invoices and the profit figure are reported in. */
  defaultCurrency?: string
  addressLine1: string | null
  addressLine2: string | null
  city: string | null
  stateProvince: string | null
  postalCode: string | null
  country: string | null
  registrationNumber: string | null
  companyEmail: string | null
  companyPhone: string | null
  website: string | null
  signatoryName: string | null
  signatoryTitle: string | null
  /** Default bank / remittance block a new invoice prints (042). Settings only. */
  invoicePaymentDetails?: string | null
  /** 056: the company's LinkedIn page, defaulted onto its job postings. */
  companyLinkedinUrl?: string | null
  signatoryPhone: string | null
  /** 067: email newly created invoices to the Bill To contact. Off by default. */
  autoEmailInvoices?: boolean
}

// ---------------------------------------------------------------------------
// Jobs & applications (015_jobs.sql)
// ---------------------------------------------------------------------------

export type JobType =
  | 'full_time' | 'part_time' | 'contract' | 'internship' | 'temporary'
  // 051: the US staffing engagement types.
  | 'contract_to_hire' | 'c2c' | 'w2'
  // 056: independent contractor.
  | '1099'
export type JobWorkplace = 'onsite' | 'remote' | 'hybrid'
export type JobStatus = 'draft' | 'published' | 'closed'
export type SalaryPeriod = 'hour' | 'day' | 'month' | 'year'

export type ApplicationStatus =
  | 'new'
  | 'reviewing'
  | 'shortlisted'
  | 'interviewing'
  | 'offered'
  | 'hired'
  | 'rejected'

export interface Job {
  id: string
  /**
   * NULL means a PLATFORM job — OneclickHR hiring for itself. Read it as
   * "OneclickHR", never as "unscoped": every other table in this schema uses a
   * null tenant to mean nothing of the sort.
   */
  tenant_id: string | null
  posted_by: string | null
  title: string
  description: string
  responsibilities: string | null
  requirements: string | null
  department_id: string | null
  employment_type: JobType
  workplace: JobWorkplace
  /** The one-line display string, DERIVED from the four parts below (021). */
  location: string | null
  country: string | null
  state: string | null
  city: string | null
  address: string | null
  experience_min: number | null
  experience_max: number | null
  salary_min: number | null
  salary_max: number | null
  salary_currency: string
  salary_period: SalaryPeriod
  /** Whether the band above is ADVERTISED. The numbers are stored either way. */
  salary_disclosed: boolean
  openings: number
  skills: string[]
  status: JobStatus
  /** Set once by the database the first time the job goes live, then kept. */
  published_at: string | null
  closes_at: string | null
  application_count: number
  /** 052 — who a candidate talks to, and the engagement details. All public once published. */
  recruiter_name: string | null
  recruiter_title: string | null
  recruiter_email: string | null
  recruiter_phone: string | null
  recruiter_linkedin_url: string | null
  company_linkedin_url: string | null
  client_name: string | null
  duration: string | null
  start_date_label: string | null
  work_authorization: string | null
  created_at: string
  updated_at: string
}

export interface JobApplication {
  id: string
  job_id: string
  /**
   * The HIRING tenant, copied from the job. This is what stops an employee's
   * current employer from seeing that they applied elsewhere — see the privacy
   * note in 015_jobs.sql before using it for anything else.
   */
  tenant_id: string | null
  full_name: string
  email: string
  phone: string | null
  /** Free text — the applicant's own sentence about where they are. */
  location: string | null
  /**
   * ISO-3166-1 alpha-2 (059). The SCREENING version of `location`: a reviewer
   * can compare it across applicants, which prose cannot be.
   */
  country: string | null
  /** Work authorization as the applicant stated it (059), e.g. `H-1B`. */
  visa_status: string | null
  linkedin_url: string | null
  portfolio_url: string | null
  cover_letter: string | null
  /**
   * An R2 key under the `applications/` prefix — deliberately outside every
   * tenant prefix, so `/api/files/view` cannot serve it. Résumés are read only
   * through `/api/org/jobs/applications/[id]/resume`.
   */
  resume_key: string | null
  resume_name: string | null
  years_experience: number | null
  current_company: string | null
  notice_period: string | null
  applicant_profile_id: string | null
  source: 'public' | 'internal'
  status: ApplicationStatus
  org_notes: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  created_at: string
  updated_at: string
}

/**
 * A job as the PUBLIC PORTAL sees it: the posting plus the name of the company
 * behind it, and not one column more.
 *
 * A separate shape from `Job` on purpose. The portal serves anonymous visitors
 * through the service role, so nothing but RLS-free discipline keeps internal
 * columns off the page; giving that path its own narrow type means an internal
 * field cannot be rendered by accident, only by someone widening this interface.
 */
/**
 * What a posting looks like IN A LIST — and nothing more (057).
 *
 * The portal feed sends one of these per card. It is deliberately not a
 * `PublicJob`: the list used to ship every row's full `description`,
 * `responsibilities`, `requirements` and the recruiter's email and phone to the
 * browser, twenty at a time, so that a dialog could read them if the visitor
 * happened to open one. That is a payload the page pays for on every filter
 * click and a set of contact details handed to every scraper that loads /jobs.
 *
 * The long fields and the recruiter block now arrive from `/api/jobs/[id]` when
 * someone actually opens a posting. Anything a CARD renders belongs here;
 * anything only the detail view renders belongs on `PublicJob`.
 */
export interface PublicJobCard {
  id: string
  title: string
  employmentType: JobType
  workplace: JobWorkplace
  location: string | null
  experienceMin: number | null
  experienceMax: number | null
  /** Already resolved against `salary_disclosed` — null means "do not show". */
  salaryLabel: string | null
  publishedAt: string | null
  closesAt: string | null
  /** ISO 3166-1 alpha-2, or null for a posting with no country. */
  country: string | null
  /** 052: engagement details. */
  clientName: string | null
  duration: string | null
  startDate: string | null
  workAuthorization: string | null
  company: PublicCompany
}

/** A whole posting: the card, plus the parts only the detail view shows. */
export interface PublicJob extends PublicJobCard {
  description: string
  responsibilities: string | null
  requirements: string | null
  openings: number
  skills: string[]
  /** 052: the recruiter's contact. Detail-only — never in a feed response. */
  recruiter: PublicRecruiter | null
}

/** Who to contact about a posting (052). Everything here is on the public page. */
export interface PublicRecruiter {
  name: string | null
  title: string | null
  email: string | null
  phone: string | null
  linkedinUrl: string | null
  companyLinkedinUrl: string | null
}

/** The employer behind a posting. `slug` is null for OneclickHR's own jobs. */
export interface PublicCompany {
  id: string | null
  name: string
  slug: string | null
  /** True for a platform job, which the portal badges as OneclickHR. */
  isPlatform: boolean
  /** `/api/jobs/logo?tenant=…`, or null when the org has not uploaded one. */
  logoUrl: string | null
  website: string | null
  location: string | null
  /** 056: the workspace's LinkedIn page, the default for its postings. */
  linkedinUrl?: string | null
}

// ---------------------------------------------------------------------------
// Vendors, clients and placements (022)
//
// The two rates are the thing to be careful about. `bill_rate` lives on
// `EmployeeAssignment`, which only the org can read; `MyAssignment` is what an
// employee's own session gets back, and it HAS NO bill_rate FIELD. That absence
// mirrors a view definition in the database and is a security control — see the
// header of 022 before adding anything to it.
// ---------------------------------------------------------------------------

export type PartyStatus = 'active' | 'inactive'
export type RateUnit = 'hour' | 'day' | 'month' | 'year'
export type AssignmentStatus = 'active' | 'ended'

export interface PartyAddress {
  line1?: string
  line2?: string
  city?: string
  state?: string
  postalCode?: string
  country?: string
}

/** The company we invoice. */
export interface Vendor {
  id: string
  tenant_id: string
  name: string
  contact_name: string | null
  email: string | null
  phone: string | null
  address: PartyAddress
  payment_terms_days: number
  notes: string | null
  status: PartyStatus
  created_by: string | null
  created_at: string
  updated_at: string
}

/** The END client — where the employee actually sits. Never invoiced by us. */
export interface Client {
  id: string
  tenant_id: string
  name: string
  contact_name: string | null
  email: string | null
  address: PartyAddress
  notes: string | null
  status: PartyStatus
  created_by: string | null
  created_at: string
  updated_at: string
}

/** ORG-ONLY. Carries `bill_rate`, which an employee must never read. */
export interface EmployeeAssignment {
  id: string
  tenant_id: string
  employee_id: string
  vendor_id: string
  client_id: string | null
  project_id: string | null
  bill_rate: number | null
  bill_currency: string
  pay_rate: number | null
  pay_currency: string
  rate_unit: RateUnit
  start_date: string | null
  end_date: string | null
  is_primary: boolean
  status: AssignmentStatus
  notes: string | null
  /** 049: hourly overtime — whether it is owed, and at what multiples. */
  overtime_eligible: boolean
  overtime_pay_multiplier: number
  overtime_bill_multiplier: number
  created_by: string | null
  created_at: string
  updated_at: string
}

/**
 * The employee's own view of their placement, from `public.my_assignments`.
 *
 * NO `bill_rate`. Not omitted here for tidiness — the view does not select it,
 * so there is no value to type. Adding the field would be a lie the compiler
 * would then help spread.
 */
export interface MyAssignment {
  id: string
  tenant_id: string
  employee_id: string
  vendor_id: string
  vendor_name: string | null
  client_id: string | null
  client_name: string | null
  project_id: string | null
  pay_rate: number | null
  pay_currency: string
  rate_unit: RateUnit
  start_date: string | null
  end_date: string | null
  is_primary: boolean
  status: AssignmentStatus
  overtime_eligible: boolean
  overtime_pay_multiplier: number
}

/** An assignment with its parties' names resolved, for org-side lists. */
export interface AssignmentWithParties extends EmployeeAssignment {
  vendor_name: string | null
  client_name: string | null
}

// ---------------------------------------------------------------------------
// Payroll (026) — the employee confirms they were paid.
// ---------------------------------------------------------------------------

export type PaymentConfirmationStatus = 'pending' | 'submitted' | 'verified' | 'rejected'

export interface PaymentConfirmation {
  id: string
  tenant_id: string
  employee_id: string
  month: number
  year: number
  amount: number | null
  currency: string | null
  paid_on: string | null
  /** An R2 object key, never a public URL. */
  file_url: string | null
  file_name: string | null
  note: string | null
  status: PaymentConfirmationStatus
  review_note: string | null
  uploaded_by: string | null
  verified_by: string | null
  verified_at: string | null
  created_at: string
  updated_at: string
}

// ---------------------------------------------------------------------------
// How an employee's time is tracked (025)
// ---------------------------------------------------------------------------

export type TrackingMode = 'clock_in' | 'timesheet' | 'none'

// ---------------------------------------------------------------------------
// Platform support (028) — a user telling US something. Not the help desk,
// which is a workspace's own internal queue.
// ---------------------------------------------------------------------------

export type SupportCategory = 'bug' | 'feature' | 'billing' | 'account' | 'other'
export type SupportStatus = 'new' | 'in_progress' | 'resolved'

export interface SupportRequest {
  id: string
  tenant_id: string | null
  profile_id: string | null
  reporter_name: string | null
  reporter_email: string | null
  tenant_name: string | null
  category: SupportCategory
  subject: string
  message: string
  page_url: string | null
  user_agent: string | null
  status: SupportStatus
  assigned_to: string | null
  resolution_note: string | null
  resolved_at: string | null
  created_at: string
  updated_at: string
}

// ---------------------------------------------------------------------------
// Web push (035_push_notifications.sql)
// ---------------------------------------------------------------------------

/**
 * One row per BROWSER that has granted notification permission — not per user.
 * A person with a laptop and a phone is two rows, and both are delivered to.
 *
 * `p256dh` and `auth` are the keys that encrypt a payload for that one browser,
 * so they are secrets: RLS is self-only, and nothing outside src/lib/push reads
 * them. They are typed here for the server code that does.
 */
export interface PushSubscriptionRow {
  id: string
  tenant_id: string
  user_id: string
  /** Identifies the subscription. Unique across the table — see 035's header. */
  endpoint: string
  p256dh: string
  auth: string
  user_agent: string | null
  created_at: string
  /** Touched on every page load, which is how staleness is detected. */
  last_seen_at: string
  /** Consecutive NON-fatal failures. A fatal one deletes the row instead. */
  failure_count: number
}

/**
 * The claim-then-send ledger. Its primary key is what makes a retried request
 * safe: the second attempt loses the insert and therefore sends nothing.
 */
export interface NotificationDelivery {
  notification_id: string
  user_id: string
  channel: NotificationChannel
  tenant_id: string
  status: NotificationDeliveryStatus
  /** A short reason when status is not 'sent'. Operator-facing only. */
  detail: string | null
  created_at: string
}

// ---------------------------------------------------------------------------
// Messaging (062)
// ---------------------------------------------------------------------------

export type ConversationKind = 'direct' | 'group' | 'project'
export type ConversationPosting = 'everyone' | 'admins'
export type ConversationMemberRole = 'member' | 'admin'
/** The DOMINANT content of a message — what a list preview or a push says. */
export type MessageKind = 'text' | 'image' | 'file' | 'voice' | 'system'
export type AttachmentKind = 'image' | 'video' | 'audio' | 'file'

/**
 * A direct message, a group, or a project room.
 *
 * `last_message_*` are DENORMALIZED, maintained by `tg_messages_after_write`,
 * and exist only so the conversation list can sort and preview without a
 * correlated subquery per row. The messages are the truth; these are a cache of
 * the newest one.
 */
export interface Conversation {
  id: string
  tenant_id: string
  kind: ConversationKind
  /** Null for a direct message — its name is whoever the other person is. */
  name: string | null
  description: string | null
  color: string
  /** An R2 object key for the room's picture, never a URL. */
  avatar_url: string | null
  /** Set only for `kind = 'project'`, where it is the room's whole identity. */
  project_id: string | null
  posting: ConversationPosting
  created_by: string | null
  /** Archived rooms are readable history and refuse new messages. */
  archived_at: string | null
  /**
   * WHEN it last moved, and deliberately not what was said.
   *
   * A timestamp is ordering metadata; a message's text is content, and RLS is
   * row level — an org administrator may select a room's row, so any column
   * here is a column they can read. The preview therefore lives in
   * `conversation_previews`, which is members-only.
   */
  last_message_at: string
  /** The two profile ids, sorted — the uniqueness rule for a DM. */
  direct_key: string | null
  created_at: string
  updated_at: string
}

/** The conversation list's one line of content. Members only — see 062. */
export interface ConversationPreview {
  conversation_id: string
  tenant_id: string
  last_message_at: string
  last_message_text: string | null
  last_message_by: string | null
  last_message_kind: MessageKind | null
}

export interface ConversationMemberRow {
  conversation_id: string
  profile_id: string
  tenant_id: string
  role: ConversationMemberRole
  /**
   * Everything the reader has seen. The WHOLE unread model — see
   * `messaging_unread()` and the header of 062 for why this is not a counter.
   */
  last_read_at: string | null
  /** Silences push and email for this room. Never the unread count. */
  muted: boolean
  pinned: boolean
  added_by: string | null
  created_at: string
}

export interface MessageRow {
  id: string
  tenant_id: string
  conversation_id: string
  sender_id: string | null
  /** A SNAPSHOT, so a thread still reads correctly after someone leaves. */
  sender_name: string | null
  sender_role: string | null
  kind: MessageKind
  body: string | null
  reply_to_id: string | null
  /** Profile ids an `@` in the body named. Parsed once, on the server. */
  mentions: string[]
  edited_at: string | null
  /** Set on retraction. The row stays so replies to it still resolve. */
  deleted_at: string | null
  deleted_by: string | null
  pinned_at: string | null
  pinned_by: string | null
  /** The sender's own idempotency token for this send. */
  client_token: string | null
  system_event: string | null
  system_meta: Record<string, unknown> | null
  created_at: string
}

export interface MessageAttachmentRow {
  id: string
  tenant_id: string
  conversation_id: string
  message_id: string
  kind: AttachmentKind
  /** An R2 object key. Reads go through /api/files/view. */
  storage_key: string
  file_name: string
  mime_type: string
  size_bytes: number
  duration_seconds: number | null
  width: number | null
  height: number | null
  created_at: string
}

export interface MessageReactionRow {
  message_id: string
  profile_id: string
  emoji: string
  tenant_id: string
  conversation_id: string
  created_at: string
}
