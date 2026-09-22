import test from 'node:test';
import assert from 'node:assert/strict';
import { isRetrievalSourceAllowed, retrievalPolicyVersion } from '../src/service/retrieval-policy.mjs';

test('retrieval policy rejects unreviewed, historical and non-downloaded sources', () => {
  assert.equal(isRetrievalSourceAllowed({ source_status: 'downloaded', is_current: true, license_status: 'approved' }), true);
  assert.equal(isRetrievalSourceAllowed({ source_status: 'downloaded', is_current: true, license_status: 'unreviewed' }), false);
  assert.equal(isRetrievalSourceAllowed({ source_status: 'downloaded', is_current: false, license_status: 'approved' }), false);
  assert.equal(isRetrievalSourceAllowed({ source_status: 'metadata_only', is_current: true, license_status: 'approved' }), false);
  assert.equal(isRetrievalSourceAllowed({ source_status: 'downloaded', is_current: true, license_status: 'approved', retrieval_policy: 'authoritative_current', duplicate_role: 'unique' }), true);
  assert.equal(isRetrievalSourceAllowed({ source_status: 'downloaded', is_current: true, license_status: 'approved', retrieval_policy: 'blocked_duplicate_review', duplicate_role: 'canonical_candidate' }), false);
  assert.equal(isRetrievalSourceAllowed({ source_status: 'downloaded', is_current: true, license_status: 'approved', retrieval_policy: 'blocked_unclassified', duplicate_role: 'unique' }), false);
  assert.equal(retrievalPolicyVersion, 'license-current-governance-v1');
});
