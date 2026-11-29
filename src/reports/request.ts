import type { ReportScope } from './units';

/** A report asked for from elsewhere in the app (e.g. the barangay inspector), picked up when the Reports panel opens. */
export interface ReportRequest {
  topic: string;
  scope: ReportScope;
}

let pending: ReportRequest | null = null;

export function requestReport(req: ReportRequest): void {
  pending = req;
}

export function takeReportRequest(): ReportRequest | null {
  const r = pending;
  pending = null;
  return r;
}
