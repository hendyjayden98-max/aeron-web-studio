import { getFirebaseAdmin } from '../server/firebase-admin.js';
import { FieldValue } from 'firebase-admin/firestore';
import {
  getPlanConfig,
  getPlanKeyForCode,
  getPaystackConfig,
  getProviderCustomerEmail,
  getSubscriptionCode,
  PaymentError,
  validateProviderPlan,
  validateVerifiedTransaction,
  verifyPaystackSignature,
} from '../server/payment-core.js';
import {
  getPrivateSubscriptionRef,
  recordFailedRenewal,
  savePaystackSubscriptionMapping,
} from '../server/billing-private.js';
import { paystackRequest, verifyPaystackTransaction } from '../server/paystack-client.js';
import { activateVerifiedPayment, markPaymentAttemptFailed } from '../server/subscription-service.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

const REFERENCE_PATTERN = /^pc_[0-9a-f-]{36}$/i;
const PROVIDER_REFERENCE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_ATTEMPT_AGE_MS = 48 * 60 * 60 * 1000;

async function readRawBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;
    if (length > MAX_BODY_BYTES) {
      throw new PaymentError(413, 'Webhook payload is too large.');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function getVerifiedFirebaseUser(auth, email) {
  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (error) {
    if (error?.code === 'auth/user-not-found') return null;
    throw error;
  }
  return user.emailVerified ? user : null;
}

async function handleSubscriptionCreated({ data, db, auth, config }) {
  if (!data || typeof data !== 'object') return;
  const email = getProviderCustomerEmail(data);
  const subscriptionCode = getSubscriptionCode(data);
  const emailToken = data.email_token || data.subscription?.email_token;
  const planCode = data.plan?.plan_code || data.plan_code;
  const planKey = getPlanKeyForCode(planCode);

  if (
    !email ||
    typeof subscriptionCode !== 'string' ||
    typeof emailToken !== 'string' ||
    !planKey
  ) {
    return;
  }

  const plan = getPlanConfig(planKey);
  const providerPlan = await paystackRequest(
    `/plan/${encodeURIComponent(planCode)}`,
    config
  );
  if (!validateProviderPlan(plan, providerPlan)) {
    throw new PaymentError(400, 'Paystack subscription plan did not match configured pricing.');
  }

  const user = await getVerifiedFirebaseUser(auth, email);
  if (!user) return;

  const attempts = await db.collection('customers').doc(user.uid)
    .collection('paymentAttempts')
    .orderBy('createdAt', 'desc')
    .limit(100)
    .get();
  const now = Date.now();
  const matchingAttempt = attempts.docs.some((document) => {
    const attempt = document.data();
    const createdAt = attempt.createdAt?.toDate?.();
    return (
      attempt.email?.toLowerCase() === email &&
      attempt.planCode === planCode &&
      ['initialized', 'paid'].includes(attempt.status) &&
      createdAt instanceof Date &&
      now - createdAt.getTime() <= MAX_ATTEMPT_AGE_MS
    );
  });
  if (!matchingAttempt) return;

  await savePaystackSubscriptionMapping({
    db,
    uid: user.uid,
    email,
    plan: planKey,
    planCode,
    subscriptionCode,
    emailToken,
  });
}

async function handleSuccessfulCharge({ data, db, auth, config }) {
  if (!data || typeof data !== 'object') return;
  const reference = data.reference;
  const metadata = data.metadata || {};
  const email = getProviderCustomerEmail(data);

  if (
    typeof reference !== 'string' ||
    !PROVIDER_REFERENCE_PATTERN.test(reference) ||
    !email
  ) return;
  const adminAuth = auth;

  if (REFERENCE_PATTERN.test(reference) && typeof metadata.firebase_uid === 'string') {
    const uid = metadata.firebase_uid;
    let userRecord;
    try {
      userRecord = await adminAuth.getUser(uid);
    } catch (error) {
      if (error?.code === 'auth/user-not-found') return;
      throw error;
    }
    if (
      !userRecord ||
      !userRecord.emailVerified ||
      userRecord.email?.toLowerCase() !== email
    ) {
      return;
    }

    const paymentRef = db.collection('customers').doc(uid)
      .collection('paymentAttempts').doc(reference);
    const snapshot = await paymentRef.get();
    if (!snapshot.exists) return;

    const attempt = snapshot.data();
    const plan = getPlanConfig(attempt.plan);
    if (
      attempt.uid !== uid ||
      attempt.email?.toLowerCase() !== email ||
      attempt.planCode !== plan.planCode ||
      attempt.amount !== plan.amount ||
      attempt.currency !== plan.currency
    ) {
      throw new PaymentError(400, 'Payment attempt did not match configured pricing.');
    }

    const transaction = await verifyPaystackTransaction(reference, config);
    if (!validateVerifiedTransaction(attempt, transaction, email)) {
      throw new PaymentError(400, 'Paystack transaction did not match the payment attempt.');
    }

    await activateVerifiedPayment({
      db,
      uid,
      email,
      reference,
      planKey: attempt.plan,
      planCode: attempt.planCode,
      transaction,
      source: 'paystack_webhook',
    });
    return;
  }

  const subscriptionCode = getSubscriptionCode(data);
  if (!subscriptionCode) return;
  const user = await getVerifiedFirebaseUser(adminAuth, email);
  if (!user) return;

  const privateRef = getPrivateSubscriptionRef(db, user.uid);
  const privateSnapshot = await privateRef.get();
  if (!privateSnapshot.exists) return;
  const providerSubscription = privateSnapshot.data();
  if (providerSubscription.subscriptionCode !== subscriptionCode) return;

  const plan = getPlanConfig(providerSubscription.plan);
  if (providerSubscription.planCode !== plan.planCode) {
    throw new PaymentError(409, 'Stored recurring plan does not match configuration.');
  }

  const transaction = await verifyPaystackTransaction(reference, config);
  const renewalAttempt = {
    uid: user.uid,
    email,
    reference,
    plan: providerSubscription.plan,
    planCode: providerSubscription.planCode,
    amount: plan.amount,
    currency: plan.currency,
  };
  if (!validateVerifiedTransaction(renewalAttempt, transaction, email, {
    requireMetadata: false,
  })) {
    throw new PaymentError(400, 'Recurring transaction did not match the configured plan.');
  }
  if (getSubscriptionCode(transaction) !== subscriptionCode) {
    throw new PaymentError(400, 'Recurring transaction subscription did not match.');
  }

  const attemptRef = db.collection('customers').doc(user.uid)
    .collection('paymentAttempts').doc(reference);
  await db.runTransaction(async (tx) => {
    const existing = await tx.get(attemptRef);
    if (existing.exists) return;
    tx.create(attemptRef, {
      ...renewalAttempt,
      provider: 'paystack',
      source: 'recurring',
      status: 'pending',
      createdAt: new Date(),
    });
  });

  const storedAttempt = await attemptRef.get();
  if (!storedAttempt.exists) return;
  await activateVerifiedPayment({
    db,
    uid: user.uid,
    email,
    reference,
    planKey: providerSubscription.plan,
    planCode: providerSubscription.planCode,
    transaction,
    source: 'paystack_renewal',
    requireMetadata: false,
  });
}

async function handleSubscriptionStatus({ data, db, auth, status }) {
  if (!data || typeof data !== 'object') return;
  const email = getProviderCustomerEmail(data);
  const code = getSubscriptionCode(data);
  if (!email || !code) return;
  const user = await getVerifiedFirebaseUser(auth, email);
  if (!user) return;

  const privateRef = getPrivateSubscriptionRef(db, user.uid);
  const privateSnapshot = await privateRef.get();
  if (!privateSnapshot.exists || privateSnapshot.data().subscriptionCode !== code) return;

  if (status === 'past_due') {
    const plan = getPlanConfig(privateSnapshot.data().plan);
    const reference = data.reference || data.transaction?.reference;
    await recordFailedRenewal({
      db,
      uid: user.uid,
      reference: typeof reference === 'string' &&
        PROVIDER_REFERENCE_PATTERN.test(reference)
        ? reference
        : undefined,
      plan: privateSnapshot.data().plan,
      amount: plan.amount,
      currency: plan.currency,
      transactionId: data.id ?? data.transaction?.id,
    });
    return;
  }

  await db.collection('customers').doc(user.uid)
    .collection('subscriptions').doc('current')
    .set({
      status: 'active',
      cancelAtPeriodEnd: true,
      cancellationProviderStatus: status,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  try {
    const paystackConfig = getPaystackConfig();
    const rawBody = await readRawBody(req);
    const signature = req.headers['x-paystack-signature'];
    if (!verifyPaystackSignature(rawBody, signature, paystackConfig.secretKey)) {
      return res.status(401).json({ error: 'Invalid webhook signature.' });
    }

    let event;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ error: 'Invalid webhook payload.' });
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      return res.status(400).json({ error: 'Invalid webhook payload.' });
    }

    const { db, auth } = getFirebaseAdmin();
    if (event.event === 'charge.success') {
      await handleSuccessfulCharge({
        data: event.data,
        db,
        auth,
        config: paystackConfig,
      });
    } else if (event.event === 'subscription.create') {
      await handleSubscriptionCreated({
        data: event.data,
        db,
        auth,
        config: paystackConfig,
      });
    } else if (
      event.event === 'subscription.disable' ||
      event.event === 'subscription.not_renew'
    ) {
      await handleSubscriptionStatus({
        data: event.data,
        db,
        auth,
        status: event.event,
      });
    } else if (event.event === 'invoice.update' && event.data?.status === 'failed') {
      await handleSubscriptionStatus({
        data: event.data,
        db,
        auth,
        status: 'past_due',
      });
    } else if (event.event === 'charge.failed') {
      const reference = event.data?.reference;
      const uid = event.data?.metadata?.firebase_uid;
      if (typeof reference === 'string' && REFERENCE_PATTERN.test(reference) && typeof uid === 'string') {
        await markPaymentAttemptFailed({
          db,
          uid,
          reference,
          recordHistory: true,
        });
      } else {
        await handleSubscriptionStatus({
          data: event.data,
          db,
          auth,
          status: 'past_due',
        });
      }
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    return sendApiError(res, error, 'Paystack webhook');
  }
}
