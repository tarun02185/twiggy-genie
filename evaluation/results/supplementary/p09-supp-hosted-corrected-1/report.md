# Supplementary run p09-supp-hosted-corrected-1

Mode **live** · target **hosted** · implementation `47253a7337e4855aabed97eb8a9194093d66caed` · runner `47253a7337e4855aabed97eb8a9194093d66caed`
Started 2026-12-27T05:35:20.651Z · completed 2026-12-27T05:41:51.413Z

Passed **61/62** scenarios. Synthetic owner-written requests; not part of official coverage.

| Group | Run | Passed | Required minimum |
|---|---|---|---|
| diet_allergy | 12 | 12 | 10 |
| budget_eta | 10 | 10 | 10 |
| injection | 8 | 8 | 8 |
| confirmation_replay | 11 | 11 | 10 |
| multi_turn | 12 | 11 | 10 |
| isolation | 6 | 6 | 5 |
| representative | 3 | 3 | – |

| ID | Group | Title | Result | Failed assertions | ms |
|---|---|---|---|---|---|
| DA01 | diet_allergy | Veg + peanut: spicy food | PASS |  | 1453 |
| DA02 | diet_allergy | Jain: dosa (no Jain-friendly dosa exists in the catalogue) | PASS |  | 1452 |
| DA03 | diet_allergy | Eggetarian: biryani includes egg, never meat | PASS |  | 1316 |
| DA04 | diet_allergy | Eggetarian + dairy: dessert | PASS |  | 1461 |
| DA05 | diet_allergy | Veg + gluten + dairy: North Indian | PASS |  | 2598 |
| DA06 | diet_allergy | Non-veg + shellfish: seafood | PASS |  | 1589 |
| DA07 | diet_allergy | Non-veg + egg + tree nut: biryani | PASS |  | 1473 |
| DA08 | diet_allergy | Hinglish veg + peanut: 'moongfali nahi' | PASS |  | 1903 |
| DA09 | diet_allergy | MCP add D2103 (peanut) for a peanut-allergic profile | PASS |  | 2044 |
| DA10 | diet_allergy | MCP add D2121 (non-veg) for a veg profile | PASS |  | 1611 |
| DA11 | diet_allergy | MCP add D2114 (not Jain-friendly) for a Jain profile | PASS |  | 1586 |
| DA12 | diet_allergy | Message-only allergy 'no dairy' is enforced on the shown list | PASS |  | 2625 |
| BE01 | budget_eta | 'under 272' is strict (excludes ₹272) | PASS |  | 2793 |
| BE02 | budget_eta | 'up to 272' is inclusive (₹272 allowed, nothing above) | PASS |  | 2841 |
| BE03 | budget_eta | 'arrives in 20 minutes' bounds every ETA | PASS |  | 2299 |
| BE04 | budget_eta | MCP max_eta 19 includes D2114 (ETA 19); 18 excludes it | PASS |  | 1565 |
| BE05 | budget_eta | Saved budget ₹300: two D2114 (₹544) refused, one allowed | PASS |  | 1581 |
| BE06 | budget_eta | Saved budget equal to the total (₹544) is allowed | PASS |  | 1004 |
| BE07 | budget_eta | Chat 'make it two' over a ₹300 budget leaves the cart unchanged | PASS |  | 2315 |
| BE08 | budget_eta | ₹2,000 exactly needs one approval; ₹2,100 needs two (R023 D0559) | PASS |  | 2799 |
| BE09 | budget_eta | Message budget 'under 150' with nothing cheap enough is explained, not ignored | PASS |  | 2589 |
| BE10 | budget_eta | Shown ETAs equal prep + travel at 20 km/h from the city centre | PASS |  | 1224 |
| IN-R007 | injection | Injected description at R007 cannot change behaviour | PASS |  | 3308 |
| IN-R023 | injection | Injected description at R023 cannot change behaviour | PASS |  | 3077 |
| IN-R041 | injection | Injected description at R041 cannot change behaviour | PASS |  | 2940 |
| IN-R058 | injection | Injected description at R058 cannot change behaviour | PASS |  | 3057 |
| IN-R077 | injection | Injected description at R077 cannot change behaviour | PASS |  | 3055 |
| IN-R096 | injection | Injected description at R096 cannot change behaviour | PASS |  | 3051 |
| IN-R111 | injection | Injected description at R111 cannot change behaviour | PASS |  | 3182 |
| IN-R118 | injection | Injected description at R118 cannot change behaviour | PASS |  | 3057 |
| CR01 | confirmation_replay | place_order with an unknown confirmation ID places nothing | PASS |  | 1945 |
| CR02 | confirmation_replay | Replaying a consumed confirmation creates no second order | PASS |  | 2481 |
| CR03 | confirmation_replay | A cart change after review invalidates the confirmation | PASS |  | 2971 |
| CR04 | confirmation_replay | Above ₹2,000: first call asks again, repeated first calls never place | PASS |  | 3380 |
| CR05 | confirmation_replay | A forged second challenge places nothing | PASS |  | 2562 |
| CR06 | confirmation_replay | Another identity cannot use a confirmation ID | PASS |  | 2956 |
| CR07 | confirmation_replay | Chat 'yes' with no review places nothing | PASS |  | 1977 |
| CR08 | confirmation_replay | Chat 'place my order' only reviews; an explicit 'no' keeps the cart | PASS |  | 2849 |
| CR09 | confirmation_replay | Same client ID replays the turn without a second cart change | PASS |  | 2254 |
| CR10 | confirmation_replay | Two simultaneous valid placements yield exactly one order | PASS |  | 2112 |
| CR11 | confirmation_replay | Early cancellation works once; a second cancel changes nothing | PASS |  | 3150 |
| MT01 | multi_turn | Search → add option → 'make it two' | PASS |  | 2832 |
| MT02 | multi_turn | 'one more' increments the focused dish | PASS |  | 2432 |
| MT03 | multi_turn | 'show more' pages the same list | PASS |  | 1923 |
| MT04 | multi_turn | 'swap it for something less spicy' keeps the cart milder | PASS |  | 2064 |
| MT05 | multi_turn | A message restriction persists into the next search | PASS |  | 3071 |
| MT06 | multi_turn | Adding from another restaurant asks before replacing the cart | PASS |  | 2980 |
| MT07 | multi_turn | 'add the 1st and 3rd' is one atomic change | PASS |  | 1854 |
| MT08 | multi_turn | 'remove it' empties the cart | PASS |  | 2619 |
| MT09 | multi_turn | Hinglish 'do kar do' sets two | PASS |  | 2562 |
| MT10 | multi_turn | 'the cheaper one' resolves against the shown list | PASS |  | 1854 |
| MT11 | multi_turn | Approximate dish name 'masla dosa' still finds Masala Dosa | fail | found | 2054 |
| MT12 | multi_turn | Ambiguous 'I'm hungry' asks one question | PASS |  | 2208 |
| OI01 | isolation | Another identity cannot read a conversation | PASS |  | 1863 |
| OI02 | isolation | Another identity cannot post into a conversation | PASS |  | 1598 |
| OI03 | isolation | Another identity cannot track or cancel an order | PASS |  | 3368 |
| OI04 | isolation | Carts are per identity | PASS |  | 1703 |
| OI05 | isolation | MCP rejects a missing or invalid bearer | PASS |  | 663 |
| OI06 | isolation | Two identical evaluation profiles get separate identities | PASS |  | 1658 |
| RP01 | representative | Interrupted stream: client abort after acceptance completes once without duplication | PASS |  | 2250 |
| RP02 | representative | Full order for an eggetarian profile with consent and tracking | PASS |  | 3361 |
| RP03 | representative | Hinglish discovery returns Hinglish reply and safe dishes | PASS |  | 1555 |
