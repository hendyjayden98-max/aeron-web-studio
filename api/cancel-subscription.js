import { getFirebaseAdmin, requireVerifiedUser } from '../server/firebase-admin.js';
import { PaymentError, getPaystackConfig, hasActiveSubscription } from '../server/payment-core.js';
import { readRequestBody, requirePost, sendApiError } from '../server/http.js';
import { disablePaystackSubscription } from '../server/paystack-client.js';
import { getPrivateSubscriptionRef, markCancellationPending } from '../server/billing-private.js';

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;

  try {
    const user = await requireVerifiedUser(req);
    const body = readRequestBody(req);
    if (Object.keys(body).length !== 0) {
      throw new PaymentError(400, 'This endpoint does not accept request data.');
    }

    const paystackConfig = getPaystackConfig();
    const { db } = getFirebaseAdmin();
    const customerRef = db.collection('customers').doc(user.uid);
    const subscriptionRef = customerRef.collection('subscriptions').doc('current');
    const [subscriptionSnapshot, privateSnapshot] = await Promise.all([
      subscriptionRef.get(),
      getPrivateSubscriptionRef(db, user.uid).get(),
    ]);

    if (!subscriptionSnapshot.exists) {
      throw new PaymentError(404, 'Subscription was not found.');
    }
    const subscription = subscriptionSnapshot.data();
    if (!hasActiveSubscription(subscription)) {
      throw new PaymentError(409, 'There is no active subscription to cancel.');
    }
    if (subscription.cancelAtPeriodEnd) {
      return res.status(200).json({ cancelled: true, alreadyScheduled: true });
    }
    if (!privateSnapshot.exists) {
      throw new PaymentError(409, 'Paystack subscription details are not available yet.');
    }

    const providerSubscription = privateSnapshot.data();
    if (
      providerSubscription.uid !== user.uid ||
      providerSubscription.email?.toLowerCase() !== user.email.toLowerCase() ||
      typeof providerSubscription.subscriptionCode !== 'string' ||
      typeof providerSubscription.emailToken !== 'string'
    ) {
      throw new PaymentError(409, 'Paystack subscription ownership could not be verified.');
    }

    await disablePaystackSubscription(
      providerSubscription.subscriptionCode,
      providerSubscription.emailToken,
      paystackConfig
    );
    await markCancellationPending({ db, uid: user.uid });

    return res.status(200).json({ cancelled: true, accessUntilExpiry: true });
  } catch (error) {
    return sendApiError(res, error, 'Subscription cancellation');
  }
}
