export type EvidenceReviewStatus = "pending" | "revision_requested" | "attested";
export type EvidenceReviewDecision = "request_revision" | "attest";

export function evidenceReviewTransition(
  current: string | null | undefined,
  decision: EvidenceReviewDecision,
): EvidenceReviewStatus | null {
  if ((current ?? "pending") !== "pending") return null;
  return decision === "attest" ? "attested" : "revision_requested";
}
