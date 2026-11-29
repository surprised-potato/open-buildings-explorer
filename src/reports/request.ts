/** A report asked for from elsewhere in the app (e.g. the barangay inspector), picked up when the Reports panel opens. */
let pending: string | null = null;

export function requestReport(id: string): void {
  pending = id;
}

export function takeReportRequest(): string | null {
  const id = pending;
  pending = null;
  return id;
}
