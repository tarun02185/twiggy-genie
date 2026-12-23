# Twiggy Genie | Personalized recommendations

**Final design for P07.6 · 23 December 2026 · Baseline P07.5 · Revised 23 December 2026: personal MCP credentials receive personalization**

Genie should help a customer find a meal that fits today’s request, remember what they have ordered before and offer useful ideas at different times of day. A recommendation never changes the cart. The customer still chooses, reviews and confirms the order.

| Capability | Customer experience | Evidence to demonstrate |
|---|---|---|
| Personalization | Two customers can see different dishes for the same broad request. | Hold eligibility and time fixed, then vary only the customer's history. |
| Preference memory (G2) | A previous order can reappear in a new chat with a truthful reason and current price. | Complete a delivery, start another chat and check the exact offer. |
| Time-based suggestions (bonus) | A first-time user can get breakfast or snack ideas without providing a history. | Compare the same eligible candidates at 10:30 and 17:00 India time. |

The weights, food families and meal labels below are testable design choices. Section 6 gives a numerical example with real catalogue offers and hypothetical histories. No deployment or measured improvement in ordering behaviour is claimed.

## 1. Who receives personalized results?

**Every authenticated customer channel gets the new ranking: a verified, signed-in Genie session and a live personal MCP token.** Both belong to the same customer account, profile, cart and order history, so preference memory is shared across channels. A customer who often orders Mysore Masala Dosa through Genie gets that history when asking Claude for breakfast through a personal token, and an order completed through Claude informs later Genie suggestions. The MCP server resolves the credential, live session where applicable, owner and scope before selecting a ranking path. Eligibility comes only from the verified server-side credential type and owner. A caller cannot activate or suppress personalization by supplying a name, user ID, flag, prompt or extra parameter, and external assistants need not ask for it. There is no `prefer.personalized` input and no new tool.

| Principal or operation | Behaviour |
|---|---|
| Standard delegated Genie credential for a signed-in web customer | When a recommendation feature is enabled, apply the new ranking to eligible `search_restaurants` discovery, with `group:"dish"` and with the default restaurant grouping. Uses the owner's delivered history and the clock under the feature switches. Receives private reasons in `_meta` (dish grouping). |
| Personal MCP token, including several tokens issued to the same customer | Same ranking as Genie under the same feature switches, with the same engine, history and clock, for both groupings. History is the owner's, so every valid token of that owner shares it; it is never keyed by token. Never receives private reasons, history, vectors, counts or scores; results use the ordinary public response. External checkout and approval are unchanged. |
| Evaluation bearer, including evaluation chat | Preserve P07.5 ordering for calls without a named meal. No history lookup and no clock signal. An explicitly supplied meal can reorder otherwise equal dish matches. No private reasons. Never branch on fixture IDs or inferred test traffic. |
| Full menus, replacements, cart and checkout | Preserve existing behaviour. A placement-only Genie credential has no discovery access. |
| Missing, invalid, expired or revoked credentials | Use existing authentication failure handling. Revoking one personal token stops that token at once and deletes no history. |

Keep `ENABLE_MEMORY` and `ENABLE_TIME_HINTS` independent; they apply identically to Genie and personal tokens. With both off and no named meal, preserve the P07.5 ranking for every credential. With either on, apply the new ranking for personalized credentials, including the broad-request dessert rule. Memory off means no history lookup or reorder card. Time hints off means no implicit clock input. An explicit meal is a caller preference and works independently of these switches.

### Named meals in the search contract

Add one optional input to the `search_restaurants` preference object, **`prefer.meal`**, accepting exactly `breakfast`, `lunch`, `snack` or `dinner`. Preserve existing spice and cuisine preferences. Use a search-specific schema so menus and write tools do not inherit the extension. Reject unsupported values through normal schema validation. The field never widens eligibility, grants personalization or becomes a basket restriction.

- For a named meal, Genie sends the validated value on the actual MCP call. No active-turn lookup is needed. Preserve it across “show more” and same-request refinements. A new unrelated request starts without it.
- When omitted, there is no new named-meal behaviour. Evaluation calls retain P07.5 ordering. Genie and personal tokens use their normal feature switches. Never insert a clock-derived default into the tool input.
- For dish searches, use an explicitly requested meal’s H, M, L order once within otherwise comparable results. It overrides the implicit clock, including outside automatic hours. For evaluation callers, and for any caller while both features are off, this is the only extra ordering criterion, ahead of the original rating tie-breaks. It never enables the new numerical scorer, dessert demotion, historical lookup or private reasons for those callers, and their restaurant grouping stays unchanged. For personalized credentials with a feature on, the named meal is a relevance group inside the new ranking (Section 4) for both groupings.

### Architecture

```mermaid
flowchart TD
    A["Customer request"] --> B["Genie validates intent and active constraints"]
    B --> C["MCP search with verified principal"]
    D["External MCP client with personal token"] --> C
    X["Evaluation client"] --> C
    C --> E["Apply commerce policy to each offer"]
    E --> F{"Genie or personal credential, feature on?"}
    F -->|No: evaluation, or both off| G["Baseline with optional named meal"]
    F -->|Yes| H["Group by current request relevance"]
    I["Owner's delivered orders from every channel"] --> J["Compute taste and familiarity"]
    J --> K["Score within each group"]
    L["Named meal or India time"] --> K
    H --> K
    K --> P{"Grouping"}
    P -->|dish| M["Diversify; reasons for Genie only"]
    P -->|restaurant| Q["Best scored dish per restaurant, restaurants in that order"]
    M --> N["Save a bounded list for chat"]
    M --> R["Public result for personal token"]
    Q --> R
```

Keep the existing Next.js, TypeScript, PostgreSQL and MCP architecture. Genie still calls the real HTTP MCP endpoint. The LLM can interpret open-ended phrases, including “aaj kuch alag chahiye”. The controller validates critical details. Ranking and reason selection need no extra model calls.

### Private reasons in MCP results

On successful, personalized signed-in Genie dish searches only, put per-offer reason codes in the top-level MCP tool result’s **`_meta`** field under `twiggy.genie/reasons`. Key entries by returned dish ID. Choose from affinity, spice, meal, rating, speed, affordability and familiarity. Carry only the minimal validated evidence needed for an owner-visible explanation. Never include raw history, addresses, profile fields, order IDs or vectors. Omit this key for personal tokens (even for the same owner), evaluation, unauthenticated requests, other tools, errors and baseline searches. Personal tokens receive personalized order only, through the existing public `content` and `structuredContent`, with no scores, codes, counts, history or vectors. Preserve unrelated protocol metadata.

The trusted Genie adapter must extract and validate the private entry, then construct a separate allowlisted model result. Keep raw metadata and codes out of `content`, `structuredContent`, text mirrors, browser payloads, SSE, logs, traces, prompts and subsequent model context. Render approved human-readable reasons separately for the authenticated owner. Never echo the raw MCP result or save it in the transcript. If evidence is missing, invalid or references an absent ID, use neutral facts. Verify the actual HTTP boundary in both supported protocol modes.

Reference for the result envelope and metadata keys — [MCP tool result schema](https://modelcontextprotocol.io/specification/2025-11-25/schema#calltoolresult) and [general metadata fields](https://modelcontextprotocol.io/specification/2025-11-25/basic#_meta).

## 2. What customers see

On a new empty chat, show **up to three distinct base dishes in total**. One of these places may be an **Order again** card. Keep the composer visible. Restore the saved thread on return. An active clarification, replacement or checkout review takes priority over new ideas.

| Situation | Response |
|---|---|
| First visit | Use current restrictions, meal context, ratings, price and ETA. Offer editable suggestions. Never invent a favourite or claim local popularity. |
| One delivered order | If eligible, offer an exact item from it with “Ordered last time”. Give personal taste a small influence on the other cards. |
| Clear repeated favourite | Reserve at most one card for “Your usual”. Fill the rest with distinct eligible alternatives. |
| “My usual” with two plausible favourites | Ask which one. A display tie-breaker cannot resolve consent or intent. |
| “Something nice” | Ask one focused preference question. Keep the cart unchanged. |
| “Aaj dosa nahi, kuch alag chahiye” | Exclude the dosa family from this request, suppress its reorder card and retain the underlying history. |
| “Mild today” after frequent spicy orders | Current taste takes precedence. Do not update a permanent preference from one request. |
| Active basket | Prioritise compatible additions. Quote the projected basket total. A different restaurant still requires an explicit switch. |
| New city, tighter cap, new allergy or unresolved caution | Recheck the exact historical offer. Hide it if ineligible. For a direct request, explain the conflict and offer verified alternatives. |

If a card is reserved, **remove its entire base dish from the other welcome slots**, including sizes, combos and copies from other restaurants. Remove each subsequently selected base as well. Backfill from eligible alternatives, varying restaurants where possible. Show fewer cards when necessary. Keep variants accessible through a specific search or full menu. Masala Dosa and Mysore Masala Dosa are different bases in the same family.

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

A savoury average can still hide a customer who likes both very mild and very spicy meals. Treat it as weak evidence and honour explicit instructions. Revisit a spice distribution only if tests show a persistent problem.

### Exact reorder evidence

Count distinct delivered orders containing the exact dish ID. A unique leader with at least two deliveries qualifies as **Your usual**. With no clear leader, an eligible item from the latest delivery may say **Ordered last time**. For multiple items on that delivery, use the best current match, then dish ID. If the only eligible repeat came from an earlier delivery, use **Ordered before** or its exact count. Never claim it was the latest.

Validate a proposed reorder against the current offer through existing MCP discovery or a scoped menu lookup, including when the favourite falls outside the first search page. Skip the card if verification fails. A variant remains an alternative. Neither a remembered quantity nor a past confirmation authorises a new order.

## 4. Scoring, explanations and pagination

### First decide what is eligible

The v1 catalogue has 500 offers per city. Score all eligible offers in the server’s search, then paginate. Use `is_open` for availability. Check profile, active restrictions, unresolved cautions, declared allergens, diet, cost, quantity, deadline and current cart against the same offer. “Under ₹300” allows at most ₹299. “Up to ₹300” allows ₹300.

### Relevance groups and desserts

Apply these rules in order for personalized discovery (signed-in Genie and personal tokens, with a feature on). The first applicable difference determines the order. Compute numerical scores within the resulting groups.

1. Preserve explicit dish and restaurant matches, query relevance and current customer preferences from P07.5. A request for milder food outranks historical spice affinity.
2. For suggestions and broad requests, put the five `dessert` bases in a lower group than otherwise comparable savoury dishes. This applies at breakfast, lunch, dinner **and with no meal signal**, including when time hints are off but memory is enabled. Apply this distinction before named-meal fit so an H dinner dessert cannot displace a comparable M savoury meal.
3. Skip dessert demotion when the customer explicitly asks for dessert or the effective meal is snack. Determine the effective meal from `prefer.meal` first, otherwise from the enabled clock. For instance, dinner requested at 17:00 gets dinner rules. A snack requested at 13:00 gets snack rules. A specific dish search, such as Rasmalai, keeps its direct match. A verified dessert may still occupy the separate **Order again** slot.
4. Apply named meal fit H before M before L, if supplied. Omit the implicit meal score in that case. A named meal never removes a lower-fit dish.
5. Keep groups separate during ranking, diversity and pagination. Backfill from a lower group when higher groups cannot supply enough distinct eligible options. If desserts are the only eligible offers, keep them available and describe them honestly.

For the MCP search, recognise broad discovery from the normalized request and catalogue match type. A welcome request or general recommendation with constraints such as price, diet, speed or spice is broad. An explicit dessert category, dessert cuisine or named sweet is dessert intent. Carry that intent through existing query or cuisine fields. Never depend on hidden chat state to infer it. Do not add a second public parameter.

### Restaurant grouping

When `group` is omitted (restaurant grouping) for a personalized credential, apply the same relevance groups and scores to every eligible dish, then keep the first dish per restaurant in that scored order: the best eligible dish for this customer. Order restaurants by their chosen dish. This keeps one eligible result per restaurant, the existing response shape, `matching` count, offsets and eligibility filters, and lets explicit query relevance lead as before. Restaurant results are not round-robin diversified, because each restaurant already appears once. Evaluation callers and both-features-off keep the P07.5 restaurant path unchanged.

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

The v1 data has no meal labels. The following table fixes the assumptions for repeatable scoring. **H = 1.00, M = 0.75, L = 0.50.** The four columns are breakfast, lunch, snack and dinner. With an explicitly named meal, use H before M before L as a preference. No label is an exclusion.

Strip a trailing `(Regular)`, `(Large)`, `(Special)` or `(Combo)` and then map `Veg Thali (Coastal)` to `Veg Thali`. Match the resulting base exactly after case and whitespace normalization. Retain the original display name, ID and offer metadata. All 91 coastal thali offers are vegetarian in the dataset even though their restaurant cuisine is Seafood. Cuisine and family labels must never determine diet or allergens.

Each comma-separated tag is one family feature. Only the five rows with the `dessert` family are excluded from spice learning. For a future unknown base, use its own base coordinate, a unique fallback family and medium meal fit. Flag it for mapping review. Do not infer ingredients from any tag.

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

These controlled calculations do not establish catalogue-wide quality. In a separate diagnostic, compare cold-start dinner suggestions across all six cities and four diets. Record how many distinct savoury options were available, the first card and the number of desserts in the top three. Report denominators, constraints and fallback cases. The reviewer’s earlier dessert counts describe a prior simulation and are not release targets.

## 7. Acceptance checks

Use fixed server clocks, independent owners and controlled histories. These are expected outcomes for later tests, separate from the official evaluation run.

| ID | Test | Required result |
|---|---|---|
| R01 | Same search without a named meal, owner profile and cart at 13:00 and 17:00 for eval MCP and evaluation chat, and for personal MCP with both features off | Ordered IDs and page offsets match P07.5 when other inputs are fixed. Adding owned deliveries does not change these paths. No private reasons; no history reads for evaluation or with memory off. |
| R02 | Signed-in Genie and personal MCP, one flag at a time and both off | History changes only memory-enabled ranking. Clock changes only time-enabled ranking. Both off with no named meal reproduces P07.5. An invalid credential fails authentication. |
| R03 | Delivery and isolation | At 149 seconds the order contributes nothing. At 150 seconds it can affect the next fresh search without a tracking visit. Cancelled orders stay excluded. A second owner sees no evidence of the first. |
| R04 | History weighting | Ten portions count once. Two variants of one base share one base contribution. An order aged 30 days has half the weight of a fresh order. Select ten orders before expanding lines. |
| R05 | Taste and confidence | With one and five qualifying deliveries reproduce Section 6. Reverse the history in a separate controlled comparison and verify that the matching dish gains relative score. An explicit mild request still outranks incompatible historical taste. |
| R06 | Dessert handling | Two spice-0 Rasmalai orders and two spice-4 dosa orders yield a savoury mean of 4 and spice confidence 0.4. Dessert-only history omits spice. A dessert candidate cannot win a spice explanation. |
| R07 | Ratings, price and ETA | Rating means 3, 4 and 5 map to 0, 0.5 and 1. Clamp below 3. All else equal, a cheaper eligible offer never loses affordability because of past spending. Equal costs or ETAs give no relative advantage. |
| R08 | Clock boundaries | At 09:59, 10:00, 11:59, 12:00, 15:59, 16:00, 18:59, 19:00, 22:59 and 23:00 expect none, breakfast, breakfast, lunch, lunch, snack, snack, dinner, dinner and none. Midnight and 01:59 are neutral. |
| R09 | Named meal and clock override | Verify the HTTP call actually sends `prefer.meal` for each of the four named meals. At 10:30 and 23:30 a dinner request orders otherwise equivalent H, M and L matches in that order, with no implicit meal points. Omission preserves ordinary clock behaviour. Without a named meal, otherwise equal Masala Dosa and Bhel Puri switch order between 10:30 and 17:00. A named dish stays searchable. Closed offers remain excluded. |

| R10 | Mapping coverage | Every one of the 3,000 offers resolves to exactly one of the 46 rows, including stacked coastal suffixes. Every row has family tags and four valid labels. All five dessert bases are excluded from spice learning. |
| R11 | Reasons | Reproduce the two dominant reasons in Section 6. For an all-tie group, singleton or absent evidence, use neutral facts. A factual reorder label requires evidence for the exact ID. |
| R12 | Reorder and duplicate handling | One prior delivery supports “Ordered last time”. A unique repeated leader supports “Your usual”. Tied favourites require clarification on request. A reserved D1815 card excludes D0618 and all Kadai Paneer variants from the other two slots. |
| R13 | Stable batch | For 25 eligible results show 10, then 10, then 5. Cross a clock boundary and complete a delivery between pages. Reload and restore numbers without reranking or another search for that batch. An unrevealed ordinal cannot act. |
| R14 | Continuation | Move a previously unseen ID into the first fresh page after result 25. Rescan from zero, append it once, skip all saved IDs, respect call and list limits and retain displayed numbers. Do not claim a complete global snapshot. |
| R15 | Changed constraints and actions | Changing city, diet, budget or allergy invalidates affected suggestions. A newly restricted favourite cannot be added. Two D2114 units cost ₹544 and exceed the example cap. Preserve the original cart. Browsing never writes. |
| R16 | Resilience and consent | A history outage removes behavioural signals. Missing authoritative safety data prevents unsafe offers and actions. Preserve both approval stages above ₹2,000. Verify no extra model calls and record warm and cold latency separately. |
| R17 | Broad recommendations and desserts | Run breakfast, lunch, dinner and no-meal cases with at least three comparable distinct savoury bases. No dessert may displace one of those three, even if the sweet has a higher rating or meal fit. Verify neutral hours and time hints off with memory on. Dessert-only results remain available. |
| R18 | Exceptions and prevalence | Test a named Rasmalai, explicit dessert discovery, implicit and explicit snack, dinner during snack hours and one eligible dessert reorder. Skip demotion only in the applicable cases. Keep the three-card and duplicate-base rules. Record the 24-profile dinner diagnostic separately. |
| R19 | Price and ETA floors | For ₹272 vs ₹286 the weighted gap is 1.4. For 19 vs 27 min it is 80/15. Equal values each get 0.5 before weighting. At and above ₹100 or 15 min, extremes span 0–1. Verify paise conversion, all 12 scores in Section 6 within 0.000001, and both winning reason codes. |
| R20 | Search contract and compatibility | Discover the optional enum in both MCP modes. Test all four values, omission, invalid strings, null and unrelated fields. Accept only the four strings or omission. Evaluation calls without the field, and personal calls while both features are off, retain P07.5 IDs, offsets and response shape. Explicit evaluation meal ordering remains deterministic across clocks, with identical eligible ID sets, no history and no private reasons. Personal calls keep the response shape with personalized order. Menus and writes stay unchanged. |
| R21 | Metadata isolation and fallback | Over real HTTP check the private reasons key on eligible signed-in Genie results only. Inspect text mirrors, structured results, provider requests including retries and later turns, browser events, logs and stored transcripts for leakage of a unique test marker. Check absence on personal (including personalized personal results), eval, expired, failed and baseline requests. Dropped, malformed or unknown-ID metadata yields neutral display facts without affecting rank or actions. |
| R22 | Cross-platform consistency | The same owner gets the same ordered IDs, offsets and `matching` through signed-in Genie MCP and a personal token for an identical query, grouping, constraints, clock and history. Only Genie carries `_meta` reasons. |
| R23 | Genie-to-MCP learning | A delivered order placed through the Genie checkout path changes the next personal-token search for that owner. |
| R24 | MCP-to-Genie learning | A delivered order placed through a personal token changes the next Genie search for that owner. |
| R25 | Multiple personal tokens | Two valid personal tokens of one owner return the same personalized ranking. Revoking one makes it fail authentication at once; the other still sees the full history. |
| R26 | Cross-owner isolation | Two owners with identical profiles but different histories get independently personalized results through Genie and personal tokens. Neither owner's evidence affects the other. |
| R27 | Evaluation determinism | Evaluation credentials retain P07.5 ranking across clocks and order histories when `prefer.meal` is omitted, with no history reads. |
| R28 | External metadata isolation | Personal-token results contain no `_meta` reasons, history, order counts, vectors, scores or reason codes in `content`, `structuredContent` or metadata, in both protocol modes. |
| R29 | Default restaurant grouping | With `group` omitted, a personal token gets personalized restaurant order and best-dish choice, exactly one eligible result per restaurant, the existing response shape, offsets and `matching`, and query relevance first. |
| R30 | Feature-flag rollback | For Genie and personal tokens: memory only, time only, both on and both off behave as R02; both off reproduces P07.5 for every credential. |

## 8. Scope and integration checks

- **Integration.** Test the search-only optional input, private MCP result metadata (Genie only), personalization through personal tokens with shared owner history, hidden versus revealed choices, and both supported HTTP protocol modes. Use the windows in Section 5 for this phase. The six existing specifications remain unchanged. Record any future specification reconciliation separately.
- **First release** uses owner-scoped PostgreSQL reads and the existing MCP workflow. With 500 offers per city, retrieving the top 500 through a vector index would eliminate no candidates. No new paid service, feature store or background training job is needed.
- **Later**, consider explicit feedback, an opt-out and consent-aware impression logging. Training a purchase predictor and measuring conversion through A/B tests require interaction data and sufficient traffic. The supplied archive contains neither.

*Evidence base — organizer brief, supplied v1 catalogue and README, P07.5 progress report, project specifications and the design review. The previously reported changes in top-five overlap and average ratings used an assumed mapping. They are not acceptance targets.*
