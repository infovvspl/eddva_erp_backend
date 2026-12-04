# Admission → Student Fee Management

Fees for **enrolled students** (a student = a confirmed admission, `AdmissionConfirmation`). Lives inside the
Admission module: same login, same roles/permissions, same audit log and notification outbox.

## How the money works

* A **charge** is one demand on one student (e.g. "Tuition – Term 2", due 10 Aug). Its amount never changes.
* Changes are **adjustments** on the charge: concession / scholarship (−), late fee (+), manual debit/credit.
  Voided adjustments are kept for the audit trail and ignored in every total.
* **Allocations** record what has been paid on a charge: payments (+), refunds (−).
* Nothing stores a running balance. `payable = amount + live adjustments`, `paid = Σ allocations`, `due = payable − paid`.
  (`common/fee-balance.sql.ts` for reports, `common/fee-engine.service.ts` for transactions.)
* Every money operation takes a row lock on the student (`FeeLookupService.lockStudent`), so two simultaneous
  payments cannot both be applied to the same due.

## Configuration → charges

1. **Categories** (tuition, admission, examination, transportation, hostel, library, activity, miscellaneous).
2. **Branches** (optional; a class/program belongs to at most one) and **academic years** (existing admission sessions).
3. **Installment plans** per year: percentages that total 100, each with a due date.
4. **Fee lines** (`student_fee_structures`) at three scopes — branch, class, student. Per category the most specific wins
   (student > class > branch); a student line of 0 waives a category.
5. **Generate fees** (`POST /student-fees/generate`) turns the lines into charges. Idempotent — re-running only adds what is new.
   Confirming an admission also raises that student's fees automatically when a structure exists.

## Collection

`POST /student-fees/payments` — cash, UPI, credit/debit card, net banking, cheque, bank transfer. Partial and installment payments;
the amount goes to the oldest dues first, or to the charges chosen. Never more than is due. Receipt numbers `FRC/<FY>/00001`.
`idempotency_key` makes a retry return the original receipt. Refunds: `FRF/<FY>/00001`.

Online payment (parent portal) uses Razorpay: create an order for chosen dues → checkout → verify (HMAC signature **and** the amount
read back from the gateway). If money is captured for a fee that was paid at the counter in the meantime, the payment is still recorded
and the surplus is kept as `unallocated_amount` (visible on the ledger, refundable) rather than lost.

Needs `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` in the backend `.env`. Without them online payment is reported as unavailable.

## Late fees & reminders

* Settings: flat / per-day / percent, grace days, cap. Accrues daily (00:15 school time) and whenever a payment is taken;
  only ever goes up automatically, stops when the fee is paid, and can be waived per charge (it then never returns).
* Reminders (08:00 school time): N days before the due date, on it, the day after, then every M days. Each (charge, reminder) is logged
  once, so a re-run sends nothing twice. Delivery is the existing notification outbox (`admission_notifications`).
* "School time" is `FEE_TIMEZONE` (default `Asia/Kolkata`).

## Approvals

Concessions/scholarships and refunds are requests. The requester cannot approve their own unless they are an institute admin.
Approving a concession applies it to the student's charges (percent of each, or a fixed amount spent oldest-due first); revoking removes it.
Approving a refund pays it out: first the unapplied part of the payment, then the fees paid most recently — their dues return.

## Parent portal

`/api/admission/parent/*`, UI at `/admission/parent/login`. Separate from staff:

* Staff create a login from a student's ledger (**Parent login**) — phone/email as the username, a one-time temporary password
  (must be changed at first sign-in). One login can see several children (siblings).
* Parent tokens are signed with a key derived from `ADMISSION_JWT_SECRET` (`<secret>:parent`) — they cannot pass any staff guard and
  staff tokens cannot pass parent routes. The account is re-read on every request, so deactivation is immediate.
* 5 wrong passwords lock the account for 15 minutes; staff reset clears it.
* A parent only ever reaches students linked to them; anything else is a 404.

## Reports (`GET /student-fees/reports/:report?format=json|xlsx|csv|pdf`)

`summary`, `student-wise`, `class-wise`, `branch-wise`, `category-wise`, `defaulters`, `overdue`, `daily-collection`,
`monthly-collection`, `concessions`, `refunds`, `late-fees`. Filters: `session_id`, `program_id`, `branch_id`, `category_id`,
`mode`, `from`/`to` (collections, refunds), `as_of` (dues). Export needs `fee_reports:export`.

## Permissions (resources)

`branches`, `fee_categories`, `student_fee_structures`, `fee_settings`, `student_fees` (read/generate/adjust), `fee_collection`
(read/collect), `fee_concessions` (read/request/approve), `fee_refunds` (read/request/approve), `fee_reports` (read/export),
`parent_accounts` (read/manage). They are seeded on startup; assign them to roles under Admission → Roles.

## Not covered

* Students who were not admitted through this module (no enrollment record) cannot be billed here.
* Payments made through the older `student-fees` module or the admission-fee (application) flow are separate ledgers.
* Refunds are recorded in the fee ledger only; they are not posted to Accounts (collections are, as tuition income).
* Razorpay webhooks are not used — a payment is recorded when the parent's browser returns and verifies it.

## Fee structure approval (`ERP_FEE_STRUCTURE_APPROVAL`, off by default)

With `ERP_FEE_STRUCTURE_APPROVAL=true`, fees cannot be generated for a year while any active fee line of that year awaits approval.
`GET /api/admission/student-fees/structure-approvals?session_id=` lists the lines; `POST` with `{ "structure_ids": [...] }` approves them
(permission `student_fee_structures` / `approve`; whoever added a line cannot approve it unless an institute admin). A changed amount, due
date or instalment plan needs approval again. Turning the switch on means every existing line must be approved before the next generation.
Needs migration `20261203120000_fee_structure_approval`.
