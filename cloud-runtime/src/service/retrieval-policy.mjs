// 只有明确完成许可复核、且文件为已下载的现行资料，才允许进入规范性 RAG。
// 未知状态默认拒绝，避免把“公开可访问”误当成“可用于商业检索/训练”。
export const retrievalPolicyVersion = "license-current-governance-v1";
export const retrievalLicenseStatuses = Object.freeze([
  "approved",
  "internal",
  "licensed",
  "permitted",
  "public_domain",
]);

const allowedStatuses = new Set(retrievalLicenseStatuses);
const blockedGovernancePolicies = new Set([
  "blocked_unreviewed",
  "blocked_not_downloaded",
  "blocked_historical",
  "blocked_metadata",
  "blocked_duplicate_review",
  "blocked_license_review",
  "blocked_unclassified",
]);

export function isRetrievalSourceAllowed(source) {
  if (!source || source.source_status !== "downloaded") return false;
  if (source.is_current === false) return false;
  if (!allowedStatuses.has(String(source.license_status || "").trim().toLowerCase())) return false;
  if (source.duplicate_role && source.duplicate_role !== "unique") return false;
  if (source.retrieval_policy && blockedGovernancePolicies.has(String(source.retrieval_policy).trim().toLowerCase())) return false;
  return true;
}
