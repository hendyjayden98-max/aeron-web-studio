const VALID_PLANS = ['monthly', 'yearly'];

export function normalizeSubscriptionData(data = {}) {
  const subscription = data && typeof data === 'object' ? data : {};
  const selectedPlan = VALID_PLANS.includes(subscription.selectedPlan)
    ? subscription.selectedPlan
    : 'monthly';

  return {
    selectedPlan,
    subscription: {
      plan: subscription.plan ?? null,
      status: subscription.status ?? 'inactive',
      startedAt: subscription.startedAt ?? null,
      expiresAt: subscription.expiresAt ?? null,
      paymentStatus: subscription.paymentStatus ?? 'not connected',
      verificationSource: subscription.verificationSource ?? null,
      cancelAtPeriodEnd: subscription.cancelAtPeriodEnd === true,
      cancellationRequestedAt: subscription.cancellationRequestedAt ?? null,
      cancellationProviderStatus: subscription.cancellationProviderStatus ?? null,
    },
  };
}
