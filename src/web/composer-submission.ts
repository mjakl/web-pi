// The composer can learn the destination or that Pi has reserved admission
// before the operation completes. Only the terminal receipt confirms success.
export const COMPOSER_RECEIPTS = "X-Web-Pi-Composer-Receipts";
export const RECEIPT_TYPE = "application/x-ndjson";

export type SubmissionReceipt =
  | { created: string }
  | { admitted: true }
  | { accepted: true; notice?: string; location?: string }
  | { error: string };
