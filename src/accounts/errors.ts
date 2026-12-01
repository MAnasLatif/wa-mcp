/** A problem that the caller can solve. Its message is safe to show. */
export class AccountError extends Error {
  override readonly name: string = "AccountError";
}

/**
 * WhatsApp did not confirm an action in time, so it may or may not have happened. It must
 * never be repeated automatically, because a repeated message cannot be taken back.
 */
export class UnknownResultError extends AccountError {
  override readonly name = "UnknownResultError";
}

/** A chat, message or contact that the account does not have. Its message is safe to show. */
export class NotFoundError extends AccountError {
  override readonly name = "NotFoundError";
}
