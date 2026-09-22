const positiveInteger = (value, fallback) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

// Local adapter defaults only.  No API endpoint, Token, or database setting is
// defined here so this configuration is safe to copy to a staging host.
export const mineruEvidenceConfig = Object.freeze({
  dryRunOnly: true,
  maxSegmentChars: positiveInteger(process.env.MINERU_EVIDENCE_MAX_SEGMENT_CHARS, 1800),
  minSegmentChars: positiveInteger(process.env.MINERU_EVIDENCE_MIN_SEGMENT_CHARS, 4),
  contentListCandidates: Object.freeze(["full_content_list.json", "full_content_list_v2.json", "content_list.json"]),
});
