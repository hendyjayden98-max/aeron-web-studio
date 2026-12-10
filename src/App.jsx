
import React, { useState, useEffect, useRef, useCallback } from 'react';
import './App.css';
import { useAuth } from './auth/AuthContext.js';
import useCustomerData from './data/useCustomerData.js';
import PayChaseAssistant from './components/PayChaseAssistant.jsx';
import AppearanceSettings from './components/AppearanceSettings.jsx';
import {
  getSubscriptionStatus,
  hasActiveSubscription,
} from './data/entitlements.js';
import {
  formatCurrency as formatMoney,
  isSupportedCurrency,
} from './data/currency.js';
import {
  applyAppearance,
  DEFAULT_THEME,
  persistAppearance,
} from './data/appearance.js';
import { TERMS_VERSION } from '../shared/legal-policy.js';
import { calculateFinancialMetrics } from '../shared/financials.js';
const SUBSCRIPTION_PLANS = {
  monthly: {
    name: 'Monthly Plan',
    price: 299,
    period: 'per month',
    duration: 30
  },
  yearly: {
    name: 'Yearly Plan',
    price: 2990,
    period: 'per year',
    duration: 365
  }
};
const PLAN_FEATURES = [
  'Dashboard',
  'Invoice management',
  'Client management',
  'Payment tracking',
  'Expense tracking',
  'Reports',
  'Settings'
];
const MONTHLY_ANNUAL_TOTAL = SUBSCRIPTION_PLANS.monthly.price * 12;
const YEARLY_SAVINGS = MONTHLY_ANNUAL_TOTAL - SUBSCRIPTION_PLANS.yearly.price;
const defaultSettings = {
  theme: DEFAULT_THEME,
  currency: 'ZAR',
  paymentTerms: 30,
  invoicePrefix: 'INV',
  nextInvoiceNumber: 1001
};

const defaultBusinessProfile = {
  businessName: '',
  email: '',
  phone: ''
};

function createEmptyInvoiceForm() {
  return {
    client: '',
    description: '',
    amount: '',
    issueDate: new Date().toISOString().slice(0, 10),
    dueDate: '',
  };
}

async function requestBillingHistory(user) {
  if (!user?.emailVerified) {
    throw new Error('A verified sign-in is required to load billing history.');
  }

  const idToken = await user.getIdToken();
  const response = await fetch('/api/billing-history', {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  const result = await response.json();
  if (!response.ok || !result || !Array.isArray(result.records)) {
    throw new Error(result?.error || 'Could not load billing history. Please retry.');
  }
  return result.records;
}

function App() {
  const { user, logout } = useAuth();
  const customerData = useCustomerData(user, defaultSettings, defaultBusinessProfile);
  const {
    customer,
    businessProfileDraft,
    setBusinessProfileDraft,
    loading: dataLoading,
    loadError,
    retryLoad,
    writeError,
    retryWrite,
    clearWriteError,
    saveCollection,
    saveDocument,
    saveChanges,
    saveSelectedPlan,
    migrationBusy,
    migrationError,
    migrationRetry,
    startImport,
  } = customerData;
  const { settings, invoices, clients, payments, expenses } = customer;
  const currencyIsSupported = isSupportedCurrency(settings.currency);
  const subscription = customer.subscription;
  const selectedPlan = customer.selectedPlan;
  const [page, setPage] = useState('Dashboard');
  const [clockNow, setClockNow] = useState(() => new Date());
  const hasPremiumAccess = hasActiveSubscription(subscription, clockNow);
  const displayedSubscriptionStatus = getSubscriptionStatus(subscription, clockNow);
  const activePage = hasPremiumAccess ? page : 'Subscription';
  const handledCheckoutReference = useRef('');

  const businessProfile = businessProfileDraft;
  const setBusinessProfile = setBusinessProfileDraft;
  const [migrationDismissed, setMigrationDismissed] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutTermsAccepted, setCheckoutTermsAccepted] = useState(false);
  const [checkoutNotice, setCheckoutNotice] = useState('');
  const [checkoutError, setCheckoutError] = useState('');
  const [pendingPaymentReference, setPendingPaymentReference] = useState('');
  const [verificationBusy, setVerificationBusy] = useState(false);
  const [cancellationBusy, setCancellationBusy] = useState(false);
  const [billingPayments, setBillingPayments] = useState([]);
  const [billingHistoryLoading, setBillingHistoryLoading] = useState(true);
  const [billingHistoryError, setBillingHistoryError] = useState('');

  const loadBillingHistory = useCallback(async () => {
    setBillingHistoryLoading(true);
    setBillingHistoryError('');
    try {
      setBillingPayments(await requestBillingHistory(user));
      return true;
    } catch (error) {
      setBillingHistoryError(error.message || 'Could not load billing history. Please retry.');
      return false;
    } finally {
      setBillingHistoryLoading(false);
    }
  }, [user]);

async function saveSubscriptionPlan(plan) {
  if (!checkoutTermsAccepted) {
    setCheckoutError('Review and accept the Terms and Conditions before checkout.');
    return;
  }
  if (checkoutBusy || hasActiveSubscription(subscription)) return;
  setCheckoutBusy(true);
  setCheckoutError('');
  setCheckoutNotice('');
  try {
    if (!user) {
      alert('Please sign in first.');
      return;
    }

    if (!user.emailVerified) {
      alert('Please verify your email address first.');
      return;
    }

    const saved = await saveSelectedPlan(plan);

    if (!saved) {
      alert('Could not save your selected plan.');
      return;
    }

    const idToken = await user.getIdToken();

    const response = await fetch('/api/initialize-payment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        plan,
        termsVersion: TERMS_VERSION,
        termsAccepted: checkoutTermsAccepted,
      }),
    });

    const result = await response.json();

    if (!response.ok || !result.authorizationUrl) {
      throw new Error(result.error || 'Could not start payment.');
    }

    window.location.assign(result.authorizationUrl);
  } catch (error) {
    setCheckoutError(error.message || 'Something went wrong starting checkout.');
  } finally {
    setCheckoutBusy(false);
  }
}

  const verifyPayment = useCallback(async (reference) => {
    if (!reference || verificationBusy) return;
    setVerificationBusy(true);
    setCheckoutError('');
    setCheckoutNotice('Verifying your Paystack payment…');
    try {
      const idToken = await user.getIdToken(true);
      const response = await fetch('/api/verify-payment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ reference }),
      });
      const result = await response.json();
      if (!response.ok || !result.verified) {
        throw new Error(result.error || 'Could not verify the payment.');
      }
      setPendingPaymentReference('');
      setCheckoutNotice('Payment verified. Your subscription is active.');
      retryLoad();
      loadBillingHistory();
    } catch (error) {
      setCheckoutNotice('');
      setPendingPaymentReference(reference);
      setCheckoutError(error.message || 'Could not verify the payment. Please retry.');
    } finally {
      setVerificationBusy(false);
    }
  }, [user, verificationBusy, retryLoad, loadBillingHistory]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (dataLoading || customer.uid !== user?.uid) return;
    const theme = applyAppearance(settings.theme, document.documentElement);
    persistAppearance(theme);
  }, [customer.uid, dataLoading, settings.theme, user?.uid]);

  useEffect(() => {
    if (dataLoading) return undefined;
    let active = true;
    requestBillingHistory(user)
      .then(records => {
        if (active) setBillingPayments(records);
      })
      .catch(error => {
        if (active) {
          setBillingHistoryError(error.message || 'Could not load billing history. Please retry.');
        }
      })
      .finally(() => {
        if (active) setBillingHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dataLoading, user]);

  useEffect(() => {
    if (!user || !user.emailVerified || !window.location) return;
    const search = new URLSearchParams(window.location.search);
    const reference = search.get('reference') || search.get('trxref');
    if (!reference || handledCheckoutReference.current === reference) return;

    handledCheckoutReference.current = reference;
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.hash}`
    );
    verifyPayment(reference);
  }, [user, retryLoad, verifyPayment]);

  function changePage(nextPage) {
    if (!hasPremiumAccess && nextPage !== 'Subscription') {
      setPage('Subscription');
      return;
    }

    setPage(nextPage);
  }

const menu = [
  'Dashboard',
  'Invoices',
  'Clients',
  'Payments',
  'Expenses',
  'Reports',
  'Subscription',
  'Settings'
];
  const visibleMenu = hasPremiumAccess ? menu : ['Subscription'];

  async function updateSettings(changes) {
    const updated = { ...settings, ...changes };
    return saveDocument('settings', updated);
  }

  async function cancelSubscription() {
    if (cancellationBusy) return;
    setCancellationBusy(true);
    setCheckoutError('');
    setCheckoutNotice('');
    try {
      const idToken = await user.getIdToken(true);
      const response = await fetch('/api/cancel-subscription', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({}),
      });
      const result = await response.json();
      if (!response.ok || !result.cancelled) {
        throw new Error(result.error || 'Could not cancel the subscription.');
      }
      setCheckoutNotice('Recurring billing has been cancelled. Access remains until the current period expires.');
      retryLoad();
    } catch (error) {
      setCheckoutError(error.message || 'Could not cancel the subscription. Please retry.');
    } finally {
      setCancellationBusy(false);
    }
  }

  function formatCurrency(amount) {
    return formatMoney(amount, settings.currency);
  }

  async function saveBusinessProfile(e) {
    e.preventDefault();
    if (await saveDocument('businessProfile', businessProfile)) {
      alert('Business profile saved!');
    }
  }

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);

  const [form, setForm] = useState(createEmptyInvoiceForm);

  function saveInvoices(updated) {
    return saveCollection('invoices', updated);
  }

  function getDueDate(days) {
    const date = new Date();
    date.setDate(date.getDate() + Number(days || 0));
    return date.toISOString().slice(0, 10);
  }

  function openNewInvoice() {
    setEditingId(null);
    setForm({
      ...createEmptyInvoiceForm(),
      dueDate: getDueDate(settings.paymentTerms)
    });
    setShowForm(true);
  }

  async function saveInvoice(e) {
    e.preventDefault();

    const existingInvoice = invoices.find(
      item => item.id === editingId
    );

    const invoiceData = {
      ...form,
      amount: Number(form.amount),
      id: editingId || Date.now(),
      status: editingId
        ? existingInvoice?.status || 'Pending'
        : 'Pending',
      number: editingId
        ? existingInvoice?.number
        : settings.invoicePrefix +
          '-' +
          String(
            Number(settings.nextInvoiceNumber) || 1001
          ).padStart(4, '0')
    };

    const updated = editingId
      ? invoices.map(item =>
          item.id === editingId ? invoiceData : item
        )
      : [invoiceData, ...invoices];

    const changes = {
      collections: {
        invoices: { before: invoices, after: updated },
      },
    };
    if (!editingId) {
      changes.documents = {
        settings: {
          ...settings,
          nextInvoiceNumber:
            (Number(settings.nextInvoiceNumber) || 1001) + 1,
        },
      };
    }
    if (!(await saveChanges(changes))) return;

    setShowForm(false);
    setEditingId(null);
    setForm(createEmptyInvoiceForm());
  }

  function editInvoice(invoice) {
    setEditingId(invoice.id);

    setForm({
      client: invoice.client,
      description: invoice.description,
      amount: String(invoice.amount),
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate
    });

    setShowForm(true);
  }

  async function deleteInvoice(id) {
    if (window.confirm('Delete this invoice?')) {
      await saveInvoices(
        invoices.filter(item => item.id !== id)
      );
    }
  }

  async function markPaid(id) {
    await saveInvoices(
      invoices.map(item =>
        item.id === id
          ? { ...item, status: 'Paid' }
          : item
      )
    );
  }

  function getStatus(invoice) {
    if (invoice.status === 'Paid') return 'Paid';

    if (
      invoice.dueDate <
      new Date().toISOString().slice(0, 10)
    ) {
      return 'Overdue';
    }

    return 'Pending';
  }

  const [showClientForm, setShowClientForm] = useState(false);
  const [editingClient, setEditingClient] = useState(null);
  const [clientSearch, setClientSearch] = useState('');

  const emptyClientForm = {
    name: '',
    company: '',
    email: '',
    phone: ''
  };

  const [clientForm, setClientForm] = useState(
    emptyClientForm
  );

  function saveClients(updated) {
    return saveCollection('clients', updated);
  }

  async function handleClientSubmit(e) {
    e.preventDefault();

    const clientData = {
      ...clientForm,
      id: editingClient || Date.now()
    };

    const updated = editingClient
      ? clients.map(client =>
          client.id === editingClient
            ? clientData
            : client
        )
      : [clientData, ...clients];

    if (!(await saveClients(updated))) return;
    setShowClientForm(false);
    setEditingClient(null);
    setClientForm(emptyClientForm);
  }

  function editClient(client) {
    setEditingClient(client.id);

    setClientForm({
      name: client.name,
      company: client.company,
      email: client.email,
      phone: client.phone
    });

    setShowClientForm(true);
  }

  async function deleteClient(id) {
    if (window.confirm('Delete this client?')) {
      await saveClients(
        clients.filter(client => client.id !== id)
      );
    }
  }

  const [showPaymentForm, setShowPaymentForm] = useState(false);

  const [paymentForm, setPaymentForm] = useState(() => ({
    invoiceId: '',
    amount: '',
    date: new Date().toISOString().slice(0, 10),
    method: 'Bank Transfer'
  }));

  async function handlePaymentSubmit(e) {
    e.preventDefault();

    const selectedInvoice = invoices.find(
      invoice =>
        String(invoice.id) ===
        String(paymentForm.invoiceId)
    );

    if (!selectedInvoice) {
      alert('Please select an invoice.');
      return;
    }

    const linkedPayments = payments.filter(
      payment => String(payment.invoiceId) === String(selectedInvoice.id)
    );
    const invoiceMetrics = calculateFinancialMetrics({
      invoices: [selectedInvoice],
      payments: linkedPayments,
      currency: settings.currency,
      now: clockNow,
    });
    const remaining = invoiceMetrics.invoices?.outstandingBalance;
    if (!Number.isFinite(remaining)) {
      alert('The remaining invoice balance is unavailable. Check the invoice and payment records.');
      return;
    }

    const amount = Number(paymentForm.amount);

    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > remaining
    ) {
      alert(
        'Enter a valid payment amount that does not exceed the remaining balance.'
      );
      return;
    }

    const newPayment = {
      id: Date.now(),
      invoiceId: selectedInvoice.id,
      client: selectedInvoice.client,
      amount,
      date: paymentForm.date,
      method: paymentForm.method
    };

    const changes = {
      collections: {
        payments: { before: payments, after: [newPayment, ...payments] },
      },
    };
    if (amount >= remaining) {
      changes.collections.invoices = {
        before: invoices,
        after: invoices.map(invoice =>
          invoice.id === selectedInvoice.id
            ? { ...invoice, status: 'Paid' }
            : invoice
        ),
      };
    }
    if (!(await saveChanges(changes))) return;

    setPaymentForm({
      invoiceId: '',
      amount: '',
      date: new Date().toISOString().slice(0, 10),
      method: 'Bank Transfer'
    });

    setShowPaymentForm(false);
  }

  const [showExpenseForm, setShowExpenseForm] = useState(false);

  const [expenseForm, setExpenseForm] = useState(() => ({
    description: '',
    amount: '',
    category: 'Other',
    date: new Date().toISOString().slice(0, 10)
  }));

  function saveExpenses(updated) {
    return saveCollection('expenses', updated);
  }

  function handleExpenseChange(e) {
    const { name, value } = e.target;

    setExpenseForm(prev => ({
      ...prev,
      [name]: value
    }));
  }

  async function addExpense(e) {
    e.preventDefault();

    const newExpense = {
      id: Date.now(),
      description: expenseForm.description,
      amount: Number(expenseForm.amount),
      category: expenseForm.category,
      date: expenseForm.date
    };

    if (!(await saveExpenses([newExpense, ...expenses]))) return;

    setExpenseForm({
      description: '',
      amount: '',
      category: 'Other',
      date: new Date().toISOString().slice(0, 10)
    });

    setShowExpenseForm(false);
  }

  function exportBackup() {
    if (billingHistoryLoading || billingHistoryError) {
      alert(
        billingHistoryLoading
          ? 'Wait for billing history to finish loading before downloading your backup.'
          : 'Retry loading billing history before downloading a complete backup.'
      );
      return;
    }

    const backup = {
      exportedAt: new Date().toISOString(),
      version: 1,
      businessProfile,
      settings,
      selectedPlan,
      subscription,
      invoices,
      clients,
      payments,
      expenses,
      billingPayments,
    };

    const blob = new Blob(
      [JSON.stringify(backup, null, 2)],
      { type: 'application/json' }
    );

    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = downloadUrl;
    link.download =
      'paychase-backup-' +
      new Date().toISOString().slice(0, 10) +
      '.json';

    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  }

  const financialMetrics = calculateFinancialMetrics({
    invoices,
    payments,
    expenses,
    currency: settings.currency,
    now: clockNow,
  });
  const revenue = financialMetrics.lifetime?.recordedNetReceipts ?? null;
  const outstanding = financialMetrics.invoices?.outstandingBalance ?? null;
  const totalExpenses = financialMetrics.lifetime?.recordedExpenses ?? null;
  const totalPayments = revenue;
  const paidInvoiceValue = financialMetrics.lifetime?.paidInvoiceValue ?? null;
  const formatMetricCurrency = (amount) => (
    Number.isFinite(amount) ? formatCurrency(amount) : 'Unavailable'
  );

  if (dataLoading) {
    return (
      <div className="auth-screen">
        <section className="auth-card data-state">
          <p className="auth-brand">PayChase</p>
          <p className="auth-status">Loading your customer data…</p>
        </section>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="auth-screen">
        <section className="auth-card data-state">
          <p className="auth-brand">PayChase</p>
          <h2>Could not load your data</h2>
          <p className="auth-error" role="alert">{loadError}</p>
          <button className="add-button auth-action" type="button" onClick={retryLoad}>
            Retry
          </button>
          <button
            className="logout-button"
            type="button"
            onClick={() => logout().catch(() => alert('Could not log out. Try again.'))}
          >
            Log out
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <h1>PayChase</h1>
          <p className="tagline">
            Business Management
          </p>
        </div>

        <nav aria-label="Main navigation">
          {visibleMenu.map(item => (
            <button
              key={item}
              className={activePage === item ? 'active' : ''}
              aria-current={activePage === item ? 'page' : undefined}
              onClick={() => changePage(item)}
            >
              {item}
            </button>
          ))}
        </nav>

        <div className="sidebar-account">
          <p>{user?.email}</p>
          {!user?.emailVerified && (
            <p className="verify-note">
              Check your inbox to verify this email.
            </p>
          )}
          <button
            type="button"
            className="logout-button"
            onClick={() => {
              logout().catch(() => {
                alert('Could not log out. Try again.');
              });
            }}
          >
            Log out
          </button>
        </div>
      </aside>

      <main className="main">
        {!currencyIsSupported && (
          <div className="data-alert error" role="alert">
            Your saved currency is unsupported. Amounts are temporarily shown in ZAR;
            choose a supported currency in Settings to correct it.
          </div>
        )}
        {financialMetrics.warnings?.length > 0 && (
          <div className="data-alert" role="status">
            Financial totals use recorded customer data and may be incomplete: {' '}
            {financialMetrics.warnings.join(' ')}
          </div>
        )}
        {checkoutError && (
          <div className="data-alert error" role="alert">
            {checkoutError}
            {pendingPaymentReference && (
              <button
                type="button"
                className="cancel-button"
                disabled={verificationBusy}
                onClick={() => verifyPayment(pendingPaymentReference)}
              >
                {verificationBusy ? 'Verifying…' : 'Retry payment verification'}
              </button>
            )}
          </div>
        )}
        {checkoutNotice && (
          <div className="data-alert" role="status">{checkoutNotice}</div>
        )}
        {writeError && (
          <div className="data-alert error" role="alert">
            {writeError}
            {retryWrite && (
              <button type="button" className="cancel-button" onClick={retryWrite}>
                Retry save
              </button>
            )}
            <button type="button" className="cancel-button" onClick={clearWriteError}>
              Dismiss
            </button>
          </div>
        )}

        {hasPremiumAccess && !customer.migrationCompleted && !migrationDismissed && (
          <section className={`data-alert${migrationError ? ' error' : ''}`}>
            <strong>Import existing browser data?</strong>
            <p>
              Import your existing invoices, clients, payments, expenses, settings, business profile
              and selected plan into this signed-in account. Existing cloud records are kept, and
              browser data is not changed. Subscription activation and payment status are never
              imported. The import can be retried safely if interrupted.
            </p>
            {migrationError && <p role="alert">{migrationError}</p>}
            <button
              type="button"
              className="add-button"
              onClick={migrationRetry || startImport}
              disabled={migrationBusy}
            >
              {migrationBusy ? 'Importing…' : migrationError ? 'Retry import' : 'Import browser data'}
            </button>
            {!migrationBusy && (
              <button
                type="button"
                className="cancel-button"
                onClick={() => setMigrationDismissed(true)}
              >
                Not now
              </button>
            )}
          </section>
        )}

        {activePage === 'Dashboard' && (
          <div className="page">
            <h2>Dashboard</h2>
            <p>Welcome back to PayChase.</p>

            <div className="stats-grid">
              <div className="stat-card">
                <h3>Money Received</h3>
                <h2>{formatMetricCurrency(revenue)}</h2>
              </div>

              <div className="stat-card">
                <h3>Outstanding Balance</h3>
                <h2>{formatMetricCurrency(outstanding)}</h2>
              </div>

              <div className="stat-card">
                <h3>Total Clients</h3>
                <h2>{clients.length}</h2>
              </div>

              <div className="stat-card">
                <h3>Recorded Expenses</h3>
                <h2>{formatMetricCurrency(totalExpenses)}</h2>
              </div>
            </div>

            <section className="content-card">
              <h3>Recent Invoices</h3>

              {invoices.length === 0 ? (
                <p>
                  No invoices yet. Create your first invoice!
                </p>
              ) : (
                invoices.slice(0, 5).map(invoice => (
                  <div
                    className="invoice-item"
                    key={invoice.id}
                  >
                    <div>
                      <strong>{invoice.number}</strong>
                      <p>
                        {invoice.client} — {invoice.description}
                      </p>
                    </div>

                    <div>
                      <strong>
                        {formatCurrency(invoice.amount)}
                      </strong>

                      <span
                        className={
                          'status ' +
                          getStatus(invoice).toLowerCase()
                        }
                      >
                        {getStatus(invoice)}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </section>
          </div>
        )}

        {activePage === 'Invoices' && (
          <div className="page">
            <div className="client-heading">
              <h2>Invoices</h2>

              <button
                className="add-button"
                onClick={openNewInvoice}
              >
                + Create Invoice
              </button>
            </div>

            {showForm && (
              <form
                className="invoice-form"
                onSubmit={saveInvoice}
              >
                <h3>
                  {editingId ? 'Edit Invoice' : 'Create Invoice'}
                </h3>

                <label htmlFor="invoice-client">Client name</label>
                <input
                  id="invoice-client"
                  type="text"
                  placeholder="Client name"
                  value={form.client}
                  onChange={e =>
                    setForm({
                      ...form,
                      client: e.target.value
                    })
                  }
                  required
                />

                <label htmlFor="invoice-description">Description</label>
                <input
                  id="invoice-description"
                  type="text"
                  placeholder="Description"
                  value={form.description}
                  onChange={e =>
                    setForm({
                      ...form,
                      description: e.target.value
                    })
                  }
                  required
                />

                <label htmlFor="invoice-amount">Amount</label>
                <input
                  id="invoice-amount"
                  type="number"
                  placeholder="Amount"
                  min="0.01"
                  step="0.01"
                  value={form.amount}
                  onChange={e =>
                    setForm({
                      ...form,
                      amount: e.target.value
                    })
                  }
                  required
                />

                <label htmlFor="invoice-issue-date">Issue Date</label>

                <input
                  id="invoice-issue-date"
                  type="date"
                  value={form.issueDate}
                  onChange={e =>
                    setForm({
                      ...form,
                      issueDate: e.target.value
                    })
                  }
                  required
                />

                <label htmlFor="invoice-due-date">Due Date</label>

                <input
                  id="invoice-due-date"
                  type="date"
                  value={form.dueDate}
                  onChange={e =>
                    setForm({
                      ...form,
                      dueDate: e.target.value
                    })
                  }
                  required
                />

                <div className="form-actions">
                  <button
                    className="add-button"
                    type="submit"
                  >
                    Save Invoice
                  </button>

                  <button
                    className="cancel-button"
                    type="button"
                    onClick={() => setShowForm(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <div className="invoice-list">
              {invoices.length === 0 ? (
                <p>No invoices yet.</p>
              ) : (
                invoices.map(invoice => (
                  <div
                    className="invoice-item"
                    key={invoice.id}
                  >
                    <div>
                      <h3>{invoice.number}</h3>
                      <p>{invoice.client}</p>
                      <p>{invoice.description}</p>
                      <p>
                        Issued: {invoice.issueDate} · Due: {invoice.dueDate}
                      </p>

                      <span
                        className={
                          'status ' +
                          getStatus(invoice).toLowerCase()
                        }
                      >
                        {getStatus(invoice)}
                      </span>
                    </div>

                    <div>
                      <strong>
                        {formatCurrency(invoice.amount)}
                      </strong>

                      <div className="invoice-actions">
                        <button
                          onClick={() => editInvoice(invoice)}
                        >
                          Edit
                        </button>

                        <button
                          onClick={() => markPaid(invoice.id)}
                        >
                          Mark Paid
                        </button>

                        <button
                          onClick={() => deleteInvoice(invoice.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activePage === 'Clients' && (
          <>
            <section className="content-card">
              <div className="client-heading">
                <h2>Client Management</h2>

                <button
                  className="add-button"
                  onClick={() => {
                    setEditingClient(null);
                    setClientForm(emptyClientForm);
                    setShowClientForm(!showClientForm);
                  }}
                >
                  + Add Client
                </button>
              </div>

              {showClientForm && (
                <form
                  className="client-form"
                  onSubmit={handleClientSubmit}
                >
                  <h2>
                    {editingClient ? 'Edit Client' : 'New Client'}
                  </h2>

                  <label htmlFor="client-name">Client Name</label>
                  <input
                    id="client-name"
                    value={clientForm.name}
                    onChange={e =>
                      setClientForm({
                        ...clientForm,
                        name: e.target.value
                      })
                    }
                    placeholder="Full name"
                    required
                  />

                  <label htmlFor="client-company">Company Name</label>
                  <input
                    id="client-company"
                    value={clientForm.company}
                    onChange={e =>
                      setClientForm({
                        ...clientForm,
                        company: e.target.value
                      })
                    }
                    placeholder="Company name"
                  />

                  <label htmlFor="client-email">Email Address</label>
                  <input
                    id="client-email"
                    type="email"
                    value={clientForm.email}
                    onChange={e =>
                      setClientForm({
                        ...clientForm,
                        email: e.target.value
                      })
                    }
                    placeholder="Email address"
                  />

                  <label htmlFor="client-phone">Phone Number</label>
                  <input
                    id="client-phone"
                    value={clientForm.phone}
                    onChange={e =>
                      setClientForm({
                        ...clientForm,
                        phone: e.target.value
                      })
                    }
                    placeholder="Phone number"
                  />

                  <div className="form-actions">
                    <button
                      className="add-button"
                      type="submit"
                    >
                      Save Client
                    </button>

                    <button
                      className="cancel-button"
                      type="button"
                      onClick={() => setShowClientForm(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </section>

            <section className="content-card">
              <h2>All Clients ({clients.length})</h2>

              <input
                className="client-search"
                aria-label="Search clients"
                value={clientSearch}
                onChange={e =>
                  setClientSearch(e.target.value)
                }
                placeholder="Search clients..."
              />

              {clients.filter(client =>
                `${client.name} ${client.company} ${client.email}`
                  .toLowerCase()
                  .includes(clientSearch.toLowerCase())
              ).length === 0 ? (
                <p>
                  No clients found. Add your first client!
                </p>
              ) : (
                <div className="client-list">
                  {clients
                    .filter(client =>
                      `${client.name} ${client.company} ${client.email}`
                        .toLowerCase()
                        .includes(clientSearch.toLowerCase())
                    )
                    .map(client => (
                      <div
                        className="client-item"
                        key={client.id}
                      >
                        <div>
                          <h3>{client.name}</h3>
                          <p>
                            {client.company || 'No company added'}
                          </p>
                          <p>
                            {client.email || 'No email added'}
                          </p>
                          <p>
                            {client.phone || 'No phone added'}
                          </p>
                        </div>

                        <div className="invoice-actions">
                          <button
                            onClick={() => editClient(client)}
                          >
                            Edit
                          </button>

                          <button
                            onClick={() => deleteClient(client.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </section>
          </>
        )}

        {activePage === 'Payments' && (
          <div className="page">
            <div className="client-heading">
              <h2>Payments</h2>

              <button
                className="add-button"
                onClick={() => setShowPaymentForm(true)}
              >
                + Record Payment
              </button>
            </div>

            <div className="stats-grid">
              <div className="stat-card">
                <h3>Net Received</h3>
                <h2>{formatMetricCurrency(totalPayments)}</h2>
              </div>

              <div className="stat-card">
                <h3>Total Transactions</h3>
                <h2>{payments.length}</h2>
              </div>
            </div>

            {showPaymentForm && (
              <form
                className="client-form"
                onSubmit={handlePaymentSubmit}
              >
                <h3>Record Payment</h3>

                <label htmlFor="payment-invoice">Invoice</label>
                <select
                  id="payment-invoice"
                  value={paymentForm.invoiceId}
                  onChange={e =>
                    setPaymentForm({
                      ...paymentForm,
                      invoiceId: e.target.value
                    })
                  }
                  required
                >
                  <option value="">Select Invoice</option>

                  {invoices.map(invoice => (
                    <option
                      key={invoice.id}
                      value={invoice.id}
                    >
                      {invoice.client} - {invoice.description} (
                      {formatCurrency(invoice.amount)})
                    </option>
                  ))}
                </select>

                <label htmlFor="payment-amount">Payment amount</label>
                <input
                  id="payment-amount"
                  type="number"
                  placeholder="Payment Amount"
                  min="0.01"
                  step="0.01"
                  value={paymentForm.amount}
                  onChange={e =>
                    setPaymentForm({
                      ...paymentForm,
                      amount: e.target.value
                    })
                  }
                  required
                />

                <label htmlFor="payment-date">Payment date</label>
                <input
                  id="payment-date"
                  type="date"
                  value={paymentForm.date}
                  onChange={e =>
                    setPaymentForm({
                      ...paymentForm,
                      date: e.target.value
                    })
                  }
                  required
                />

                <label htmlFor="payment-method">Payment method</label>
                <select
                  id="payment-method"
                  value={paymentForm.method}
                  onChange={e =>
                    setPaymentForm({
                      ...paymentForm,
                      method: e.target.value
                    })
                  }
                >
                  <option>Bank Transfer</option>
                  <option>Cash</option>
                  <option>Card</option>
                  <option>PayPal</option>
                </select>

                <button
                  className="add-button"
                  type="submit"
                >
                  Save Payment
                </button>

                <button
                  className="cancel-button"
                  type="button"
                  onClick={() => setShowPaymentForm(false)}
                >
                  Cancel
                </button>
              </form>
            )}

            <div className="client-list">
              <h3>Payment History</h3>

              {payments.length === 0 ? (
                <p>No payments recorded yet.</p>
              ) : (
                payments.map(payment => (
                  <div
                    className="client-item"
                    key={payment.id}
                  >
                    <div>
                      <strong>{payment.client}</strong>
                      <p>
                        {payment.date} · {payment.method}
                      </p>
                    </div>

                    <strong>
                      {formatCurrency(payment.amount)}
                    </strong>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activePage === 'Expenses' && (
          <div className="page">
            <div className="client-heading">
              <h2>Expenses</h2>

              <button
                className="add-button"
                onClick={() => setShowExpenseForm(true)}
              >
                + Add Expense
              </button>
            </div>

            <div className="stats-grid">
              <div className="stat-card">
                <h3>Recorded Expenses</h3>
                <h2>{formatMetricCurrency(totalExpenses)}</h2>
              </div>

              <div className="stat-card">
                <h3>Total Transactions</h3>
                <h2>{expenses.length}</h2>
              </div>
            </div>

            {showExpenseForm && (
              <form
                className="client-form"
                onSubmit={addExpense}
              >
                <h3>Add Expense</h3>

                <label htmlFor="expense-description">Expense description</label>
                <input
                  id="expense-description"
                  type="text"
                  name="description"
                  placeholder="Expense Description"
                  value={expenseForm.description}
                  onChange={handleExpenseChange}
                  required
                />

                <label htmlFor="expense-amount">Amount</label>
                <input
                  id="expense-amount"
                  type="number"
                  name="amount"
                  placeholder="Amount"
                  min="0.01"
                  step="0.01"
                  value={expenseForm.amount}
                  onChange={handleExpenseChange}
                  required
                />

                <label htmlFor="expense-category">Category</label>
                <select
                  id="expense-category"
                  name="category"
                  value={expenseForm.category}
                  onChange={handleExpenseChange}
                >
                  <option>Software</option>
                  <option>Equipment</option>
                  <option>Marketing</option>
                  <option>Travel</option>
                  <option>Office</option>
                  <option>Other</option>
                </select>

                <label htmlFor="expense-date">Expense date</label>
                <input
                  id="expense-date"
                  type="date"
                  name="date"
                  value={expenseForm.date}
                  onChange={handleExpenseChange}
                  required
                />

                <button
                  className="add-button"
                  type="submit"
                >
                  Save Expense
                </button>

                <button
                  className="cancel-button"
                  type="button"
                  onClick={() => setShowExpenseForm(false)}
                >
                  Cancel
                </button>
              </form>
            )}

            <div className="client-list">
              <h3>Expense History</h3>

              {expenses.length === 0 ? (
                <p>No expenses recorded yet.</p>
              ) : (
                expenses.map(expense => (
                  <div
                    className="client-item"
                    key={expense.id}
                  >
                    <div>
                      <strong>{expense.description}</strong>
                      <p>
                        {expense.category} · {expense.date}
                      </p>
                    </div>

                    <strong>
                      {formatCurrency(expense.amount)}
                    </strong>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activePage === 'Reports' && (
          <div className="page">
            <div className="client-heading">
              <h2>Reports</h2>
              <p>Your business financial overview</p>
            </div>

            <div className="stats-grid">
              <div className="stat-card">
                <h3>Money Received</h3>
                <h2>{formatMetricCurrency(revenue)}</h2>
              </div>

              <div className="stat-card">
                <h3>Outstanding Balance</h3>
                <h2>{formatMetricCurrency(outstanding)}</h2>
              </div>

              <div className="stat-card">
                <h3>Paid Invoices</h3>
                <h2>
                  {financialMetrics.invoices?.paidCount ?? 'Unavailable'}
                </h2>
              </div>

              <div className="stat-card">
                <h3>Total Invoices</h3>
                <h2>{invoices.length}</h2>
              </div>

              <div className="stat-card">
                <h3>Recorded Expenses</h3>
                <h2>{formatMetricCurrency(totalExpenses)}</h2>
              </div>

              <div className="stat-card">
                <h3>Paid Invoice Value</h3>
                <h2>{formatMetricCurrency(paidInvoiceValue)}</h2>
              </div>
            </div>
          </div>
        )}
{activePage === 'Subscription' && (
  <div className="page subscription-page">
    <div className="subscription-intro">
      <p className="subscription-eyebrow">PAYCHASE PLANS</p>
      <h2>Simple pricing. Everything included.</h2>
      <p>Choose monthly flexibility or save with an annual plan. Both plans include the same PayChase features.</p>
    </div>

      <section className="content-card subscription-policy-acceptance" aria-labelledby="checkout-terms-title">
        <h3 id="checkout-terms-title">Before checkout</h3>
        <p>
          Review the plan price and recurring billing interval before continuing.
          Plan selection alone does not activate a subscription.
        </p>
        <div className="subscription-terms-row">
          <input
            id="checkout-terms-accepted"
            type="checkbox"
            checked={checkoutTermsAccepted}
            onChange={event => {
              setCheckoutTermsAccepted(event.target.checked);
              setCheckoutError('');
            }}
            aria-describedby="checkout-terms-help"
          />
          <label htmlFor="checkout-terms-accepted">
            I have read and agree to the PayChase Terms and Conditions, including
            the selected plan's recurring billing interval.
          </label>
        </div>
        <p id="checkout-terms-help" className="subscription-policy-note">
          <a href="/legal/terms.html">Read Terms and Conditions</a>.
          The <a href="/legal/privacy.html">Privacy Policy</a> is provided separately;
          this checkbox does not request consent to unrelated data processing.
        </p>
      </section>

    <div className="subscription-plan-grid">
      {Object.entries(SUBSCRIPTION_PLANS).map(([key, plan]) => {
        const isSelected = selectedPlan === key;
        const isYearly = key === 'yearly';

        return (
          <section
            className={[
              'subscription-plan-card',
              isYearly ? 'subscription-plan-card-featured' : '',
              isSelected ? 'subscription-plan-card-selected' : ''
            ].filter(Boolean).join(' ')}
            key={key}
            aria-labelledby={`${key}-plan-title`}
          >
            <div className="subscription-plan-heading">
              <div>
                <p className="subscription-plan-kicker">
                  {isYearly ? 'BEST VALUE' : 'FLEXIBLE BILLING'}
                </p>
                <h3 id={`${key}-plan-title`}>{plan.name}</h3>
              </div>
              {isSelected && <span className="subscription-selected-badge">Selected</span>}
            </div>

            <p className="subscription-plan-description">
              {isYearly
                ? 'One yearly price for a full year of PayChase.'
                : 'A straightforward price, paid month by month.'}
            </p>

            <div className="subscription-price">
              <span className="subscription-currency">R</span>
              <strong>{plan.price.toLocaleString('en-ZA')}</strong>
              <span className="subscription-period">{isYearly ? 'per year' : 'per month'}</span>
            </div>

            {isYearly ? (
              <p className="subscription-savings">
                Save <strong>R{YEARLY_SAVINGS.toLocaleString('en-ZA')}</strong> compared with
                paying monthly for 12 months (R{MONTHLY_ANNUAL_TOTAL.toLocaleString('en-ZA')}).
              </p>
            ) : (
              <p className="subscription-billing-note">Billed monthly.</p>
            )}

            <p className="subscription-includes">All 7 PayChase features included</p>
            <button
              className={`add-button subscription-select-button${isSelected ? ' is-selected' : ''}`}
              type="button"
              onClick={() => saveSubscriptionPlan(key)}
              aria-pressed={isSelected}
              disabled={checkoutBusy || hasPremiumAccess}
            >
              {hasPremiumAccess
                ? (subscription.plan === key ? 'Active plan' : 'Unavailable while active')
                : checkoutBusy
                  ? 'Starting checkout…'
                  : isSelected
                    ? 'Selected — continue to checkout'
                    : `Choose ${key} plan`}
            </button>
          </section>
        );
      })}
    </div>

    <section className="content-card subscription-comparison" aria-labelledby="plan-comparison-title">
      <div className="subscription-comparison-heading">
        <div>
          <h3 id="plan-comparison-title">Compare plans</h3>
          <p>Every feature is included in both plans.</p>
        </div>
        <span className="subscription-feature-count">7 features</span>
      </div>

      <div className="subscription-table-scroll">
        <table className="subscription-comparison-table">
          <caption className="visually-hidden">
            PayChase features included with the monthly and yearly plans
          </caption>
          <thead>
            <tr>
              <th scope="col">PayChase feature</th>
              <th scope="col">Monthly</th>
              <th scope="col">Yearly</th>
            </tr>
          </thead>
          <tbody>
            {PLAN_FEATURES.map((feature) => (
              <tr key={feature}>
                <th scope="row">{feature}</th>
                <td><span className="subscription-included">Included</span></td>
                <td><span className="subscription-included">Included</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>

    <div className="content-card subscription-current-status">
      <div>
        <h3>Your Subscription</h3>
        <p>Status: <strong>{displayedSubscriptionStatus}</strong></p>
        <p>Selected plan: <strong>{SUBSCRIPTION_PLANS[selectedPlan].name}</strong></p>
        {subscription.plan && SUBSCRIPTION_PLANS[subscription.plan] && (
          <p>Active plan: <strong>{SUBSCRIPTION_PLANS[subscription.plan].name}</strong></p>
        )}
        {subscription.expiresAt && (
          <p>
            Access until:{' '}
            <strong>
              {(subscription.expiresAt.toDate
                ? subscription.expiresAt.toDate()
                : new Date(subscription.expiresAt)
              ).toLocaleDateString('en-ZA')}
            </strong>
          </p>
        )}
        {subscription.cancelAtPeriodEnd && hasPremiumAccess && (
          <p>Recurring billing is cancelled; access remains until the current period expires.</p>
        )}
      </div>
      <div>
        <p className="subscription-payment-note">
          Payment status: {subscription.paymentStatus || 'not connected'}. Selecting a plan never activates a subscription.
        </p>
        {hasPremiumAccess && !subscription.cancelAtPeriodEnd && (
          <button
            type="button"
            className="cancel-button"
            onClick={cancelSubscription}
            disabled={cancellationBusy}
          >
            {cancellationBusy ? 'Cancelling…' : 'Cancel recurring billing'}
          </button>
        )}
      </div>
      <section className="subscription-history" aria-labelledby="subscription-history-title">
        <h4 id="subscription-history-title">Payment history</h4>
        {billingHistoryLoading && <p role="status">Loading billing history…</p>}
        {billingHistoryError && (
          <div className="data-alert error" role="alert">
            {billingHistoryError}
            <button
              type="button"
              className="cancel-button"
              onClick={loadBillingHistory}
              disabled={billingHistoryLoading}
            >
              {billingHistoryLoading ? 'Loading…' : 'Retry'}
            </button>
          </div>
        )}
        {!billingHistoryLoading && !billingHistoryError && (
          billingPayments.length === 0 ? (
            <p>No payment records yet.</p>
          ) : (
            <ul>
              {billingPayments.slice(0, 10).map((payment) => {
                const date = payment.createdAt ? new Date(payment.createdAt) : null;
                const amount = Number.isSafeInteger(payment.amount) &&
                  isSupportedCurrency(payment.currency)
                  ? formatMoney(payment.amount / 100, payment.currency)
                  : 'Unavailable';
                return (
                  <li key={payment.id}>
                    <span>
                      {SUBSCRIPTION_PLANS[payment.plan]?.name || 'PayChase plan'}
                      {' · '}
                      {date && !Number.isNaN(date.getTime())
                        ? date.toLocaleDateString('en-ZA')
                        : 'Date unavailable'}
                      {' · '}
                      {payment.status}
                    </span>
                    <strong>{amount}</strong>
                  </li>
                );
              })}
            </ul>
          )
        )}
      </section>
    </div>
  </div>
)}
        {activePage === 'Settings' && (
          <div className="page settings-page">
            <h2>Settings</h2>
            <p>
              Manage your PayChase business preferences.
            </p>

            <div className="stat-card settings-card">
              <h3>Business Profile</h3>

              <form onSubmit={saveBusinessProfile}>
                <label htmlFor="business-name">Business name</label>
                <input
                  id="business-name"
                  type="text"
                  placeholder="Business name"
                  value={businessProfile.businessName}
                  onChange={e =>
                    setBusinessProfile({
                      ...businessProfile,
                      businessName: e.target.value
                    })
                  }
                />

                <label htmlFor="business-email">Business email</label>
                <input
                  id="business-email"
                  type="email"
                  placeholder="Business email"
                  value={businessProfile.email}
                  onChange={e =>
                    setBusinessProfile({
                      ...businessProfile,
                      email: e.target.value
                    })
                  }
                />

                <label htmlFor="business-phone">Business phone</label>
                <input
                  id="business-phone"
                  type="tel"
                  placeholder="Business phone"
                  value={businessProfile.phone}
                  onChange={e =>
                    setBusinessProfile({
                      ...businessProfile,
                      phone: e.target.value
                    })
                  }
                />

                <button
                  type="submit"
                  className="add-button"
                >
                  Save Business Profile
                </button>
              </form>
            </div>

            <AppearanceSettings
              activeTheme={settings.theme}
              onApply={(theme) => updateSettings({ theme })}
            />

            <div className="stat-card settings-card">
              <h3>Currency</h3>

              <select
                aria-label="Currency"
                className="settings-control"
                value={settings.currency}
                onChange={e =>
                  updateSettings({
                    currency: e.target.value
                  })
                }
              >
                <option value="ZAR">
                  South African Rand (ZAR)
                </option>
                <option value="USD">
                  US Dollar (USD)
                </option>
                <option value="GBP">
                  British Pound (GBP)
                </option>
                <option value="EUR">
                  Euro (EUR)
                </option>
              </select>
            </div>

            <div className="stat-card settings-card">
              <h3>Invoice Preferences</h3>

              <label htmlFor="settings-payment-terms">Payment Terms</label>

              <select
                id="settings-payment-terms"
                className="settings-control"
                value={settings.paymentTerms}
                onChange={e =>
                  updateSettings({
                    paymentTerms: Number(e.target.value)
                  })
                }
              >
                <option value="7">7 days</option>
                <option value="14">14 days</option>
                <option value="30">30 days</option>
                <option value="60">60 days</option>
              </select>

              <label htmlFor="settings-invoice-prefix">Invoice Prefix</label>

              <input
                id="settings-invoice-prefix"
                className="settings-control"
                value={settings.invoicePrefix}
                onChange={e =>
                  updateSettings({
                    invoicePrefix: e.target.value.toUpperCase()
                  })
                }
                maxLength="10"
              />

              <label htmlFor="settings-next-invoice-number">Next Invoice Number</label>

              <input
                id="settings-next-invoice-number"
                className="settings-control"
                type="number"
                min="1"
                value={settings.nextInvoiceNumber}
                onChange={e =>
                  updateSettings({
                    nextInvoiceNumber: Math.max(
                      1,
                      Number(e.target.value) || 1
                    )
                  })
                }
              />
            </div>

            <div className="stat-card settings-card">
              <h3>Data Management</h3>

              <p>
                Download a backup of your profile, settings,
                subscription details, billing history, invoices, clients, payments,
                and expenses.
              </p>
              <p className="subscription-policy-note">
                The JSON file is saved to your device. Protect it like sensitive
                business information; this backup is not a full account-deletion
                or privacy-request process.
              </p>

              <button
                type="button"
                className="add-button"
                onClick={exportBackup}
              >
                Export Backup
              </button>
            </div>
          </div>
        )}

      </main>
      {hasPremiumAccess && <PayChaseAssistant user={user} />}
    </div>
  );
}

export default App;
