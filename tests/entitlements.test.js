import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSubscriptionStatus,
  hasActiveSubscription,
} from '../src/data/entitlements.js';

test('only a backend-verified, unexpired subscription grants dashboard access', () => {
  const now = new Date('2025-01-01T00:00:00.000Z');
  const trusted = {
    status: 'active',
    verificationSource: 'paystack_verified',
    expiresAt: new Date('2025-02-01T00:00:00.000Z'),
  };

  assert.equal(hasActiveSubscription(trusted, now), true);
  assert.equal(hasActiveSubscription({
    ...trusted,
    verificationSource: undefined,
  }, now), false);
  assert.equal(hasActiveSubscription({
    ...trusted,
    expiresAt: new Date('2024-12-31T23:59:59.999Z'),
  }, now), false);
  assert.equal(getSubscriptionStatus({
    ...trusted,
    expiresAt: new Date('2024-12-31T23:59:59.999Z'),
  }, now), 'expired');
});
