import OpenAI from 'openai';
import { getFirebaseAdmin, requireVerifiedUser } from '../server/firebase-admin.js';
import { hasActiveSubscription, PaymentError } from '../server/payment-core.js';
import { readRequestBody, sendApiError } from '../server/http.js';
import {
  AI_DISCLOSURE_VERSION,
  AI_LIMITS,
  buildAssistantInput,
  collectCustomerContext,
  consumeAIRequestAllowance,
  createProviderIdempotencyKey,
  getAIAvailability,
  isCurrentAIConsent,
  parseAssistantRequest,
  requireAIConfiguration,
  SYSTEM_INSTRUCTIONS,
  readAIConsent,
} from '../server/assistant-service.js';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '8kb',
    },
  },
  maxDuration: 20,
};

function activeSubscriptionRef(db, uid) {
  return db.collection('customers').doc(uid)
    .collection('subscriptions').doc('current');
}

export function createAssistantChatHandler({
  getAdmin = getFirebaseAdmin,
  verifyUser = requireVerifiedUser,
  createClient = ({ apiKey }) => new OpenAI({
    apiKey,
    timeout: AI_LIMITS.timeoutMs,
    maxRetries: 0,
  }),
  env = process.env,
} = {}) {
  return async function assistantChatHandler(req, res) {
    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    try {
      const user = await verifyUser(req);
      const { db } = getAdmin();
      const subscriptionSnapshot = await activeSubscriptionRef(db, user.uid).get();
      if (
        !subscriptionSnapshot.exists ||
        !hasActiveSubscription(subscriptionSnapshot.data())
      ) {
        throw new PaymentError(403, 'An active subscription is required to use PayChase AI.');
      }

      if (req.method === 'GET') {
        const [consent, availability] = await Promise.all([
          readAIConsent(db, user.uid),
          Promise.resolve(getAIAvailability(env)),
        ]);
        return res.status(200).json({
          serviceAvailable: availability.available,
          consented: isCurrentAIConsent(consent),
          disclosureVersion: AI_DISCLOSURE_VERSION,
          maxMessageCharacters: AI_LIMITS.messageCharacters,
        });
      }

      const body = readRequestBody(req);
      const requestSize = Buffer.byteLength(JSON.stringify(body), 'utf8');
      if (requestSize > AI_LIMITS.requestBytes) {
        throw new PaymentError(413, 'The assistant request is too large.');
      }
      const { message, requestId } = parseAssistantRequest(body);
      const aiConfig = requireAIConfiguration(env);
      await consumeAIRequestAllowance(db, user.uid);
      const context = await collectCustomerContext(db, user.uid, message);
      const client = createClient(aiConfig);

      let response;
      try {
        response = await client.responses.create({
          model: aiConfig.model,
          instructions: SYSTEM_INSTRUCTIONS,
          input: buildAssistantInput(message, context),
          max_output_tokens: AI_LIMITS.outputTokens,
          store: false,
        }, {
          headers: {
            'Idempotency-Key': createProviderIdempotencyKey(user.uid, requestId),
          },
        });
      } catch {
        throw new PaymentError(502, 'PayChase AI could not complete the request. You may retry.');
      }

      const reply = typeof response?.output_text === 'string'
        ? response.output_text.trim()
        : '';
      if (!reply) {
        throw new PaymentError(502, 'PayChase AI did not return a readable response.');
      }

      return res.status(200).json({
        reply: reply.slice(0, 10000),
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      return sendApiError(res, error, 'PayChase AI');
    }
  };
}

export default createAssistantChatHandler();
