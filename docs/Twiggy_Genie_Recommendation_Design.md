# How Genie recommends dishes

The [search tool](../ARCHITECTURE.md#tool-contracts) applies hard constraints first. It then orders eligible dishes using the current request, optional history and meal context. A recommendation never changes the cart. The [scoring example](#6-worked-comparison-using-real-offers) uses catalogue offers and hypothetical histories. The weights are design choices. No increase in ordering or user satisfaction has been measured.

## 1. Who receives personalized results?

The server chooses the ranking path from the authenticated credential. Callers cannot select another owner or turn on private explanations through tool input.

| Channel | Ranking and visibility |
|---|---|
| Signed-in Genie | The standard delegated credential can use both ranking features. Only personalized dish searches can return private supporting evidence for explanations. |
| Personal MCP | Tokens for the same account share its delivered history and the same ranking as Genie. The public response contains ordered offers without private reason codes, counts or vectors. |
| Evaluation, including evaluation chat | Baseline ordering with no history or implicit time signal. A named meal can refine otherwise comparable dish results. |
| Menu, cart and checkout | No personalized score. Placement-only credentials cannot search. Revoked and expired credentials fail authentication. |

`ENABLE_MEMORY` controls history. `ENABLE_TIME_HINTS` controls the India clock. Either switch enables the customer scorer. With both off, all channels use the baseline. In either mode, `search_restaurants` accepts optional `prefer.meal` with `breakfast`, `lunch`, `snack` or `dinner`. A named meal replaces implicit time. On the baseline it affects dish grouping only. Menus and writes reject this search-only field.

[Discovery](../src/commerce/discovery.ts) calls [ranking](../src/commerce/ranking.ts) and the [scorer](../src/commerce/recommend.ts). For eligible Genie requests the tool can return `_meta["twiggy.genie/reasons"]` keyed by dish ID. The [adapter](../src/ai/reasons.ts) checks IDs and evidence before sending a human-readable explanation. The public tool result, model input and browser trace omit raw metadata.

## 2. What customers see

With a recommendation feature enabled, a new empty chat offers up to three distinct base dishes. A verified repeat or recent delivery can occupy one slot. Its base is excluded from the remaining slots, including different sizes and restaurant variants. Masala Dosa and Mysore Masala Dosa count as separate bases. If fewer eligible options exist, the welcome list can be shorter.

- A first-time visitor sees eligible options without a claim about prior taste.
- A customer asking for a milder meal gets the current preference applied ahead of learned spice affinity.
- A request for “my usual” with tied favourites prompts a choice. Reordering checks current availability, price, city and restrictions. A different restaurant still requires an explicit cart switch.
- On return to a thread, existing options and unresolved questions take precedence over fresh suggestions. The customer chooses whether to add, review or approve.

## 3. How order history becomes a taste profile

Saved profile restrictions persist across chats. Active conversation and basket constraints follow the current workflow. Behavioural memory only influences eligible choices. It cannot change a diet, remove an allergy, increase a cap, change an address or grant approval.

### History window and feedback

1. Use the authenticated owner’s most recent **ten delivered orders** from `orders` and `order_items`, whichever channel placed them (Genie or a personal MCP client). History belongs to the owner, never to a token or session, and is never read across owners. Resolve delivery using the same database clock and simulator rules as tracking. A non-cancelled order becomes delivered at 150 seconds. Select orders before joining their lines, newest first by placement time with order ID as the tie-breaker.
2. Exclude cancelled orders, pending deliveries, abandoned carts, clicks and browsing. Recompute on the next fresh recommendation request. No tracking page visit, scheduled training job or new preference table is required.
3. Count each exact dish ID at most once per order for reorder evidence. For taste, collapse variants into distinct base dishes and divide the order equally among those bases. Ten portions of one dish represent one observation.
4. Weight an order placed $d$ fractional days ago by $w=2^{-d/30}$. The relative weights at 0, 30 and 60 days are 1, 0.5 and 0.25. Divide weighted averages by the sum of their contributing weights.

### Vector definition

Use three separate groups of categorical features. Each dish gets one unit for its catalogue restaurant cuisine, one unit for its canonical base and one unit of vector length for the family tags in Section 5. With $k$ tags, each tag gets $1/\sqrt{k}$. Keep the namespaces separate, so a cuisine called Biryani and a family called biryani occupy different coordinates. All other entries are zero. Each mapped dish vector has length $\sqrt{3}$.

Average vectors within a base if variants occur together, then average distinct bases within each order. The user vector $u$ is the recency-weighted mean of these order vectors. For candidate vector $v$, use cosine similarity.

$$
\operatorname{affinity}(u,v)=\frac{u\cdot v}{\lVert u\rVert\lVert v\rVert}
$$

The result lies between 0 and 1. If the user vector is absent or zero, omit affinity for the group. This representation captures shared cuisine and dish families without requiring trained embeddings. Offer IDs remain authoritative for all actions.

### Spice, restaurant familiarity and confidence

- **Spice.** Exclude all five dessert bases from the historical spice calculation. Average distinct offers within each remaining base, then average the savoury bases in that order. Omit dessert-only orders from both the spice mean and its confidence count. Apply recency weighting across the remaining orders. An observed spice level of zero on a savoury dish is valid.
- **Candidate desserts.** If all candidates are desserts or no savoury history exists, omit the spice signal for the group. In a mixed group, assign desserts the mean spice-fit score of the savoury candidates. This makes spice neutral for dessert explanations and keeps the denominator common.
- **Familiarity.** Use the fraction of total recency weight delivered by the candidate restaurant, counting each order once.
- **Confidence.** Use $c=\min(n/5,1)$ for affinity and familiarity, where $n$ counts delivered orders in the window. Use $c_s=\min(n_s/5,1)$ for spice, where $n_s$ counts orders with savoury evidence. One qualifying order gives 20% of that signal’s full weight. Five give 100%.

A savoury average can still hide a customer who likes both very mild and very spicy meals. Treat it as weak evidence and honour explicit instructions.

### Exact reorder evidence

Count distinct delivered orders containing the exact dish ID. A unique leader with at least two deliveries qualifies as **Your usual**. With no clear leader, an eligible item from the latest delivery may say **Ordered last time**. For multiple items on that delivery, use the best current match, then dish ID. If the only eligible repeat came from an earlier delivery, use **Ordered before** or its exact count. Never claim it was the latest.

Validate a proposed reorder against the current offer through existing MCP discovery or a scoped menu lookup, including when the favourite falls outside the first search page. Skip the card if verification fails. A variant remains an alternative. Neither a remembered quantity nor a past confirmation authorises a new order.

## 4. Scoring, explanations and pagination

### First decide what is eligible

The v1 catalogue has 500 offers per city. Score all eligible offers in the server’s search, then paginate. Use `is_open` for availability. Check profile, active restrictions, unresolved cautions, declared allergens, diet, cost, quantity, deadline and current cart against the same offer. “Under ₹300” allows at most ₹299. “Up to ₹300” allows ₹300.

### Relevance groups and desserts

Apply these rules in order for personalized discovery (signed-in Genie and personal tokens, with a feature on). The first applicable difference determines the order. Compute numerical scores within the resulting groups.

1. Preserve explicit dish and restaurant matches, query relevance and current customer preferences. A request for milder food outranks historical spice affinity.
2. For suggestions and broad requests, put the five `dessert` bases in a lower group than otherwise comparable savoury dishes. This applies at breakfast, lunch, dinner **and with no meal signal**, including when time hints are off but memory is enabled. Apply this distinction before named-meal fit so an H dinner dessert cannot displace a comparable M savoury meal.
3. Skip dessert demotion when the customer explicitly asks for dessert or the effective meal is snack. Determine the effective meal from `prefer.meal` first, otherwise from the enabled clock. For instance, dinner requested at 17:00 gets dinner rules. A snack requested at 13:00 gets snack rules. A specific dish search, such as Rasmalai, keeps its direct match. A verified dessert may still occupy the separate **Order again** slot.
4. Apply named meal fit H before M before L, if supplied. Omit the implicit meal score in that case. A named meal never removes a lower-fit dish.
5. Keep groups separate during ranking, diversity and pagination. Backfill from a lower group when higher groups cannot supply enough distinct eligible options. If desserts are the only eligible offers, keep them available and describe them honestly.

For the MCP search, recognise broad discovery from the normalized request and catalogue match type. A welcome request or general recommendation with constraints such as price, diet, speed or spice is broad. An explicit dessert category, dessert cuisine or named sweet is dessert intent. Carry that intent through existing query or cuisine fields. Never depend on hidden chat state to infer it.

### Restaurant grouping

When `group` is omitted (restaurant grouping) for a personalized credential, apply the same relevance groups and scores to every eligible dish, then keep the first dish per restaurant in that scored order: the best eligible dish for this customer. Order restaurants by their chosen dish. This keeps one eligible result per restaurant, the existing response shape, `matching` count, offsets and eligibility filters, and lets explicit query relevance lead as before. Restaurant results are not round-robin diversified, because each restaurant already appears once. Evaluation callers and both-features-off keep the baseline restaurant path unchanged.

### Score within a group

| Signal | Weight in points | Value from 0 to 1 |
|---|---:|---|
| Food affinity | 30 × c | Cosine similarity from Section 3 |
| Typical spice | 15 × cₛ | 1 minus the absolute difference from the historical savoury mean divided by 5 |
| Implicit meal fit | 15 | High 1, medium 0.75, low 0.5. Omit outside the clock windows. |
| Rating | 15 | Average the dish and restaurant ratings, subtract 3, divide by 2 and clamp to [0, 1]. |
| Delivery speed | 10 | Inverse scaling with a 15-minute floor on the range |
| Affordability | 10 | Inverse scaling with a ₹100 floor on the price range for the same quantity |
| Restaurant familiarity | 5 × c | Recency-weighted share of orders from this restaurant |

For price or ETA $x$, use the entire eligible relevance group before pagination or diversity. If every value ties, assign **0.5** to every offer and never cite that signal as an advantage. Otherwise use

$$
s(x)=\frac{x_{\max}-x}{\max(x_{\max}-x_{\min},F)}
$$

Use $F=100$ for prices in rupees (10,000 in paise) and $F=15$ for ETA in minutes. The floor applies only to the denominator. A ₹14 range yields at most 1.4 weighted points. An eight-minute range yields at most 5⅓. Do not normalize these values a second time. Retain the full active weights in the final denominator. A floor changes ordering strength only. The basket policy still separately enforces the current total and ETA. Historical median spend has no role.

For each offer, sum its weighted values and divide by the sum of active weights. Omit unavailable optional signals consistently across the group. Missing mandatory eligibility data blocks the affected offer. Use full precision for ranking. Break mathematical ties using the existing dish rating, restaurant rating, ETA, price and dish ID order. The score measures relative relevance, with no claim about purchase probability.

Narrowing meal fit from a 0–1 range to 0.5–1 cuts its maximum separation from 15 to 7.5 points. After just one order the maximum affinity separation is 6 points. The clock can still outweigh weak evidence. The explicit preference groups above protect what the customer actually asked for. Compare measured contributions as described in Section 6 before tuning weights again.

### Choose reasons from evidence

For a scored card, compare each signal against the mean for the **entire eligible relevance group** before diversity, deduplication or pagination. Use the active weight, including confidence.

$$
\Delta_j(i)=w_j\bigl(s_j(i)-\overline{s_j}\bigr)
$$

Pick the largest positive contribution. Break ties by table order. Give one short, supported reason. For example, a speed advantage can say “About 19 min, faster than the other matches on average”. An affinity advantage can cite the strongest shared base, family or cuisine supported by the history. For a rating advantage show both ratings if both contributed. Use a meal reason only for high fit. Do not describe a medium-fit option as an ideal meal.

For a singleton, a tie on every signal, missing supporting evidence or an unsupported explanation, fall back to neutral facts such as **₹272 · about 19 min**. Never substitute an attractive story for the winning signal. A reserved reorder card uses verified frequency or recency because that is why it was selected. Diversity may change the final display order, so avoid claiming an offer ranked first unless that is established.

### Keep numbered choices stable

1. For a browsable Genie list, fetch up to **25** ranked matches through the existing tool limit. Persist the ordered batch, safe display facts, query and eligibility context in the owned conversation. Track how many are visible separately. Initially expose up to **10**. Only revealed choices can resolve an ordinal. Welcome suggestions use the separate three-card limit.
2. On “show more”, reveal the next ten saved choices, then the remaining five. An intervening meal boundary or new delivery does not reorder the saved batch. Reload and “go back” restore the same visible numbers. Never send hidden candidates to the model as selectable choices.
3. Beyond 25, begin a fresh search at offset zero. Skip exact IDs already saved or shown, then advance through returned offsets until there are enough unseen results, the search ends or the existing tool budget is reached. Append only unseen IDs. Never restart at the old offset after a ranking change. Preserve the existing 60-item list bound and six-call normal turn limit. If a limit is reached, retain progress where possible or offer a narrower search. Never claim exhaustion merely because a limit was reached.
4. If a profile or material eligibility constraint changes, invalidate the affected list and present a clearly new one. Recheck pending choices against current eligibility before revealing them, and always validate again before a cart action or preview. A stale choice must never silently select another dish.

**Guarantee.** Already displayed numbers remain bound to their original IDs, and appended pages avoid duplicate IDs. The original ordering is stable within each saved batch. A changing catalogue or scoring context can still lead to omissions across fresh searches. A complete snapshot across all pages would require a stronger contract or an owner-bound server snapshot. Neither is assumed here.

## 5. Complete meal and food-family reference

Use **Asia/Kolkata** on the server for a fresh request. Automatic suggestions and scoring use the same boundaries. A named meal always overrides the clock, including outside the automatic windows. Explicit dishes stay searchable at any time that the official availability policy permits.

| Local interval | Automatic context |
|---|---|
| 00:00–09:59 | None |
| 10:00–11:59 | Breakfast |
| 12:00–15:59 | Lunch |
| 16:00–18:59 | Snack |
| 19:00–22:59 | Dinner |
| 23:00–23:59 | None |

**Why these hours?** The catalogue lists 108 restaurants with 10:00–23:00 hours and 12 with 18:00–02:00 hours. The common daytime window is a conservative choice for automatic hints. It does not prove that every restaurant is open during that window. In particular, the later schedule starts at 18:00. Keep `is_open` authoritative and hours informational. Do not label an offer “open now” because it matches a meal. With no automatic context, omit the entire time signal and show a generic welcome prompt.

### Mapping rules

The [catalogue map](../src/commerce/dish-map.ts) defines the meal windows and the following rows.

The v1 data has no meal labels. The following table fixes the assumptions for repeatable scoring. **H = 1.00, M = 0.75, L = 0.50.** The four columns are breakfast, lunch, snack and dinner. With an explicitly named meal, use H before M before L as a preference. No label is an exclusion.

Strip a trailing `(Regular)`, `(Large)`, `(Special)` or `(Combo)` and then map `Veg Thali (Coastal)` to `Veg Thali`. Match the resulting base exactly after case and whitespace normalization. Retain the original display name, ID and offer metadata. All 91 coastal thali offers are vegetarian in the dataset even though their restaurant cuisine is Seafood. Cuisine and family labels must never determine diet or allergens.

Each comma-separated tag is one family feature. Only the five rows with the `dessert` family are excluded from spice learning. Unknown bases get their own base coordinate, a unique fallback family and medium meal fit. Do not infer ingredients from any tag.

| # | Base dish | Family tags | Breakfast | Lunch | Snack | Dinner |
|---:|---|---|:---:|:---:|:---:|:---:|
| 1 | Aloo Paratha | flatbread | H | M | M | M |
| 2 | Bhel Puri | chaat | L | M | H | M |
| 3 | Butter Chicken | chicken, curry | L | H | L | H |
| 4 | Chettinad Chicken | chicken, curry | L | H | L | H |
| 5 | Chicken Kathi Roll | chicken, roll | L | H | H | M |
| 6 | Chilli Paneer | paneer, stir-fry | L | H | H | H |
| 7 | Chocolate Brownie | dessert, baked | L | M | H | M |
| 8 | Chole Bhature | flatbread, chickpea | H | H | M | M |
| 9 | Crab Masala | seafood, curry | L | H | L | H |
| 10 | Dabeli | bread-snack | M | M | H | M |
| 11 | Dal Makhani | lentil, curry | L | H | L | H |
| 12 | Egg Biryani | biryani, egg, rice | L | H | L | H |
| 13 | Egg Fried Rice | fried-rice, egg, rice | L | H | M | H |
| 14 | Fish Fry | seafood, fried | L | H | M | H |
| 15 | Fruit Custard | dessert, pudding | M | M | H | M |
| 16 | Grilled Chicken Bowl | chicken, bowl | M | H | M | H |
| 17 | Gulab Jamun | dessert, mithai | L | M | M | H |
| 18 | Hyderabadi Chicken Biryani | biryani, chicken, rice | L | H | L | H |
| 19 | Idli Sambar | idli, tiffin | H | M | H | M |
| 20 | Jeera Rice | rice | L | H | L | H |
| 21 | Kadai Paneer | paneer, curry | L | H | M | H |
| 22 | Kung Pao Chicken | chicken, stir-fry | L | H | M | H |
| 23 | Lemon Rice | rice | M | H | M | M |
| 24 | Masala Dosa | dosa, tiffin | H | M | M | M |
| 25 | Medu Vada | vada, tiffin, fried | H | M | H | M |
| 26 | Millet Khichdi | khichdi, bowl | M | H | L | H |
| 27 | Mutton Biryani | biryani, mutton, rice | L | H | L | H |
| 28 | Mysore Masala Dosa | dosa, tiffin | H | M | M | M |
| 29 | Paneer Biryani | biryani, paneer, rice | L | H | L | H |
| 30 | Paneer Butter Masala | paneer, curry | L | H | L | H |
| 31 | Paneer Tikka Salad | paneer, salad | M | H | M | H |
| 32 | Pani Puri | chaat | L | M | H | M |
| 33 | Pav Bhaji | bread-snack, pav | L | H | H | H |
| 34 | Peanut Chikki | dessert, mithai | M | L | H | L |
| 35 | Prawn Curry | seafood, curry | L | H | L | H |
| 36 | Quinoa Salad | salad, bowl | M | H | M | H |
| 37 | Rasmalai | dessert, mithai | L | M | M | H |
| 38 | Rava Upma | upma, tiffin | H | M | H | L |
| 39 | Rogan Josh | mutton, curry | L | H | L | H |
| 40 | Schezwan Fried Rice | fried-rice, rice | L | H | M | H |
| 41 | Sprouts Chaat | chaat, salad | M | M | H | M |
| 42 | Vada Pav | bread-snack, pav, vada | M | M | H | M |
| 43 | Veg Dum Biryani | biryani, rice | L | H | L | H |
| 44 | Veg Hakka Noodles | noodles, stir-fry | L | H | M | H |
| 45 | Veg Manchurian | stir-fry | L | H | H | H |
| 46 | Veg Thali | thali | L | H | L | H |

## 6. Worked comparison using real offers

Use an empty Bengaluru cart, the city fallback location, a vegetarian profile excluding peanuts, a strict ₹300 ceiling and a 30-minute deadline. Compare the four offers in the best “spicy” group. All have spice level 4. The example uses the implicit lunch context at 13:00, with both features on. Scores are calculated before any reserved reorder slot, variant removal or diversity adjustment.

| Offer | Dish and restaurant | Price | ETA | Dish / restaurant rating | Lunch |
|---|---|---:|---:|---|:---:|
| D2114 | Mysore Masala Dosa (Regular) · Sweet Corner 85 | ₹272 | 19 min | 4.7 / 4.6 | M |
| D1815 | Kadai Paneer (Regular) · Tadka Cafe 73 | ₹272 | 27 min | 4.5 / 4.6 | H |
| D0618 | Kadai Paneer (Regular) · Dosa Co 25 | ₹272 | 27 min | 3.2 / 3.6 | H |
| D2421 | Chole Bhature (Special) · Dosa Junction 97 | ₹286 | 24 min | 4.1 / 3.8 | H |

For illustration, compare no history, one delivery of D1815 and five separate deliveries of D1815. All historical orders contain only that offer. Food affinity in table order is 0, 1, 1 and 1/3. Chole Bhature shares the North Indian cuisine coordinate with Kadai Paneer. Spice contributes equally to all four offers when history exists. Only D1815 gains restaurant familiarity.

| Offer | No history | One D1815 delivery | Five D1815 deliveries |
|---|---:|---:|---:|
| D2114 | 0.607167 | 0.555972 | 0.453583 |
| D1815 | 0.560500 | 0.633750 | 0.780250 |
| D0618 | 0.388000 | 0.473333 | 0.644000 |
| D2421 | 0.482500 | 0.485417 | 0.491250 |

**Check the arithmetic.** Prices span ₹272–₹286 and ETAs span 19–27 minutes. In table order the price contributions are 1.4, 1.4, 1.4 and 0 points. ETA contributes 80/15, 0, 0 and 30/15 points. D2114 has a mean rating of 4.65, so its normalized rating is 0.825. Its cold-start score is $(11.25+12.375+80/15+1.4)/50=0.6071667$ approximately.

D2114 leads without history. After one D1815 delivery, D1815 earns $(6+3+15+11.625+0+1.4+1)/60=0.63375$, ahead of D2114. After five, D1815 remains first. Both Kadai Paneer offers are scored, but only one can occupy a welcome slot. Round only for display.

### How much did each signal actually separate these offers?

For each signal, subtract the lowest weighted contribution from the highest. The table reports **points before division** by 50, 60 or 100 active points respectively. Compare signals within a column. Divide by that column’s denominator for comparisons across histories.

| Signal | No history / 50 | One delivery / 60 | Five deliveries / 100 |
|---|---:|---:|---:|
| Food affinity | — | 6 | 30 |
| Spice | — | 0 | 0 |
| Meal fit | 3.75 | 3.75 | 3.75 |
| Rating | 9.375 | 9.375 | 9.375 |
| ETA | 5.333333 | 5.333333 | 5.333333 |
| Affordability | 1.4 | 1.4 | 1.4 |
| Familiarity | — | 1 | 5 |

The 15-point spice weight gives zero separation here because all four offers are equally spicy. The new range floors reduce the influence of small differences while preserving the correct direction for price and ETA.

**Explanation checks.** For D2114 without history, rating contributes 3.84375 points above the group average. ETA contributes 3.5, so the reason is rating. The owner can see “Dish 4.7/5 · restaurant 4.6/5”. For D1815 after five deliveries, affinity contributes 12.5 points above average and wins. A separately reserved reorder card can cite its actual delivery count.


## Verification

[Unit tests](../tests/unit/recommend.test.ts) exercise the score and tie breaks. [Integration tests](../tests/integration/recommend/) exercise owner isolation, feature combinations, HTTP metadata and repeated choices. [Browser checks](../tests/e2e/recommend.spec.ts) cover how recommendations appear. The [sample evaluation](EVALUATION.md) uses evaluation identities, so its scores cannot establish the quality of a customer's personalized ranking.
