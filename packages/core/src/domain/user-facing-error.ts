/**
 * An error whose message was written for the person using the dashboard. Any
 * other error is logged and shown as "Something went wrong", because raw
 * messages can carry internals. Never put untrusted or secret text in here.
 */
export class UserFacingError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'UserFacingError';
  }
}
