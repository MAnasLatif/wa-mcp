/** A problem that the caller can solve. Its message is safe to show. */
export class AccountError extends Error {
  override readonly name: string = "AccountError";
}

/** A chat, message or contact that the account does not have. Its message is safe to show. */
export class NotFoundError extends AccountError {
  override readonly name = "NotFoundError";
}
