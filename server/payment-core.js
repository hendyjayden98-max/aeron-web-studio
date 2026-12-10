import { createHmac, timingSafeEqual } from 'node:crypto';

export const PLANS = Object.freeze({
  monthly: Object.freeze({
    amount: 29900,
    currency: 'ZAR',
    interval: 'monthly',
    durationMonths: 1,
    envName: 'PAYSTACK_MONTHLY_PLAN',
  }),
  yearly: Object.freeze({
    amount: 299000,
    currency: 'ZAR',
    interval: 'annually',
    durationMonths: 12,
    envName: 'PAYSTACK_YEARLY_PLAN',
  }),
});

export class PaymentError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'PaymentError';
    this.status = status;
  }
}

export function getPaystackConfig(env = process.env) {
  const mode = env.PAYSTACK_MODE;
  const secretKey = env.PAYSTACK_SECRET_KEY;

  if (!['test', 'live'].includes(mode)) {
    throw new PaymentError(503, 'Payment mode is not configured.');
  }

  const expectedPrefix = mode === 'test' ? 'sk_test_' : 'sk_live_';
  if (
    typeof secretKey !== 'string' ||
    secretKey.length <= expectedPrefix.length ||
    !secretKey.startsWith(expectedPrefix)
  ) {
    throw new PaymentError(503, 'Payment credentials do not match the configured mode.');
  }

  return { mode, secretKey };
}

export function getPlanConfig(planKey, env = process.env) {
  const definition = Object.hasOwn(PLANS, planKey) ? PLANS[planKey] : null;
  if (!definition) {
    throw new PaymentError(400, 'Choose a valid subscription plan.');
  }

  const planCode = env[definition.envName];
  if (typeof planCode !== 'string' || !planCode.trim()) {
    throw new PaymentError(503, 'The selected Paystack plan is not configured.');
  }

  return { ...definition, key: planKey, planCode: planCode.trim() };
}

export function validateProviderPlan(plan, providerPlan) {
  return Boolean(
    providerPlan &&
      providerPlan.plan_code === plan.planCode &&
      providerPlan.amount === plan.amount &&
      providerPlan.currency === plan.currency &&
      providerPlan.interval === plan.interval
  );
}

export function verifyPaystackSignature(rawBody, signature, secretKey) {
  if (
    !Buffer.isBuffer(rawBody) ||
    typeof signature !== 'string' ||
    !/^[0-9a-f]{128}$/i.test(signature) ||
    typeof secretKey !== 'string' ||
    secretKey.length === 0
  ) {
    return false;
  }

  const expected = createHmac('sha512', secretKey).update(rawBody).digest();
  const supplied = Buffer.from(signature, 'hex');
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

export function validateVerifiedTransaction(
  attempt,
  transaction,
  expectedEmail,
  { requireMetadata = true } = {}
) {
  if (!attempt || !transaction) return false;

  const metadata = transaction.metadata || {};
  const providerPlanCode =
    transaction.plan_object?.plan_code ||
    transaction.plan?.plan_code ||
    (typeof transaction.plan === 'string' ? transaction.plan : null);

  return (
    transaction.status === 'success' &&
    transaction.reference === attempt.reference &&
    transaction.amount === attempt.amount &&
    transaction.currency === attempt.currency &&
    transaction.customer?.email?.toLowerCase() === expectedEmail.toLowerCase() &&
    (!requireMetadata ||
      (metadata.firebase_uid === attempt.uid &&
        metadata.plan === attempt.plan &&
        metadata.product === 'PayChase')) &&
    (!providerPlanCode || providerPlanCode === attempt.planCode)
  );
}

export function getPlanKeyForCode(planCode, env = process.env) {
  for (const [planKey, definition] of Object.entries(PLANS)) {
    if (
      typeof env[definition.envName] === 'string' &&
      env[definition.envName].trim() === planCode
    ) return planKey;
  }
  return null;
}

export function getSubscriptionCode(eventData) {
  if (typeof eventData?.subscription === 'string') {
    return eventData.subscription;
  }
  return (
    eventData?.subscription?.subscription_code ||
    eventData?.subscription_code ||
    eventData?.subscription?.code ||
    null
  );
}

export function getProviderCustomerEmail(eventData) {
  const email =
    eventData?.customer?.email ||
    eventData?.subscription?.customer?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : null;
}

function asDate(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (value && typeof value.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function addBillingPeriod(startValue, planKey) {
  const start = asDate(startValue);
  const plan = Object.hasOwn(PLANS, planKey) ? PLANS[planKey] : null;
  if (!start || !plan) throw new Error('A valid start date and plan are required.');

  const monthIndex = start.getUTCMonth() + plan.durationMonths;
  const targetYear = start.getUTCFullYear() + Math.floor(monthIndex / 12);
  const targetMonth = monthIndex % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const day = Math.min(start.getUTCDate(), lastDay);

  return new Date(Date.UTC(
    targetYear,
    targetMonth,
    day,
    start.getUTCHours(),
    start.getUTCMinutes(),
    start.getUTCSeconds(),
    start.getUTCMilliseconds()
  ));
}

export function hasActiveSubscription(subscription, now = new Date()) {
  if (!subscription || subscription.status !== 'active') return false;
  if (subscription.verificationSource !== 'paystack_verified') return false;
  const expiresAt = asDate(subscription.expiresAt);
  return Boolean(expiresAt && expiresAt.getTime() > now.getTime());
}

export function getEntitlementStatus(subscription, now = new Date()) {
  if (hasActiveSubscription(subscription, now)) return 'active';
  if (subscription?.status === 'active') {
    return subscription.verificationSource === 'paystack_verified'
      ? 'expired'
      : 'inactive';
  }
  return subscription?.status || 'inactive';
}
