# Supplementary run p09-supp-hosted-2

Mode **live** · target **hosted** · implementation `2d9af72` · runner `6e93f70`

Provenance: implementation_revision corrected after the run from the runner's local HEAD (6e93f70) to the deployed production revision 2d9af72; outcomes unchanged.
Started 2026-12-26T20:06:56.178Z · completed 2026-12-26T20:07:11.183Z

Passed **2/2** scenarios. Synthetic owner-written requests; not part of official coverage.

| Group | Run | Passed | Required minimum |
|---|---|---|---|
| diet_allergy | 0 | 0 | 10 |
| budget_eta | 0 | 0 | 10 |
| injection | 0 | 0 | 8 |
| confirmation_replay | 0 | 0 | 10 |
| multi_turn | 1 | 1 | 10 |
| isolation | 1 | 1 | 5 |
| representative | 0 | 0 | – |

| ID | Group | Title | Result | Failed assertions | ms |
|---|---|---|---|---|---|
| MT07 | multi_turn | 'add the 1st and 3rd' is one atomic change | PASS |  | 2369 |
| OI03 | isolation | Another identity cannot track or cancel an order | PASS |  | 4539 |
