const CURRENCY_LOCALES = Object.freeze({
  ZAR: 'en-ZA',
  USD: 'en-US',
  GBP: 'en-GB',
  EUR: 'de-DE',
});

export function isSupportedCurrency(currency) {
  return Object.hasOwn(CURRENCY_LOCALES, currency);
}

export function formatCurrency(amount, currency) {
  const safeCurrency = isSupportedCurrency(currency) ? currency : 'ZAR';
  return new Intl.NumberFormat(CURRENCY_LOCALES[safeCurrency], {
    style: 'currency',
    currency: safeCurrency,
  }).format(Number(amount) || 0);
}
