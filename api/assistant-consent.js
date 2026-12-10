import { getFirebaseAdmin, requireVerifiedUser } from '../server/firebase-admin.js';
import { hasActiveSubscription, PaymentError } from '../server/payment-core.js';
import { readRequestBody, requirePost, sendApiError } from '../server/http.js';
import {
  AI_DISCLOSURE_VERSION,
  requireAIConfiguration,
  writeAIConsent,
} from '../server/assistant-service.js';

function activeSubscriptionRef(db, uid) {
  return db.collection('customers').doc(uid)
    .collection('subscriptions').doc('current');
}

export function createAssistantConsentHandler({
  getAdmin = getFirebaseAdmin,
  verifyUser = requireVerifiedUser,
  env = process.env,
} = {}) {
  return async function assistantConsentHandler(req, res) {
    if (!requirePost(req, res)) return;

    try {
      const user = await verifyUser(req);
      const body = readRequestBody(req);
      if (body.action === 'accept') {
        if (
          Object.keys(body).some((key) => !['action', 'disclosureVersion'].includes(key)) ||
          body.disclosureVersion !== AI_DISCLOSURE_VERSION
        ) {
          throw new PaymentError(400, 'Review and accept the current AI disclosure.');
        }
        requireAIConfiguration(env);
        const { db } = getAdmin();
        const subscriptionSnapshot = await activeSubscriptionRef(db, user.uid).get();
        if (
          !subscriptionSnapshot.exists ||
          !hasActiveSubscription(subscriptionSnapshot.data())
        ) {
          throw new PaymentError(403, 'An active subscription is required to enable PayChase AI.');
        }
        await writeAIConsent(db, user.uid, 'accept');
        return res.status(200).json({
          consented: true,
          disclosureVersion: AI_DISCLOSURE_VERSION,
        });
      }

      if (body.action === 'withdraw' && Object.keys(body).length === 1) {
        const { db } = getAdmin();
        await writeAIConsent(db, user.uid, 'withdraw');
        return res.status(200).json({ consented: false });
      }

      throw new PaymentError(400, 'Choose a valid consent action.');
    } catch (error) {
      return sendApiError(res, error, 'PayChase AI consent');
    }
  };
}

export default createAssistantConsentHandler();
