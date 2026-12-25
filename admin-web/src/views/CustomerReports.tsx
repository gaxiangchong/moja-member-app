import { useEffect, useState } from 'react';
import {
  fetchCustomerReport,
  fetchPointsProvenance,
  fetchRepeatPurchaseReport,
  type CustomerReport,
  type PointsProvenanceReport,
  type RepeatPurchaseReport,
} from '../api';

const ORPHAN_REASON: Record<string, string> = {
  missing: 'the order or receipt has been deleted',
  other_member: 'the purchase belongs to another member',
  unreferenced: 'the entry names no purchase at all',
};

const MONTH_LABEL = new Intl.DateTimeFormat('en-MY', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

function monthName(yyyymm: string): string {
  const parsed = new Date(`${yyyymm}-01T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? yyyymm : MONTH_LABEL.format(parsed);
}

function formatRm(cents: number): string {
  return `RM ${(cents / 100).toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function share(part: number, whole: number): string {
  if (whole <= 0) return '0%';
  return `${Math.round((part / whole) * 100)}%`;
}

/** A labelled row with a bar as wide as its share of the largest row. */
function BarRow({
  label,
  value,
  max,
  note,
}: {
  label: string;
  value: number;
  max: number;
  note?: string;
}) {
  return (
    <div className="hbarRow">
      <span className="hbarLabel">{label}</span>
      <span className="hbarValue">
        {value.toLocaleString()}
        {note ? <small className="cellSub"> {note}</small> : null}
      </span>
      <div className="hbarTrack">
        <div
          className="hbarFill"
          style={{ width: `${max > 0 ? Math.max(2, (value / max) * 100) : 0}%` }}
        />
      </div>
    </div>
  );
}

const TIER_LABEL: Record<string, string> = {
  platinum: 'Platinum',
  gold: 'Gold',
  silver: 'Silver',
};

/**
 * The questions the member list cannot answer, because they are about the
 * membership as a whole: how spend is spread, which channels people buy
 * through, and how many of them a campaign can actually reach.
 */
export function CustomerReports() {
  const [report, setReport] = useState<CustomerReport | null>(null);
  const [repeat, setRepeat] = useState<RepeatPurchaseReport | null>(null);
  const [points, setPoints] = useState<PointsProvenanceReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Coming back is the slower query of the two, so it loads on its own and
    // the rest of the page does not wait for it.
    fetchRepeatPurchaseReport()
      .then((r) => {
        if (!cancelled) setRepeat(r);
      })
      .catch(() => undefined);
    fetchPointsProvenance()
      .then((r) => {
        if (!cancelled) setPoints(r);
      })
      .catch(() => undefined);
    fetchCustomerReport()
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load the report');
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return <p className="viewError">{error}</p>;
  if (!report) return <p className="viewMuted">Loading…</p>;

  const { spend, channels, reachability, members } = report;
  const bandMax = Math.max(1, ...spend.bands.map((b) => b.members));
  const channelRows = [
    { label: 'In store only', value: channels.inStoreOnly },
    { label: 'Online only', value: channels.onlineOnly },
    { label: 'Both', value: channels.both },
    { label: 'Not bought yet', value: channels.neither },
  ];
  const channelMax = Math.max(1, ...channelRows.map((r) => r.value));

  return (
    <div className="viewStack">
      <section className="panel">
        <div className="panelHead">
          <div>
            <h2 className="panelTitle">Customer reports</h2>
            <p className="viewMuted" style={{ margin: '4px 0 0' }}>
              Across {members.toLocaleString()} members, suspended accounts aside. Spend is the same figure the
              Spent column shows — in store and online together.
            </p>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2 className="panelTitle">How much members spend</h2>
        <section className="statStrip statStrip--3" style={{ marginTop: 12 }}>
          <div>
            <b>{spend.buyers.toLocaleString()}</b>
            <span>have bought ({share(spend.buyers, members)} of members)</span>
          </div>
          <div>
            <b>{formatRm(spend.medianPerBuyerCents)}</b>
            <span>median spend per buyer</span>
          </div>
          <div>
            <b>{spend.topTenthSharePercent}%</b>
            <span>of spend from the top tenth</span>
          </div>
        </section>
        <div className="hbarPanel" style={{ marginTop: 16 }}>
          {spend.bands.map((b) => (
            <BarRow
              key={b.key}
              label={b.label}
              value={b.members}
              max={bandMax}
              note={share(b.members, members)}
            />
          ))}
        </div>
        <p className="viewMuted" style={{ marginBottom: 0 }}>
          {formatRm(spend.totalCents)} spent in total, averaging {formatRm(spend.averagePerBuyerCents)} per buyer.
          A high top-tenth share means the shop leans on a few regulars.
        </p>
      </section>

      <section className="panel">
        <h2 className="panelTitle">Whether they come back</h2>
        {!repeat ? <p className="viewMuted">Loading…</p> : null}
        {repeat && repeat.buyers === 0 ? (
          <p className="viewMuted" style={{ marginBottom: 0 }}>
            No purchases recorded yet, so there is nothing to come back from.
          </p>
        ) : null}
        {repeat && repeat.buyers > 0 ? (
          <>
            <section className="statStrip statStrip--3" style={{ marginTop: 12 }}>
              <div>
                <b>{repeat.repeatRatePercent}%</b>
                <span>of buyers came back</span>
              </div>
              <div>
                <b>
                  {repeat.medianDaysToReturn === null
                    ? '—'
                    : `${repeat.medianDaysToReturn} days`}
                </b>
                <span>median wait before returning</span>
              </div>
              <div>
                <b>{repeat.once.toLocaleString()}</b>
                <span>bought once and never again</span>
              </div>
            </section>
            <div className="hbarPanel" style={{ marginTop: 16 }}>
              {repeat.returnWindows.map((w) => (
                <BarRow
                  key={w.key}
                  label={w.label}
                  value={w.members}
                  max={Math.max(1, ...repeat.returnWindows.map((x) => x.members))}
                  note={share(w.members, repeat.twice + repeat.threePlus)}
                />
              ))}
            </div>
            <p className="viewMuted">
              {repeat.buyers.toLocaleString()} members have bought:{' '}
              {repeat.once.toLocaleString()} once, {repeat.twice.toLocaleString()} twice,{' '}
              {repeat.threePlus.toLocaleString()} three times or more. Two purchases on one day count as one
              visit.
            </p>
            <h3 style={{ marginTop: 20 }}>By the month they joined</h3>
            <table className="dataTable">
              <thead>
                <tr>
                  <th>Joined</th>
                  <th>Members</th>
                  <th>Bought</th>
                  <th>Came back within 3 months</th>
                </tr>
              </thead>
              <tbody>
                {repeat.cohorts.map((c) => (
                  <tr key={c.month}>
                    <td>{monthName(c.month)}</td>
                    <td className="gridNumeric">{c.members.toLocaleString()}</td>
                    <td className="gridNumeric">{c.buyers.toLocaleString()}</td>
                    <td className="gridNumeric">
                      {c.returnRatePercent === null ? (
                        <span className="viewMuted">Too soon to say</span>
                      ) : (
                        <>
                          {c.returnRatePercent}%
                          <small className="cellSub">
                            {' '}
                            {c.returned} of {c.judged}
                          </small>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="viewMuted" style={{ marginBottom: 0 }}>
              A first-time buyer who has not yet had three months to return is left out of the rate rather than
              counted against it, so a recent month is not punished for being recent.
            </p>
          </>
        ) : null}
      </section>

      <section className="panel">
        <h2 className="panelTitle">Where they buy</h2>
        <p className="viewMuted" style={{ marginTop: 4 }}>
          A receipt that settles an online order counts as that order, not a separate trip.
        </p>
        <div className="hbarPanel">
          {channelRows.map((r) => (
            <BarRow
              key={r.label}
              label={r.label}
              value={r.value}
              max={channelMax}
              note={share(r.value, members)}
            />
          ))}
        </div>
        {channels.inStoreOnly > 0 ? (
          <p className="viewMuted" style={{ marginBottom: 0 }}>
            {channels.inStoreOnly.toLocaleString()} member{channels.inStoreOnly === 1 ? '' : 's'} buy{channels.inStoreOnly === 1 ? 's' : ''} at the counter but ha{channels.inStoreOnly === 1 ? 's' : 've'} never ordered online.
          </p>
        ) : null}
      </section>

      <section className="panel">
        <h2 className="panelTitle">Who a campaign can reach</h2>
        <section className="statStrip statStrip--3" style={{ marginTop: 12 }}>
          <div>
            <b>{reachability.mailable.toLocaleString()}</b>
            <span>can be emailed ({share(reachability.mailable, members)})</span>
          </div>
          <div>
            <b>{reachability.withEmail.toLocaleString()}</b>
            <span>have an address on file</span>
          </div>
          <div>
            <b>{reachability.consented.toLocaleString()}</b>
            <span>opted in to marketing</span>
          </div>
        </section>
        <table className="dataTable" style={{ marginTop: 16 }}>
          <thead>
            <tr>
              <th>Tier</th>
              <th>Members</th>
              <th>Can be emailed</th>
            </tr>
          </thead>
          <tbody>
            {reachability.byTier.map((t) => (
              <tr key={t.tier}>
                <td>{TIER_LABEL[t.tier] ?? t.tier}</td>
                <td className="gridNumeric">{t.members.toLocaleString()}</td>
                <td className="gridNumeric">
                  {t.mailable.toLocaleString()}
                  <small className="cellSub"> {share(t.mailable, t.members)}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="viewMuted" style={{ marginBottom: 0 }}>
          An address without consent cannot be mailed. This is the ceiling on any email campaign.
        </p>
      </section>

      <section className="panel">
        <h2 className="panelTitle">Where their points came from</h2>
        <p className="viewMuted" style={{ marginTop: 4 }}>
          Only two of the ways a member earns points are purchases, so holding points with an empty purchase
          list is usually right — a birthday gift or an imported balance does exactly that.
        </p>
        {!points ? <p className="viewMuted">Loading…</p> : null}
        {points ? (
          <>
            <p>
              <strong>{points.membersWithPoints.toLocaleString()}</strong> members hold points.{' '}
              <strong>{points.membersWithoutPurchases.toLocaleString()}</strong> of them have no order and no
              receipt to their name.
            </p>
            <table className="dataTable">
              <thead>
                <tr>
                  <th>Earned from</th>
                  <th>Members</th>
                  <th>Points</th>
                </tr>
              </thead>
              <tbody>
                {points.sources.map((src) => (
                  <tr key={src.key}>
                    <td>{src.label}</td>
                    <td className="gridNumeric">{src.members.toLocaleString()}</td>
                    <td className="gridNumeric">{src.points.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <h3 style={{ marginTop: 20 }}>Points with nothing behind them</h3>
            {points.orphans.entries === 0 ? (
              <p className="viewMuted" style={{ marginBottom: 0 }}>
                None. Every purchase that earned points still has its order or receipt.
              </p>
            ) : (
              <>
                <p>
                  <strong>{points.orphans.points.toLocaleString()} points</strong> across{' '}
                  {points.orphans.entries.toLocaleString()} entr{points.orphans.entries === 1 ? 'y' : 'ies'} and{' '}
                  {points.orphans.members.toLocaleString()} member{points.orphans.members === 1 ? '' : 's'} were
                  earned on a purchase that is no longer there.
                </p>
                <table className="dataTable">
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th>Points</th>
                      <th>Why</th>
                    </tr>
                  </thead>
                  <tbody>
                    {points.orphans.sample.map((o) => (
                      <tr key={`${o.customerId}-${o.referenceId ?? o.reason}`}>
                        <td>
                          {o.displayName || 'No name yet'}
                          <small className="cellSub"> {o.phoneE164}</small>
                        </td>
                        <td className="gridNumeric">{o.points.toLocaleString()}</td>
                        <td>{ORPHAN_REASON[o.kind] ?? o.kind}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="viewMuted" style={{ marginBottom: 0 }}>
                  Nothing is changed here. The deleted purchase is the only evidence of what these members
                  bought, so whether the points stay is a decision to take member by member.
                </p>
              </>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}
