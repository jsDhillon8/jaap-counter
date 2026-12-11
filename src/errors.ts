/* Reading thrown values safely: `catch (err)` gives `unknown`. */

/** The error's message, or undefined if it has none. */
export function errorMessage(err: unknown): string | undefined {
  if (err instanceof Error) return err.message || undefined;
  if (typeof err === "object" && err !== null && "message" in err && typeof err.message === "string") {
    return err.message || undefined;
  }
  return undefined;
}

/** A Firebase-style error code (e.g. "auth/popup-blocked"), if any. */
export function errorCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err && typeof err.code === "string") {
    return err.code;
  }
  return undefined;
}
