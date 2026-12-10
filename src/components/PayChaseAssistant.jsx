import { useEffect, useRef, useState } from 'react';
import './PayChaseAssistant.css';

async function assistantRequest(user, path, body) {
  const token = await user.getIdToken();
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    if (response.ok) {
      throw new Error('PayChase AI returned an unreadable response. Please retry.');
    }
    result = {};
  }
  if (!response.ok) {
    throw new Error(result.error || 'PayChase AI request failed. Please try again.');
  }
  return result;
}

function createRequestId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  throw new Error('This browser cannot create a secure request identifier.');
}

function loadAssistantStatus(user) {
  return assistantRequest(user, '/api/assistant-chat').then((result) => {
    if (
      typeof result.serviceAvailable !== 'boolean' ||
      typeof result.consented !== 'boolean' ||
      typeof result.disclosureVersion !== 'string' ||
      !Number.isInteger(result.maxMessageCharacters) ||
      result.maxMessageCharacters < 1 ||
      result.maxMessageCharacters > 2000
    ) {
      throw new Error('PayChase AI returned an invalid status. Please retry.');
    }
    return result;
  });
}

export default function PayChaseAssistant({ user }) {
  const [isOpen, setIsOpen] = useState(false);
  const [status, setStatus] = useState(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [actionError, setActionError] = useState('');
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [conversation, setConversation] = useState([]);
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [requestError, setRequestError] = useState('');
  const [retryRequest, setRetryRequest] = useState(null);
  const launcherRef = useRef(null);
  const closeButtonRef = useRef(null);
  const conversationRef = useRef(null);
  const consentedRef = useRef(false);

  useEffect(() => {
    let active = true;
    loadAssistantStatus(user)
      .then((result) => {
        if (!active) return;
        setStatus(result);
        consentedRef.current = result.consented;
        setConsentChecked(false);
      })
      .catch((error) => {
        if (active) setStatusError(error.message || 'Could not load PayChase AI status.');
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  async function retryStatus() {
    setStatusLoading(true);
    setStatusError('');
    try {
      const result = await loadAssistantStatus(user);
      setStatus(result);
      consentedRef.current = result.consented;
      setConsentChecked(false);
    } catch (error) {
      setStatusError(error.message || 'Could not load PayChase AI status.');
    } finally {
      setStatusLoading(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return undefined;

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setIsOpen(false);
        launcherRef.current?.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    closeButtonRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  useEffect(() => {
    const conversationElement = conversationRef.current;
    if (conversationElement) {
      conversationElement.scrollTop = conversationElement.scrollHeight;
    }
  }, [conversation, sending]);

  function closeAssistant() {
    setIsOpen(false);
    launcherRef.current?.focus();
  }

  async function enableAssistant() {
    if (!consentChecked || consentBusy || !status?.serviceAvailable) return;
    setConsentBusy(true);
    setActionError('');
    try {
      const result = await assistantRequest(user, '/api/assistant-consent', {
        action: 'accept',
        disclosureVersion: status.disclosureVersion,
      });
      if (typeof result.consented !== 'boolean') {
        throw new Error('PayChase AI returned an invalid consent response.');
      }
      setStatus((current) => ({ ...current, consented: result.consented }));
      consentedRef.current = result.consented;
      setConsentChecked(false);
    } catch (error) {
      setActionError(error.message || 'Could not save your consent.');
    } finally {
      setConsentBusy(false);
    }
  }

  async function withdrawConsent() {
    if (consentBusy) return;
    setConsentBusy(true);
    setActionError('');
    try {
      const result = await assistantRequest(user, '/api/assistant-consent', { action: 'withdraw' });
      if (result.consented !== false) {
        throw new Error('PayChase AI did not confirm consent withdrawal.');
      }
      setStatus((current) => ({ ...current, consented: false }));
      consentedRef.current = false;
      setConversation([]);
      setRetryRequest(null);
      setRequestError('');
    } catch (error) {
      setActionError(error.message || 'Could not withdraw your consent.');
    } finally {
      setConsentBusy(false);
    }
  }

  async function sendMessage(text, requestId, isRetry = false) {
    const trimmed = text.trim();
    if (
      !trimmed ||
      sending ||
      !status?.serviceAvailable ||
      !status?.consented
    ) return;

    if (!isRetry) {
      setConversation((items) => [...items, { role: 'user', text: trimmed }]);
      setMessage('');
    }
    setSending(true);
    setRequestError('');
    setRetryRequest(null);
    try {
      const result = await assistantRequest(user, '/api/assistant-chat', {
        message: trimmed,
        requestId,
      });
      if (typeof result.reply !== 'string' || !result.reply.trim()) {
        throw new Error('PayChase AI returned an invalid response. Please retry.');
      }
      if (consentedRef.current) {
        setConversation((items) => [...items, { role: 'assistant', text: result.reply }]);
      }
    } catch (error) {
      setRequestError(error.message || 'Could not send your message.');
      setRetryRequest({ message: trimmed, requestId });
    } finally {
      setSending(false);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    try {
      await sendMessage(message, createRequestId());
    } catch (error) {
      setRequestError(error.message || 'Could not create a secure request.');
    }
  }

  const enabled = Boolean(status?.serviceAvailable && status?.consented);
  const statusLabel = statusLoading
    ? 'Checking availability'
    : statusError
      ? 'Status unavailable'
      : enabled
        ? 'Ready'
        : status?.serviceAvailable
          ? 'Consent required'
          : 'Not available';

  return (
    <div className="pc-ai-assistant">
      <section
        id="paychase-ai-panel"
        className={`pc-ai-panel${isOpen ? ' is-open' : ''}`}
        role="region"
        aria-labelledby="paychase-ai-title"
        aria-hidden={!isOpen}
        inert={!isOpen}
      >
        <header className="pc-ai-header">
          <div className="pc-ai-brand-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path d="M5 5.75A2.75 2.75 0 0 1 7.75 3h8.5A2.75 2.75 0 0 1 19 5.75v7.5A2.75 2.75 0 0 1 16.25 16H11l-4.5 4v-4.1A2.75 2.75 0 0 1 5 13.25v-7.5Z" />
              <path d="m12 6.5.8 2.2 2.2.8-2.2.8L12 12.5l-.8-2.2L9 9.5l2.2-.8.8-2.2Z" />
            </svg>
          </div>
          <div className="pc-ai-heading">
            <h2 id="paychase-ai-title">PayChase AI</h2>
            <span className={`pc-ai-status${enabled ? ' is-ready' : ''}`} role="status">
              <span aria-hidden="true" />
              {statusLabel}
            </span>
          </div>
          {status?.consented && (
            <button
              className="pc-ai-withdraw"
              type="button"
              onClick={withdrawConsent}
              disabled={consentBusy}
            >
              {consentBusy ? 'Please wait' : 'Turn off'}
            </button>
          )}
          <button
            ref={closeButtonRef}
            className="pc-ai-close"
            type="button"
            onClick={closeAssistant}
            aria-label="Close PayChase AI assistant"
            tabIndex={isOpen ? 0 : -1}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m5 5 10 10M15 5 5 15" />
            </svg>
          </button>
        </header>

        <div
          className="pc-ai-conversation"
          ref={conversationRef}
          role="log"
          aria-label="PayChase AI conversation"
          aria-live="polite"
          aria-relevant="additions text"
        >
          {statusLoading && (
            <div className="pc-ai-system-note" role="status">
              <span className="pc-ai-note-icon" aria-hidden="true">…</span>
              <div>
                <strong>Checking secure access</strong>
                <p>Verifying assistant availability and your consent status.</p>
              </div>
            </div>
          )}

          {!statusLoading && statusError && (
            <div className="pc-ai-system-note pc-ai-error" role="alert">
              <div>
                <strong>Could not connect</strong>
                <p>{statusError}</p>
                <button className="pc-ai-text-button" type="button" onClick={retryStatus}>
                  Retry
                </button>
              </div>
            </div>
          )}

          {!statusLoading && !statusError && status && !status.serviceAvailable && (
            <div className="pc-ai-system-note" role="status">
              <span className="pc-ai-note-icon" aria-hidden="true">i</span>
              <div>
                <strong>Assistant unavailable</strong>
                <p>
                  PayChase AI has not been enabled and approved by the service owner.
                  No message will be sent.
                </p>
              </div>
            </div>
          )}

          {!statusLoading && !statusError && status?.serviceAvailable && !status.consented && (
            <div className="pc-ai-consent-card">
              <strong>Before you enable PayChase AI</strong>
              <p>
                Your question and relevant server-computed financial summaries may be sent
                to OpenAI, including recorded receipts, expenses, invoice balances and up
                to ten invoice display numbers needing attention. Client counts, selected
                settings or current subscription status may also be included when relevant.
                Client names/contact details, payment references, Firestore document IDs,
                subscription billing history and private provider records are not sent.
                Receipts are customer-entered records, not bank-verified funds. PayChase AI
                is read-only. Do not include passwords, API keys, card numbers or other
                sensitive details. Provider processing, retention and transfer arrangements
                must be reviewed before using this feature.
              </p>
              <a href="/legal/privacy.html" target="_blank" rel="noreferrer">
                Review the Privacy Policy draft
              </a>
              <label className="pc-ai-consent-choice">
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(event) => setConsentChecked(event.target.checked)}
                  disabled={consentBusy}
                />
                <span>
                  I have reviewed this disclosure and consent to sending my question
                  and the described relevant data to OpenAI when I use PayChase AI, until
                  I withdraw consent.
                </span>
              </label>
              <button
                className="pc-ai-enable"
                type="button"
                onClick={enableAssistant}
                disabled={!consentChecked || consentBusy}
              >
                {consentBusy ? 'Saving consent…' : 'Enable PayChase AI'}
              </button>
            </div>
          )}

          {actionError && (
            <div className="pc-ai-request-error" role="alert">
              <p>{actionError}</p>
            </div>
          )}

          {conversation.map((entry, index) => (
            <div
              className={`pc-ai-message is-${entry.role}`}
              key={`${entry.role}-${index}`}
            >
              <span className="pc-ai-message-label">
                {entry.role === 'user' ? 'You' : 'PayChase AI'}
              </span>
              <p>{entry.text}</p>
            </div>
          ))}

          {sending && (
            <div className="pc-ai-message is-assistant" role="status">
              <span className="pc-ai-message-label">PayChase AI</span>
              <p>Preparing a response…</p>
            </div>
          )}
          {requestError && (
            <div className="pc-ai-request-error" role="alert">
              <p>{requestError}</p>
              {retryRequest && (
                <button
                  className="pc-ai-text-button"
                  type="button"
                  onClick={() => sendMessage(
                    retryRequest.message,
                    retryRequest.requestId,
                    true
                  )}
                  disabled={sending}
                >
                  Retry message
                </button>
              )}
            </div>
          )}

          {enabled && conversation.length === 0 && (
            <p className="pc-ai-readonly-note">
              Ask about your invoices, payments, expenses, client count, subscription
              or settings. Answers use a limited data snapshot and may need checking.
            </p>
          )}
        </div>

        <form className="pc-ai-composer" onSubmit={handleSubmit}>
          <label htmlFor="paychase-ai-input">Message</label>
          <div className="pc-ai-input-row">
            <textarea
              id="paychase-ai-input"
              rows="1"
              value={message}
              maxLength={status?.maxMessageCharacters || 2000}
              placeholder={enabled ? 'Ask about your PayChase data…' : 'Messaging unavailable'}
              disabled={!enabled || sending}
              aria-describedby="paychase-ai-input-help"
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <button
              type="submit"
              disabled={!enabled || sending || !message.trim()}
              aria-label="Send message"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m4 11 16-7-7 16-2.4-6.6L4 11Z" />
                <path d="m10.6 13.4 4.2-4.2" />
              </svg>
            </button>
          </div>
          <p id="paychase-ai-input-help">
            PayChase does not save transcripts to your account. Provider processing is
            subject to its terms. Replies are informational and cannot change your account.
          </p>
          {status?.consented && (
            <button
              className="pc-ai-withdraw-link"
              type="button"
              onClick={withdrawConsent}
              disabled={consentBusy}
            >
              Withdraw AI consent and clear this conversation
            </button>
          )}
        </form>
      </section>

      <button
        ref={launcherRef}
        className={`pc-ai-launcher${isOpen ? ' is-open' : ''}`}
        type="button"
        aria-label={isOpen
          ? 'Close PayChase AI assistant'
          : 'Open PayChase AI assistant'}
        aria-expanded={isOpen}
        aria-controls="paychase-ai-panel"
        onClick={() => {
          if (isOpen) closeAssistant();
          else setIsOpen(true);
        }}
      >
        <span className="pc-ai-launcher-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none">
            <path d="M5 5.75A2.75 2.75 0 0 1 7.75 3h8.5A2.75 2.75 0 0 1 19 5.75v7.5A2.75 2.75 0 0 1 16.25 16H11l-4.5 4v-4.1A2.75 2.75 0 0 1 5 13.25v-7.5Z" />
            <path d="m12 6.5.8 2.2 2.2.8-2.2.8L12 12.5l-.8-2.2L9 9.5l2.2-.8.8-2.2Z" />
          </svg>
        </span>
        <span className="pc-ai-launcher-label">PayChase AI</span>
        <span className="pc-ai-launcher-state">{enabled ? 'Ready' : 'Preview'}</span>
      </button>
    </div>
  );
}
