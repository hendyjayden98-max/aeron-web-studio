function asDate(value) {
  if (value instanceof Date) return value;
  if (value && typeof value.toDate === 'function') return value.toDate();
  return null;
}

export function hasActiveSubscription(subscription, now = new Date()) {
  const expiresAt = asDate(subscription?.expiresAt);
  return Boolean(
    subscription?.status === 'active' &&
    subscription?.verificationSource === 'paystack_verified' &&
    expiresAt &&
    expiresAt.getTime() > now.getTime()
  );
}

export function getSubscriptionStatus(subscription, now = new Date()) {
  if (hasActiveSubscription(subscription, now)) return 'active';
  if (subscription?.status === 'active') {
    return subscription.verificationSource === 'paystack_verified'
      ? 'expired'
      : 'inactive';
  }
  return subscription?.status || 'inactive';
}
