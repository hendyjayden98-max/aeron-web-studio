import { useState } from 'react';
import { getTheme, normalizeAppearance, THEMES } from '../data/appearance.js';
import './AppearanceSettings.css';

function ThemePreview({ themeId, large = false }) {
  return (
    <div
      className={`theme-preview ${large ? 'theme-preview-large' : ''}`}
      data-theme={themeId}
      role="img"
      aria-label="Illustrative demo dashboard with sample income, expenses, invoices, transactions, cash flow chart, and PayChase AI card."
    >
      <div className="theme-preview-sidebar" aria-hidden="true">
        <strong>PayChase</strong>
        <span className="is-current">Dashboard</span>
        <span>Invoices</span>
        <span>Clients</span>
        <span>Reports</span>
      </div>
      <div className="theme-preview-content">
        <div className="theme-preview-header">
          <div>
            <span className="theme-preview-eyebrow">DEMO DATA</span>
            <strong>Dashboard overview</strong>
          </div>
          <span className="theme-preview-button">
            New invoice
          </span>
        </div>
        <div className="theme-preview-metrics">
          <div>
            <span>Income</span>
            <strong>R 12,450</strong>
          </div>
          <div>
            <span>Expenses</span>
            <strong>R 2,180</strong>
          </div>
          <div>
            <span>Open invoices</span>
            <strong>3</strong>
          </div>
        </div>
        <div className="theme-preview-bottom">
          <div className="theme-preview-transactions">
            <strong>Recent transactions</strong>
            <div><span>Demo invoice 104</span><b>+ R 2,400</b></div>
            <div><span>Demo office supplies</span><b>- R 320</b></div>
          </div>
          <div className="theme-preview-chart" aria-label="Illustrative demo chart">
            <strong>Cash flow</strong>
            <div className="theme-preview-bars" aria-hidden="true">
              <i /><i /><i /><i /><i /><i /><i />
            </div>
          </div>
        </div>
        <div className="theme-preview-assistant">
          <span className="theme-preview-assistant-mark" aria-hidden="true" />
          <span><strong>PayChase AI</strong><small>Demo assistant card</small></span>
          <span className="theme-preview-action" aria-hidden="true">Ask</span>
        </div>
      </div>
    </div>
  );
}

export default function AppearanceSettings({ activeTheme, onApply }) {
  const [previewId, setPreviewId] = useState(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState('');
  const currentTheme = getTheme(activeTheme);
  const previewTheme = previewId ? getTheme(previewId) : null;

  async function applyTheme() {
    if (!previewTheme || applying) return;
    setApplying(true);
    setApplyError('');
    try {
      const saved = await onApply(previewTheme.id);
      if (!saved) {
        setApplyError('Your theme was not saved. Please review the settings error and retry.');
        return;
      }
      setPreviewId(null);
    } catch (error) {
      setApplyError(error?.message || 'Could not save your theme. Please retry.');
    } finally {
      setApplying(false);
    }
  }

  return (
    <section className="appearance-panel" aria-labelledby="appearance-heading">
      <div className="appearance-panel-heading">
        <div>
          <span className="appearance-eyebrow">PERSONALIZE YOUR WORKSPACE</span>
          <h3 id="appearance-heading">Appearance</h3>
          <p>Preview a theme with safe demo data, then apply it across PayChase.</p>
        </div>
        <div className="appearance-active" aria-live="polite">
          <span className="appearance-active-dot" aria-hidden="true" />
          <span>Active theme</span>
          <strong>{currentTheme.name}</strong>
        </div>
      </div>

      {previewTheme ? (
        <div className="appearance-detail">
          <div className="appearance-detail-heading">
            <div>
              <button
                type="button"
                className="appearance-back"
                onClick={() => {
                  setPreviewId(null);
                  setApplyError('');
                }}
              >
                All themes
              </button>
              <h4>{previewTheme.name}</h4>
              <p>{previewTheme.description}</p>
            </div>
            {normalizeAppearance(activeTheme) === previewTheme.id && (
              <span className="appearance-current-badge">Currently active</span>
            )}
          </div>
          <ThemePreview themeId={previewTheme.id} large />
          <p className="appearance-demo-disclaimer">
            Preview uses illustrative demo figures only; no customer financial data is shown.
          </p>
          {applyError && <p className="appearance-error" role="alert">{applyError}</p>}
          <div className="appearance-detail-actions">
            <button type="button" className="appearance-back" onClick={() => setPreviewId(null)}>
              Return to gallery
            </button>
            <button
              type="button"
              className="appearance-apply"
              onClick={applyTheme}
              disabled={applying || normalizeAppearance(activeTheme) === previewTheme.id}
            >
              {applying ? 'Applying...' : normalizeAppearance(activeTheme) === previewTheme.id
                ? 'Theme active'
                : 'Apply theme'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="appearance-gallery" role="list" aria-label="Available PayChase themes">
            {THEMES.map((theme) => {
              const isActive = normalizeAppearance(activeTheme) === theme.id;
              return (
                <article className="appearance-theme-card" key={theme.id} role="listitem">
                  <ThemePreview themeId={theme.id} />
                  <div className="appearance-theme-info">
                    <div className="appearance-theme-title">
                      <h4>{theme.name}</h4>
                      {isActive && <span className="appearance-current-badge">Active</span>}
                    </div>
                    <p>{theme.description}</p>
                    <button
                      type="button"
                      className="appearance-preview-button"
                      onClick={() => {
                        setPreviewId(theme.id);
                        setApplyError('');
                      }}
                      aria-label={`Preview ${theme.name} theme`}
                    >
                      Preview theme <span aria-hidden="true">→</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
          <p className="appearance-demo-disclaimer">
            Every preview is labelled demo data and is independent of your account records.
          </p>
        </>
      )}
    </section>
  );
}
