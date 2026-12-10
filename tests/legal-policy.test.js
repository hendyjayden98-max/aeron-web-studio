import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasExplicitTermsAcceptance,
  isCurrentTermsVersion,
  TERMS_VERSION,
} from '../shared/legal-policy.js';

test('checkout accepts only the current explicit Terms version', () => {
  assert.equal(isCurrentTermsVersion(TERMS_VERSION), true);
  assert.equal(isCurrentTermsVersion('older-version'), false);
  assert.equal(isCurrentTermsVersion(undefined), false);
  assert.equal(isCurrentTermsVersion({ version: TERMS_VERSION }), false);
});

test('checkout requires explicit acceptance of the current Terms version', () => {
  assert.equal(hasExplicitTermsAcceptance({
    termsAccepted: true,
    termsVersion: TERMS_VERSION,
  }), true);
  assert.equal(hasExplicitTermsAcceptance({
    termsAccepted: false,
    termsVersion: TERMS_VERSION,
  }), false);
  assert.equal(hasExplicitTermsAcceptance({
    termsVersion: TERMS_VERSION,
  }), false);
  assert.equal(hasExplicitTermsAcceptance({
    termsAccepted: true,
    termsVersion: 'older-version',
  }), false);
});
