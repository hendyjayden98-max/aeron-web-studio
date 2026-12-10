import { useMemo, useState } from 'react';

const SETTINGS_KEY = 'paychase-test-customer-settings';
const TODAY = new Date().toISOString().slice(0, 10);
const FUTURE = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
const SUBSCRIPTION_STARTED_AT = new Date(Date.now() - 86400000);
const SUBSCRIPTION_EXPIRES_AT = new Date(Date.now() + 30 * 86400000);

const INITIAL_INVOICES = [
  {
    id: 'synthetic-invoice-open-001',
    number: 'TEST-INV-001',
    client: 'Synthetic Bakery',
    clientId: 'synthetic-client-001',
    description: 'Synthetic monthly bookkeeping',
    amount: 1250,
    issueDate: TODAY,
    dueDate: FUTURE,
    status: 'Pending',
  },
  {
    id: 'synthetic-invoice-paid-002',
    number: 'TEST-INV-002',
    client: 'Synthetic Studio',
    clientId: 'synthetic-client-002',
    description: 'Synthetic design work',
    amount: 400,
    issueDate: TODAY,
    dueDate: FUTURE,
    status: 'Paid',
  },
];

const INITIAL_PAYMENTS = [
  {
    id: 'synthetic-payment-001',
    invoiceId: 'synthetic-invoice-open-001',
    client: 'Synthetic Bakery',
    amount: 250,
    date: TODAY,
    method: 'Bank Transfer',
    status: 'recorded',
  },
];

const INITIAL_EXPENSES = [
  {
    id: 'synthetic-expense-001',
    description: 'Synthetic office supplies',
    amount: 35,
    category: 'Office',
    date: TODAY,
  },
];

const INITIAL_CLIENTS = [
  {
    id: 'synthetic-client-001',
    name: 'Synthetic Bakery',
    company: 'Synthetic Bakery (test data)',
    email: 'bakery@example.invalid',
    phone: '',
  },
  {
    id: 'synthetic-client-002',
    name: 'Synthetic Studio',
    company: 'Synthetic Studio (test data)',
    email: 'studio@example.invalid',
    phone: '',
  },
];

function readTestSettings(defaultSettings) {
  const stored = window.localStorage.getItem(SETTINGS_KEY);
  return stored
    ? { ...defaultSettings, ...JSON.parse(stored) }
    : { ...defaultSettings };
}

export default function useCustomerData(user, defaultSettings, defaultBusinessProfile) {
  const [settings, setSettings] = useState(() => readTestSettings(defaultSettings));
  const [businessProfileDraft, setBusinessProfileDraft] = useState(defaultBusinessProfile);
  const [invoices, setInvoices] = useState(INITIAL_INVOICES);
  const [clients, setClients] = useState(INITIAL_CLIENTS);
  const [payments, setPayments] = useState(INITIAL_PAYMENTS);
  const [expenses, setExpenses] = useState(INITIAL_EXPENSES);
  const [selectedPlan, setSelectedPlan] = useState('monthly');
  const customer = useMemo(() => ({
    uid: user?.uid,
    invoices,
    clients,
    payments,
    expenses,
    settings,
    businessProfile: businessProfileDraft,
    selectedPlan,
    subscription: {
      plan: 'monthly',
      status: 'active',
      paymentStatus: 'paid',
      verificationSource: 'paystack_verified',
      startedAt: SUBSCRIPTION_STARTED_AT,
      expiresAt: SUBSCRIPTION_EXPIRES_AT,
      cancelAtPeriodEnd: false,
    },
    migrationCompleted: true,
  }), [
    user?.uid,
    invoices,
    clients,
    payments,
    expenses,
    settings,
    businessProfileDraft,
    selectedPlan,
  ]);

  async function saveChanges(changes) {
    if (changes.documents?.settings) {
      const next = changes.documents.settings;
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      setSettings(next);
    }
    if (changes.documents?.businessProfile) {
      setBusinessProfileDraft(changes.documents.businessProfile);
    }
    for (const [collection, change] of Object.entries(changes.collections || {})) {
      const setters = {
        invoices: setInvoices,
        clients: setClients,
        payments: setPayments,
        expenses: setExpenses,
      };
      setters[collection]?.(change.after);
    }
    if (changes.selectedPlan) setSelectedPlan(changes.selectedPlan);
    return true;
  }

  return {
    customer,
    businessProfileDraft,
    setBusinessProfileDraft,
    loading: false,
    loadError: '',
    retryLoad: () => {},
    writeError: '',
    retryWrite: null,
    clearWriteError: () => {},
    saveCollection: (name, after) => saveChanges({
      collections: { [name]: { after } },
    }),
    saveDocument: (name, value) => saveChanges({
      documents: { [name]: value },
    }),
    saveChanges,
    saveSelectedPlan: async (plan) => {
      setSelectedPlan(plan);
      return true;
    },
    migrationBusy: false,
    migrationError: '',
    migrationRetry: null,
    startImport: async () => true,
  };
}
