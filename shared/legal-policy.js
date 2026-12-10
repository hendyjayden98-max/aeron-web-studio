export const TERMS_VERSION = '2026-12-10';

export function isCurrentTermsVersion(version) {
  return typeof version === 'string' && version === TERMS_VERSION;
}

export function hasExplicitTermsAcceptance(body) {
  return body?.termsAccepted === true && isCurrentTermsVersion(body.termsVersion);
}
