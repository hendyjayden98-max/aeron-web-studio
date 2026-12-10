import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSubscriptionData } from '../src/data/subscription-data.js';

test('subscription mapping preserves cancellation state while validating plan selection', () => {
  const requestedAt = { seconds: 123 };
  const normalized = normalizeSubscriptionData({
    selectedPlan: 'yearly',
    plan: 'yearly',
    status: 'active',
    cancelAtPeriodEnd: true,
    cancellationRequestedAt: requestedAt,
    cancellationProviderStatus: 'subscription.not_renew',
  });

  assert.equal(normalized.selectedPlan, 'yearly');
  assert.equal(normalized.subscription.cancelAtPeriodEnd, true);
  assert.equal(normalized.subscription.cancellationRequestedAt, requestedAt);
  assert.equal(normalized.subscription.cancellationProviderStatus, 'subscription.not_renew');
  assert.equal(normalizeSubscriptionData({ selectedPlan: 'unexpected' }).selectedPlan, 'monthly');
  assert.equal(normalizeSubscriptionData({ cancelAtPeriodEnd: 'true' }).subscription.cancelAtPeriodEnd, false);
});
