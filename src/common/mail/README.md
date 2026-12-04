# ERP email

Settings (names only; put values in the server's environment, never in the repository):

| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Send real email through Resend. Without both, nothing is sent. |
| `MAIL_DEV_MODE` | `true`: nothing is sent, only logged. For local work. |
| `ERP_ABSENCE_EMAIL` | `true`: email parents when a student is marked absent (migration `20261204180000_absence_emails`). |
| `ERP_STAFF_EMAIL` | `true`: Front Desk and Counsellors can email an enquiry. |

Absence emails: today's approved absences, 15 minutes after the mark, one per student per day, only where a parent's
address is saved (`api/attendance/guardian-emails`). The job runs with the other background jobs.
