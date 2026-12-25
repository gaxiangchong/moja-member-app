import { useEffect, useState } from 'react';
import { fetchBirthdayGateSettings, updateBirthdayGateSettings } from '../api';

const MIN_DAYS = 0;
const MAX_DAYS = 365;

/**
 * How long someone has to have been a member before a birthday voucher counts.
 * Without it, signing up during your birthday month earns a birthday voucher
 * the same day.
 */
export function BirthdayGatePanel() {
  const [days, setDays] = useState('90');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    fetchBirthdayGateSettings()
      .then((s) => {
        if (alive) setDays(String(s.minMembershipDays));
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Failed to load the setting');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const d = Number(days);
  const valid = Number.isInteger(d) && d >= MIN_DAYS && d <= MAX_DAYS;

  async function save() {
    setSaving(true);
    setSaveError(null);
    setSavedAt(null);
    try {
      const saved = await updateBirthdayGateSettings({ minMembershipDays: d });
      setDays(String(saved.minMembershipDays));
      setSavedAt(Date.now());
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel">
      <div className="panelHead">
        <div>
          <h2 className="panelTitle">Birthday eligibility</h2>
          <p className="viewMuted" style={{ margin: '4px 0 0' }}>
            Membership is free, so without this someone can sign up during their birthday month and spend a
            birthday voucher the same day. The account has to exist this long first — it is checked when the
            voucher is handed out <strong>and</strong> again when it is redeemed, at the counter and online.
          </p>
        </div>
        <button
          type="button"
          className="toolbarButton toolbarButton--primary"
          disabled={loading || saving || !valid}
          onClick={() => void save()}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {loading ? <p className="viewMuted">Loading…</p> : null}
      {error ? <p className="viewError">{error}</p> : null}
      {!loading && !error ? (
        <>
          <div className="panelGrid panelGrid--2">
            <label>
              Days as a member before a birthday voucher counts
              <input
                className="toolbarInput"
                type="number"
                min={MIN_DAYS}
                max={MAX_DAYS}
                step={1}
                value={days}
                onChange={(e) => {
                  setDays(e.target.value);
                  setSavedAt(null);
                }}
              />
            </label>
          </div>
          {!valid ? (
            <p className="viewError">
              Enter a whole number of days from {MIN_DAYS} to {MAX_DAYS}.
            </p>
          ) : d === 0 ? (
            <p className="viewMuted" style={{ marginBottom: 0 }}>
              <strong>No gate.</strong> A member who signs up today can use a birthday voucher today.
            </p>
          ) : (
            <p className="viewMuted" style={{ marginBottom: 0 }}>
              A member who signs up today qualifies in {d} days. Someone whose birthday is sooner than that gets
              their first birthday voucher next year instead.
            </p>
          )}
          {saveError ? <p className="viewError">{saveError}</p> : null}
          {savedAt ? <p className="viewMuted">Saved. It applies to the next voucher handed out or redeemed.</p> : null}
        </>
      ) : null}
    </section>
  );
}
