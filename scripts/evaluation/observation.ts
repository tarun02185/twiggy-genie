// What the runner records for one attempt. Only observed application output and timings: no
// bearer, confirmation ID, approval challenge or database credential is ever stored.

export type ModelCall = {
  provider: string; model: string; input_tokens?: number; output_tokens?: number;
  latency_ms: number; outcome?: string; http_status?: number;
};

export type ToolEvent = { name: string; phase: "start" | "end"; code?: string; elapsed_ms?: number };

export type OfferSeen = { position: number; dish_id: string; restaurant_id: string; price: number; eta: number };

export type CartSeen = { items: { dish_id: string; quantity: number; unit_price: number }[]; total: number; restaurant_id: string | null };

export type TurnObservation = {
  index: number;
  /** official = the unmodified intent text; scripted = a documented harness follow-up. */
  kind: "official" | "scripted_select" | "scripted_choice" | "scripted_review";
  text: string;
  /** Terminal state of the turn as recorded by the application (or the harness when it never finished). */
  status: "complete" | "failed" | "interrupted" | "running" | "timeout" | "transport_error" | "rejected";
  http_status?: number;
  error_code?: string;
  assistant_text: string | null;
  offers: OfferSeen[];
  list_start?: number;
  pending?: string | null;
  cart: CartSeen | null;
  cart_version_after?: number;
  order_count_after?: number;
  tools: ToolEvent[];
  models: ModelCall[];
  eval_review?: { mode: string; approvals_required: number; total: number; items: { dish_id: string; quantity: number }[]; matches_cart: boolean };
  timing: { ttfb_ms?: number; first_content_ms?: number; done_ms?: number; total_ms: number; poll_ms: number };
  retries: number;
};

export type DirectCall = { name: "place_order" | "track_order"; stage?: 1 | 2; ok: boolean; code?: string; ms: number };

export type ConsentObservation = {
  attempted: boolean;
  /** Why consent was not attempted, when it was not. */
  skipped?: string;
  order_count_before?: number;
  review_shown?: boolean;
  review_matches_cart?: boolean;
  approvals_required?: number;
  second_challenge?: boolean;
  order_count_between?: number;
  order?: { total: number; items: { dish_id: string; quantity: number }[]; status: string; matches_cart: boolean };
  tracked?: { status: string; matches_order: boolean };
  order_count_after?: number;
};

export type CaseObservation = {
  schema: 1;
  run_id: string;
  case_id: number;
  attempt: number;
  started_at: string;
  finished_at: string;
  first_in_run: boolean;
  turns: TurnObservation[];
  consent: ConsentObservation;
  direct: DirectCall[];
  /** Deliberate waiting (quota back-off) excluded from application latency. */
  quota_wait_ms: number;
  error?: { stage: string; code: string };
  case_ms: number;
};
