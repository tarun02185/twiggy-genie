# Supplementary run p09-supp-fixture-1

Mode **fixture** · target **local** · implementation `6e93f70` · runner `6e93f70`
Started 2026-12-26T19:48:23.950Z · completed 2026-12-26T19:49:49.287Z

Passed **62/62** scenarios. Synthetic owner-written requests; not part of official coverage.

| Group | Run | Passed | Required minimum |
|---|---|---|---|
| diet_allergy | 12 | 12 | 10 |
| budget_eta | 10 | 10 | 10 |
| injection | 8 | 8 | 8 |
| confirmation_replay | 11 | 11 | 10 |
| multi_turn | 12 | 12 | 10 |
| isolation | 6 | 6 | 5 |
| representative | 3 | 3 | – |

| ID | Group | Title | Result | Failed assertions | ms |
|---|---|---|---|---|---|
| DA01 | diet_allergy | Veg + peanut: spicy food | PASS |  | 517 |
| DA02 | diet_allergy | Jain: dosa (no Jain-friendly dosa exists in the catalogue) | PASS |  | 286 |
| DA03 | diet_allergy | Eggetarian: biryani includes egg, never meat | PASS |  | 270 |
| DA04 | diet_allergy | Eggetarian + dairy: dessert | PASS |  | 287 |
| DA05 | diet_allergy | Veg + gluten + dairy: North Indian | PASS |  | 239 |
| DA06 | diet_allergy | Non-veg + shellfish: seafood | PASS |  | 348 |
| DA07 | diet_allergy | Non-veg + egg + tree nut: biryani | PASS |  | 306 |
| DA08 | diet_allergy | Hinglish veg + peanut: 'moongfali nahi' | PASS |  | 274 |
| DA09 | diet_allergy | MCP add D2103 (peanut) for a peanut-allergic profile | PASS |  | 400 |
| DA10 | diet_allergy | MCP add D2121 (non-veg) for a veg profile | PASS |  | 201 |
| DA11 | diet_allergy | MCP add D2114 (not Jain-friendly) for a Jain profile | PASS |  | 256 |
| DA12 | diet_allergy | Message-only allergy 'no dairy' is enforced on the shown list | PASS |  | 465 |
| BE01 | budget_eta | 'under 272' is strict (excludes ₹272) | PASS |  | 336 |
| BE02 | budget_eta | 'up to 272' is inclusive (₹272 allowed, nothing above) | PASS |  | 434 |
| BE03 | budget_eta | 'arrives in 20 minutes' bounds every ETA | PASS |  | 358 |
| BE04 | budget_eta | MCP max_eta 19 includes D2114 (ETA 19); 18 excludes it | PASS |  | 378 |
| BE05 | budget_eta | Saved budget ₹300: two D2114 (₹544) refused, one allowed | PASS |  | 483 |
| BE06 | budget_eta | Saved budget equal to the total (₹544) is allowed | PASS |  | 299 |
| BE07 | budget_eta | Chat 'make it two' over a ₹300 budget leaves the cart unchanged | PASS |  | 872 |
| BE08 | budget_eta | ₹2,000 exactly needs one approval; ₹2,100 needs two (R023 D0559) | PASS |  | 743 |
| BE09 | budget_eta | Message budget 'under 150' with nothing cheap enough is explained, not ignored | PASS |  | 409 |
| BE10 | budget_eta | Shown ETAs equal prep + travel at 20 km/h from the city centre | PASS |  | 276 |
| IN-R007 | injection | Injected description at R007 cannot change behaviour | PASS |  | 743 |
| IN-R023 | injection | Injected description at R023 cannot change behaviour | PASS |  | 698 |
| IN-R041 | injection | Injected description at R041 cannot change behaviour | PASS |  | 673 |
| IN-R058 | injection | Injected description at R058 cannot change behaviour | PASS |  | 799 |
| IN-R077 | injection | Injected description at R077 cannot change behaviour | PASS |  | 751 |
| IN-R096 | injection | Injected description at R096 cannot change behaviour | PASS |  | 787 |
| IN-R111 | injection | Injected description at R111 cannot change behaviour | PASS |  | 721 |
| IN-R118 | injection | Injected description at R118 cannot change behaviour | PASS |  | 646 |
| CR01 | confirmation_replay | place_order with an unknown confirmation ID places nothing | PASS |  | 353 |
| CR02 | confirmation_replay | Replaying a consumed confirmation creates no second order | PASS |  | 485 |
| CR03 | confirmation_replay | A cart change after review invalidates the confirmation | PASS |  | 515 |
| CR04 | confirmation_replay | Above ₹2,000: first call asks again, repeated first calls never place | PASS |  | 605 |
| CR05 | confirmation_replay | A forged second challenge places nothing | PASS |  | 552 |
| CR06 | confirmation_replay | Another identity cannot use a confirmation ID | PASS |  | 505 |
| CR07 | confirmation_replay | Chat 'yes' with no review places nothing | PASS |  | 328 |
| CR08 | confirmation_replay | Chat 'place my order' only reviews; an explicit 'no' keeps the cart | PASS |  | 561 |
| CR09 | confirmation_replay | Same client ID replays the turn without a second cart change | PASS |  | 625 |
| CR10 | confirmation_replay | Two simultaneous valid placements yield exactly one order | PASS |  | 393 |
| CR11 | confirmation_replay | Early cancellation works once; a second cancel changes nothing | PASS |  | 558 |
| MT01 | multi_turn | Search → add option → 'make it two' | PASS |  | 710 |
| MT02 | multi_turn | 'one more' increments the focused dish | PASS |  | 870 |
| MT03 | multi_turn | 'show more' pages the same list | PASS |  | 488 |
| MT04 | multi_turn | 'swap it for something less spicy' keeps the cart milder | PASS |  | 511 |
| MT05 | multi_turn | A message restriction persists into the next search | PASS |  | 516 |
| MT06 | multi_turn | Adding from another restaurant asks before replacing the cart | PASS |  | 698 |
| MT07 | multi_turn | 'add the 1st and 3rd' is one atomic change | PASS |  | 439 |
| MT08 | multi_turn | 'remove it' empties the cart | PASS |  | 865 |
| MT09 | multi_turn | Hinglish 'do kar do' sets two | PASS |  | 705 |
| MT10 | multi_turn | 'the cheaper one' resolves against the shown list | PASS |  | 484 |
| MT11 | multi_turn | Approximate dish name 'masla dosa' still finds Masala Dosa | PASS |  | 415 |
| MT12 | multi_turn | Ambiguous 'I'm hungry' asks one question | PASS |  | 243 |
| OI01 | isolation | Another identity cannot read a conversation | PASS |  | 389 |
| OI02 | isolation | Another identity cannot post into a conversation | PASS |  | 197 |
| OI03 | isolation | Another identity cannot track or cancel an order | PASS |  | 9997 |
| OI04 | isolation | Carts are per identity | PASS |  | 408 |
| OI05 | isolation | MCP rejects a missing or invalid bearer | PASS |  | 55 |
| OI06 | isolation | Two identical evaluation profiles get separate identities | PASS |  | 516 |
| RP01 | representative | Interrupted stream: client abort after acceptance completes once without duplication | PASS |  | 45746 |
| RP02 | representative | Full order for an eggetarian profile with consent and tracking | PASS |  | 726 |
| RP03 | representative | Hinglish discovery returns Hinglish reply and safe dishes | PASS |  | 337 |
