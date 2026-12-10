import { PaymentError } from './payment-core.js';

export function sendApiError(res, error, context) {
  if (error instanceof PaymentError) {
    return res.status(error.status).json({ error: error.message });
  }

  console.error(`${context} failed.`);
  return res.status(500).json({ error: 'The request could not be completed.' });
}

export function requirePost(req, res) {
  if (req.method === 'POST') return true;
  res.setHeader('Allow', 'POST');
  res.status(405).json({ error: 'Method not allowed.' });
  return false;
}

export function readRequestBody(req) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw new PaymentError(400, 'A JSON request body is required.');
  }
  return req.body;
}

export function getConfiguredCallbackUrl(env = process.env) {
  const raw = env.PAYSTACK_CALLBACK_URL;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new PaymentError(503, 'The Paystack callback URL is not configured.');
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new PaymentError(503, 'The Paystack callback URL is invalid.');
  }

  const localHttp =
    env.PAYSTACK_MODE === 'test' &&
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1'].includes(url.hostname);

  if (
    (url.protocol !== 'https:' && !localHttp) ||
    url.username ||
    url.password
  ) {
    throw new PaymentError(503, 'The Paystack callback URL must use HTTPS.');
  }

  return url.toString();
}
