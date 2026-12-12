export function getPgErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return '';
  }
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string' && direct) {
    return direct;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === 'object' && cause !== null) {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string' && causeCode) {
      return causeCode;
    }
  }
  return '';
}

export function getPgConstraintName(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return '';
  }
  const direct = (error as { constraint_name?: unknown; constraint?: unknown }).constraint_name ??
    (error as { constraint?: unknown }).constraint;
  if (typeof direct === 'string' && direct) {
    return direct;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === 'object' && cause !== null) {
    const causeConstraint =
      (cause as { constraint_name?: unknown; constraint?: unknown }).constraint_name ??
      (cause as { constraint?: unknown }).constraint;
    if (typeof causeConstraint === 'string' && causeConstraint) {
      return causeConstraint;
    }
  }
  return '';
}
