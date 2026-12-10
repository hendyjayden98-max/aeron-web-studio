import {
  getPlanConfig,
  PaymentError,
  validateProviderPlan,
} from './payment-core.js';

const API_ORIGIN = 'https://api.paystack.co';

export async function paystackRequest(path, config, options = {}) {
  let response;
  try {
    response = await fetch(`${API_ORIGIN}${path}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${config.secretKey}`,
        'Content-Type': 'application/json',
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new PaymentError(502, 'Paystack could not be reached.');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new PaymentError(502, 'Paystack returned an invalid response.');
  }

  if (!response.ok || !result?.status || !result.data) {
    throw new PaymentError(502, 'Paystack could not complete the request.');
  }

  return result.data;
}

export async function getValidatedPlan(planKey, config, env = process.env) {
  const plan = getPlanConfig(planKey, env);
  const providerPlan = await paystackRequest(
    `/plan/${encodeURIComponent(plan.planCode)}`,
    config
  );

  if (!validateProviderPlan(plan, providerPlan)) {
    throw new PaymentError(503, 'The configured Paystack plan does not match PayChase pricing.');
  }

  return plan;
}

export async function initializePaystackTransaction(payload, config) {
  return paystackRequest('/transaction/initialize', config, {
    method: 'POST',
    body: payload,
  });
}

export async function verifyPaystackTransaction(reference, config) {
  return paystackRequest(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    config
  );
}

export async function disablePaystackSubscription(code, emailToken, config) {
  return paystackRequest('/subscription/disable', config, {
    method: 'POST',
    body: { code, token: emailToken },
  });
}
