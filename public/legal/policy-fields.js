const status = document.getElementById('policy-config-status');
const fields = document.querySelectorAll('[data-policy-field]');

async function loadPolicyFields() {
  if (!fields.length) return;

  try {
    const response = await fetch('/legal/policy-details.json', { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Policy details request returned ${response.status}.`);
    }

    const details = await response.json();
    const missingFields = new Set();

    for (const element of fields) {
      const key = element.dataset.policyField;
      const value = details[key];
      if (typeof value === 'string' && value.trim()) {
        element.textContent = value.trim();
      } else {
        missingFields.add(key);
        element.textContent = `[OWNER INPUT REQUIRED: ${element.dataset.policyLabel || key}]`;
      }
    }

    if (status) {
      const missingCount = missingFields.size;
      status.textContent = missingCount
        ? `${missingCount} owner-supplied detail${missingCount === 1 ? '' : 's'} still required. This policy remains a draft.`
        : 'Owner details loaded. Qualified legal review and owner approval are still required before publication.';
    }
  } catch (error) {
    console.error('Could not load public policy details.', error);
    if (status) {
      status.setAttribute('role', 'alert');
      status.textContent = 'Owner policy details could not be loaded. Required placeholders remain; do not publish this draft.';
    }
  }
}

loadPolicyFields();
