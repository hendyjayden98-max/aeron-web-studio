import { randomUUID } from 'node:crypto';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getFirebaseAdmin, requireVerifiedUser } from '../server/firebase-admin.js';
import {
  getPaystackConfig,
  hasActiveSubscription,
  PaymentError,
} from '../server/payment-core.js';
import {
  getConfiguredCallbackUrl,
  readRequestBody,
  requirePost,
  sendApiError,
} from '../server/http.js';
import {
  getValidatedPlan,
  initializePaystackTransaction,
} from '../server/paystack-client.js';
import { markPaymentAttemptFailed } from '../server/subscription-service.js';
import {
  hasExplicitTermsAcceptance,
  TERMS_VERSION,
} from '../shared/legal-policy.js';

function clearCheckoutLock(db, uid, reference) {
  const subscriptionRef = db.collection('customers').doc(uid)
    .collection('subscriptions').doc('current');

  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(subscriptionRef);
    if (!snapshot.exists || snapshot.data().checkoutReference !== reference) return;
    tx.set(subscriptionRef, {
      checkoutReference: FieldValue.delete(),
      checkoutExpiresAt: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

async function setAttemptInitialized(db, uid, reference) {
  const attemptRef = db.collection('customers').doc(uid)
    .collection('paymentAttempts').doc(reference);

  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(attemptRef);
    if (!snapshot.exists || snapshot.data().status !== 'pending') return;
    tx.update(attemptRef, {
      status: 'initialized',
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;

  let user;
  let db;
  let reference;
  let attemptCreated = false;

  try {
    user = await requireVerifiedUser(req);
    const body = readRequestBody(req);
    if (
      Object.keys(body).some((key) => !['plan', 'termsVersion', 'termsAccepted'].includes(key)) ||
      typeof body.plan !== 'string' ||
      !hasExplicitTermsAcceptance(body)
    ) {
      throw new PaymentError(400, 'A valid plan and current Terms acceptance are required.');
    }

    const paystackConfig = getPaystackConfig();
    const callbackUrl = getConfiguredCallbackUrl();
    const plan = await getValidatedPlan(body.plan, paystackConfig);
    ({ db } = getFirebaseAdmin());

    reference = `pc_${randomUUID()}`;
    const customerRef = db.collection('customers').doc(user.uid);
    const subscriptionRef = customerRef.collection('subscriptions').doc('current');
    const attemptRef = customerRef.collection('paymentAttempts').doc(reference);
    const now = new Date();
    const lockExpiry = new Date(now.getTime() + 15 * 60 * 1000);

    await db.runTransaction(async (tx) => {
      const [subscriptionSnapshot, attemptSnapshot] = await Promise.all([
        tx.get(subscriptionRef),
        tx.get(attemptRef),
      ]);
      const subscription = subscriptionSnapshot.exists
        ? subscriptionSnapshot.data()
        : {};

      if (hasActiveSubscription(subscription, now)) {
        throw new PaymentError(409, 'An active subscription is already in place.');
      }

      const checkoutExpiry = subscription.checkoutExpiresAt?.toDate?.();
      if (
        subscription.checkoutReference &&
        checkoutExpiry instanceof Date &&
        checkoutExpiry > now
      ) {
        throw new PaymentError(409, 'A checkout is already in progress.');
      }

      if (attemptSnapshot.exists) {
        throw new PaymentError(409, 'Could not create a unique payment reference.');
      }

      tx.create(attemptRef, {
        reference,
        uid: user.uid,
        email: user.email,
        plan: plan.key,
        planCode: plan.planCode,
        amount: plan.amount,
        currency: plan.currency,
        termsAccepted: true,
        termsVersion: TERMS_VERSION,
        termsAcceptedAt: FieldValue.serverTimestamp(),
        status: 'pending',
        provider: 'paystack',
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.set(subscriptionRef, {
        checkoutReference: reference,
        checkoutExpiresAt: Timestamp.fromDate(lockExpiry),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    attemptCreated = true;

    const result = await initializePaystackTransaction({
      email: user.email,
      plan: plan.planCode,
      reference,
      callback_url: callbackUrl,
      metadata: {
        firebase_uid: user.uid,
        plan: plan.key,
        product: 'PayChase',
      },
    }, paystackConfig);

    if (
      typeof result.authorization_url !== 'string' ||
      result.reference !== reference
    ) {
      throw new PaymentError(502, 'Paystack returned an invalid checkout response.');
    }

    await setAttemptInitialized(db, user.uid, reference);
    return res.status(200).json({
      authorizationUrl: result.authorization_url,
      reference,
    });
  } catch (error) {
    if (attemptCreated && user && db && reference) {
      try {
        await markPaymentAttemptFailed({ db, uid: user.uid, reference });
        await clearCheckoutLock(db, user.uid, reference);
      } catch {
        console.error('Could not finalize failed checkout.');
      }
    }
    return sendApiError(res, error, 'Payment initialization');
  }
}
