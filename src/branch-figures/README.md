# Branch figures for the LMS

`POST /internal/lms/branch-figures` `{ platformTenantId, days }` gives the LMS branch comparison page per-branch totals:
student attendance and sales of the last `days` days, and the position of open student fee charges. No person is named.

| Variable | Purpose |
| --- | --- |
| `ERP_LMS_FIGURES` | `true` turns the route on (otherwise 404). |
| `ERP_LMS_FIGURES_KEY` | The key the LMS sends in `x-lms-figures-key`. Set the same value on both sides. |

Not licence-gated (service key, listed in `src/module-licence/README.md`). A module the institute does not use simply has
no rows.
