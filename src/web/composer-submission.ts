// The composer can learn its destination before the operation completes. Only the terminal receipt confirms success.
export const COMPOSER_RECEIPTS = "X-Web-Pi-Composer-Receipts";
export const RECEIPT_TYPE = "application/x-ndjson";

export type SubmissionReceipt =
  | { created: string }
  | { accepted: true; notice?: string; location?: string; dialog?: string }
  | { error: string };
