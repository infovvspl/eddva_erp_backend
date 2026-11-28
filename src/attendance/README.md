# Attendance Management — integration notes

## Biometric device protocol (works online and offline)

A device — or the vendor's middleware / a small gateway at the school — talks to the ERP with
an **API key** issued when the device is registered (Attendance → Biometric → Register device).
The key is shown once; rotate it from the same screen. Every request carries it as a header:

```
x-device-key: attd_…
```

A key identifies both the device and its institute, so a device can only ever write punches for
its own school. A disabled device or a rotated key gets `401`.

### `POST /api/attendance/biometric/punches` — upload punches

```json
{
  "batch_id": "GATE1-2026-11-23-0007",
  "punches": [
    { "biometric_id": "101", "punched_at": "2026-11-23T09:05:12+05:30" },
    { "biometric_id": "2007", "punched_at": "2026-11-23T17:41:03+05:30", "direction": "out" }
  ]
}
```

| Field | Notes |
| --- | --- |
| `punches` | 1–500 items per request (more → `400`; split the batch). |
| `biometric_id` | The person's enrollment id on the device (string or number, ≤ 40 chars). Matched to a student **or** an employee on the roster. |
| `punched_at` | ISO-8601 **with a UTC offset**. Use the time the punch happened, not the upload time. Older than a year is rejected (a reset device clock); more than 10 minutes in the future is held back. |
| `direction` | Optional (`in` / `out`). Ignored for the decision: the first punch of the local day is the check-in, a later one the check-out. |
| `batch_id` | Optional but recommended. Re-sending the same id returns the original result (`"replayed": true`) without reprocessing. A failed batch is also replayed, so retry with a **new** id after fixing the problem. |

Response (`201`):

```json
{
  "sync_id": 42, "batch_id": "GATE1-2026-11-23-0007", "status": "partial",
  "received": 2, "accepted": 1, "duplicates": 0, "matched": 1, "unmatched": 0,
  "rejected": 1, "delayed": 0,
  "errors": [{ "index": 1, "biometric_id": "2007", "reason": "punched_at is missing or not a valid date-time" }],
  "error_summary": "1 punch(es) rejected — e.g. punched_at is missing or not a valid date-time"
}
```

* `status`: `success`, `partial` (some items rejected / hit a processing error — the rest went through) or `failed`.
* Bad items are rejected **individually**; they never block good ones in the same batch.
* **Unmatched** punches (no roster person has that biometric id) are kept and matched automatically
  once the id is mapped — no need to re-send them.

### Offline devices

A device that loses connectivity should keep its punches locally and, when it reconnects, upload
everything it has not yet had acknowledged — oldest first, in batches of ≤ 500, each with its own
`batch_id`. The server makes this safe:

* **Duplicates** — a punch already stored (same device + biometric id + time) is counted in
  `duplicates` and ignored, so re-sending after a dropped response is harmless.
* **Out-of-order / late punches** — punches are processed in time order regardless of upload order,
  and a punch from a past date updates *that* day's attendance. They are flagged `delayed`.
* **Close-together punches** — a second punch within 5 minutes of the first is treated as a double
  scan, not a check-out.
* **Corrected days** — a day whose attendance was changed through an approved correction is never
  overwritten by a late device punch.
* **Failures** — every batch (including failed ones) is logged and visible under
  Attendance → Biometric → *Sync status & log*, with per-item reasons.

Acknowledge a batch locally only when you receive a `2xx` response.

### `POST /api/attendance/biometric/heartbeat` — connectivity

Send every minute or so, even when nobody is punching. Returns `{ "status": "ok", "server_time": "…",
"timezone": "Asia/Kolkata" }` — handy for correcting the device clock. A device with no contact for
longer than *Settings → Biometric device offline after (minutes)* (default 15) shows as **Offline**,
and an in-app alert is raised (at most once every 6 hours per device).

## Mapping people to devices

Enroll a person on the device under an id, then record that id as their **biometric id**:
per person on the roster, in bulk from *Biometric → Student / employee mapping*
(`POST /api/attendance/biometric/mappings/bulk`), or at import time. An id belongs to exactly one
student or employee; the same id on both a student and an employee is reported as ambiguous.

## Reports

`GET /api/attendance/reports` lists them; `GET /api/attendance/reports/:report` runs one
(`?format=xlsx|pdf|csv` to export; export needs the `reports:export` permission). Filters:
`branch_id`, `class_id`, `section_id`, `date`, `from`/`to`, `year`/`month`, `student_id`, `employee_id`, `employee_type`.

| Report | Key |
| --- | --- |
| Daily attendance (class & section wise) | `student-daily` |
| Monthly attendance | `student-monthly`, `staff-monthly` |
| Student-wise / staff-wise | `student-wise`, `staff-wise` |
| Single student / employee history | `student-history`, `staff-history` |
| Class-wise / branch-wise | `class-wise`, `branch-wise` |
| Absent students | `student-absent` |
| Late arrival (and early departure / overtime) | `student-late-early`, `staff-late-early` |
| Attendance percentage (lowest first) / defaulters | `attendance-percentage`, `student-defaulters` |
| Biometric device report | `biometric-device` |
| Daily staff attendance | `staff-daily` |

Attendance percentage excludes approved leave from the denominator, counts a half day as 0.5, and
counts late arrivals as present. Only **approved** marks are counted — marks waiting for approval
are not.
