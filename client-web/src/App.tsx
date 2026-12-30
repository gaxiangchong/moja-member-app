import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import './App.css';
import { toDataURL } from 'qrcode';
import {
  clearToken,
  consumeShopCartHandoff,
  fetchHomeAdSlides,
  fetchMe,
  fetchMeRewards,
  fetchMyLoyaltyHistory,
  redeemRewardForCode,
  registerPushDevice,
  unregisterPushDevice,
  fetchPaymentIntentStatus,
  fetchPopularProducts,
  getToken,
  loginWithPin,
  lookupLogin,
  requestOtp,
  resolveApiAssetUrl,
  SESSION_EXPIRED_EVENT,
  setInitialPin,
  setToken,
  updateMe,
  verifyOtp,
  type HomeAdSlide,
  type LoyaltyHistoryEntry,
  type MemberProfile,
  type MemberRewardsPayload,
  type PopularProduct,
  type RewardCodeResult,
} from './api';
import { OtpBoxes } from './components/OtpBoxes';
import { copyText } from './lib/clipboard';
import { OrdersTab } from './orders/OrdersTab';
import { AddressBookCard } from './address/AddressBookCard';
import { SavingsCard } from './account/SavingsCard';
import { TopUpScreen, type TopUpResult } from './wallet/TopUpScreen';
import { InstallBanner } from './components/InstallBanner';
import {
  BACK_PRIORITY,
  exitApp,
  startBackButton,
  useBackHandler,
} from './platform/backButton';
import {
  hideSplashScreen,
  isNative,
  legalPageUrl,
  publicWebOrigin,
} from './platform';
import { openExternalUrl } from './platform/externalUrl';
import { onAppResume, startDeepLinks } from './platform/deepLinks';
import {
  appVersionLabel,
  clearDeliveredPushes,
  pushPermission,
  pushPlatform,
  requestPushPermission,
  startPushRegistration,
} from './platform/push';
import { readPersisted, writePersisted } from './platform/storage';
import {
  clearPendingPayment,
  readPendingPayment,
} from './payments/pendingPayment';
import {
  POINT_TIER_EARN,
  POINT_TIER_KEYS,
  POINT_TIER_LABELS,
  POINT_TIER_THRESHOLDS,
  pointsTierProgress,
} from './lib/pointsTier';
import { ShopFlow } from './shop/ShopFlow';
import { useShopStore } from './shop/store/useShopStore';

const PENDING_REFERRAL_KEY = 'moja_pending_referral';
/** How long a first back press on the home tab counts as "press again to exit". */
const EXIT_PROMPT_MS = 2000;
/**
 * Set once the member has been asked about notifications, so a refusal is not
 * re-asked on every order. Android itself stops showing the dialog after two
 * refusals, but it would keep returning 'prompt', and asking again each time
 * is exactly the nagging that gets an app's notifications turned off for good.
 */
const PUSH_ASKED_KEY = 'moja_push_asked';
const PENDING_CART_HANDOFF_KEY = 'moja_pending_cart_handoff';
const PENDING_SHOP_SCREEN_KEY = 'moja_pending_shop_screen';

type Step = 'phone' | 'pin' | 'email' | 'code' | 'setPin';
type OtpFlowPurpose = 'register' | 'recovery';
// Why the sign-in overlay was opened — lets us route the user back to what
// they were doing (e.g. resume checkout) once they finish, or just close it
// if they were signing in proactively from the Account tab.
type AuthIntent = 'manual' | 'checkout';
type MemberTab = 'home' | 'perks' | 'shop' | 'orders' | 'account';
type PerksSub = 'vouchers' | 'rewards';
type VoucherTab = 'ACTIVE' | 'USED' | 'EXPIRED';

// Feature flag — hide all voucher-related UI for this release. Flip to true
// when the issued-voucher experience is ready to ship. Hides the Perks
// page's Vouchers sub-tab, the Home page "My Voucher" summary card, the
// Account page "My Vouchers" stat card, and the "Vouchers & rewards"
// activity row link. The underlying voucher data fetch and types are kept
// intact so re-enabling is just this one flag flip.
const SHOW_VOUCHERS = true;
type RewardFilter = 'all' | 'food' | 'drinks';
type PaymentResult =
  | { status: 'success'; orderNumber: string | null }
  | { status: 'failed' };

type ShopScreen = 'browse' | 'product' | 'cart' | 'checkout' | 'paymentDemo';

function Card({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={`pmCard ${className}`.trim()}>{children}</section>;
}

function AuthBrand() {
  return (
    <div className="authBrand" aria-hidden>
      <img src="/logo.png" alt="" className="authBrandLogo" />
      <span className="authBrandWordmark">Moja Maison</span>
    </div>
  );
}

function AuthStepDots({ step, total }: { step: number; total: number }) {
  return (
    <div className="authStepDots" role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step}>
      {Array.from({ length: total }).map((_, i) => (
        <span
          key={i}
          className={`authStepDot${i + 1 === step ? ' active' : ''}${i + 1 < step ? ' done' : ''}`}
        />
      ))}
    </div>
  );
}

function AuthBackLink({
  label = 'Back',
  onClick,
  disabled,
}: {
  label?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="authBackLink" onClick={onClick} disabled={disabled}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
        <path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>{label}</span>
    </button>
  );
}

type AuthHeroIcon = 'phone' | 'lock' | 'chat' | 'shield';

function AuthHero({ icon }: { icon: AuthHeroIcon }) {
  return (
    <div className={`authHero authHero--${icon}`} aria-hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {icon === 'phone' && (
          <>
            <rect x="6" y="2.5" width="12" height="19" rx="3" />
            <path d="M11 18.5h2" />
          </>
        )}
        {icon === 'lock' && (
          <>
            <rect x="4.5" y="10" width="15" height="10.5" rx="2.5" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
            <circle cx="12" cy="15.25" r="1.15" fill="currentColor" stroke="none" />
          </>
        )}
        {icon === 'chat' && (
          <>
            <path d="M4 5.5h16v10.25a2 2 0 0 1-2 2H9.5L5 22v-4.25H6a2 2 0 0 1-2-2z" />
            <path d="M8.5 10.5h7M8.5 13.5h4" />
          </>
        )}
        {icon === 'shield' && (
          <>
            <path d="M12 3.25 4.5 6v6.5c0 4.25 3 7 7.5 8.25 4.5-1.25 7.5-4 7.5-8.25V6z" />
            <path d="M9.25 12.25 11 14l3.5-3.5" />
          </>
        )}
      </svg>
    </div>
  );
}

const DEFAULT_AD_SLIDES: HomeAdSlide[] = [
  {
    id: 'ad-default-1',
    title: 'Double Points',
    body: 'Coffee + Pastry before 11 AM',
    backgroundCss: 'linear-gradient(135deg, #fef3c7, #fde68a)',
    sortOrder: 10,
    isActive: true,
  },
  {
    id: 'ad-default-2',
    title: 'Birthday Treat',
    body: 'Free cake slice on your big day',
    backgroundCss: 'linear-gradient(135deg, #ffe4e6, #fecaca)',
    sortOrder: 20,
    isActive: true,
  },
  {
    id: 'ad-default-3',
    title: 'Refer & Earn',
    body: '500 pts per friend who joins',
    backgroundCss: 'linear-gradient(135deg, #dcfce7, #bbf7d0)',
    sortOrder: 30,
    isActive: true,
  },
];

function AdCarousel({ slides }: { slides: HomeAdSlide[] }) {
  const list = slides.length > 0 ? slides : DEFAULT_AD_SLIDES;
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (list.length <= 1) return;
    const t = window.setInterval(() => {
      setIdx((i) => (i + 1) % list.length);
    }, 5000);
    return () => window.clearInterval(t);
  }, [list.length]);

  useEffect(() => {
    if (idx >= list.length) setIdx(0);
  }, [idx, list.length]);

  const current = list[Math.min(idx, list.length - 1)];
  if (!current) return null;

  const resolvedImage = resolveApiAssetUrl(current.imageUrl ?? '');
  const style: CSSProperties = resolvedImage
    ? {
        backgroundImage: `url("${resolvedImage}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      }
    : { background: current.backgroundCss };
  const hasImage = Boolean(resolvedImage);

  return (
    <section
      className={`pmCard adCarousel${hasImage ? ' adCarouselHasImage' : ''}`}
      aria-label="Promotions"
      style={style}
    >
      {hasImage ? null : (
        <div className="adCarouselInner">
          <div className="adCarouselTitle">{current.title}</div>
          {current.body ? <div className="adCarouselBody">{current.body}</div> : null}
        </div>
      )}
      {list.length > 1 ? (
        <>
          <button
            type="button"
            className="adCarouselArrow adCarouselArrowPrev"
            onClick={() => setIdx((i) => (i - 1 + list.length) % list.length)}
            aria-label="Previous slide"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <button
            type="button"
            className="adCarouselArrow adCarouselArrowNext"
            onClick={() => setIdx((i) => (i + 1) % list.length)}
            aria-label="Next slide"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="9 6 15 12 9 18" />
            </svg>
          </button>
          <div className="adCarouselDots" role="tablist">
            {list.map((s, i) => (
              <button
                key={s.id}
                type="button"
                className={i === idx ? 'adCarouselDot active' : 'adCarouselDot'}
                onClick={() => setIdx(i)}
                aria-label={`Go to slide ${i + 1}`}
                aria-selected={i === idx}
              />
            ))}
          </div>
        </>
      ) : null}
    </section>
  );
}

// Shown in place of member-only content (Perks, Orders, Account, points
// card) when browsing as a guest. Keeps the sign-in ask local to the section
// the visitor actually tried to use, instead of a blocking full-app gate.
function SignInPrompt({
  title,
  body,
  onSignIn,
}: {
  title: string;
  body: string;
  onSignIn: () => void;
}) {
  return (
    <Card className="signInPromptCard">
      <h3 className="signInPromptTitle">{title}</h3>
      <p className="caption" style={{ margin: '4px 0 14px' }}>
        {body}
      </p>
      <button type="button" className="rowAction primary" onClick={onSignIn}>
        Sign in
      </button>
    </Card>
  );
}

// One of the Home tab's quick-action shortcuts (Shop/Rewards/Vouchers/Orders)
// — big icon tap targets so browsing/navigating doesn't require the bottom
// nav. `tone` alternates the icon's tint so the row has some visual rhythm.
function QuickAction({
  icon,
  label,
  tone,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  tone: 'a' | 'b';
  onClick: () => void;
}) {
  return (
    <button type="button" className="quickActionItem" onClick={onClick}>
      <span className={`quickActionIcon quickActionIcon--${tone}`} aria-hidden>
        {icon}
      </span>
      <span className="quickActionLabel">{label}</span>
    </button>
  );
}

function SectionHeader({
  title,
  actionLabel,
  onAction,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="sectionHeader">
      <h3>{title}</h3>
      {actionLabel && onAction ? (
        <button type="button" className="textAction" onClick={onAction}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

// Human-friendly label for a points ledger entry. We get one string `reason`
// from the API (e.g. `shop_order_purchase`, `salesplay_purchase`,
// `redeem_FREE_DRINK_5`, `campaign_points_bonus`) — turn it into something a
// customer can read without leaking internal codes.
function humanizeLoyaltyReason(entry: LoyaltyHistoryEntry): string {
  const reason = String(entry.reason || '').toLowerCase();
  const orderRef = entry.orderNumber != null ? ` · order #${entry.orderNumber}` : '';
  if (reason.startsWith('refund_checkout_redeem_')) return `Reward points returned${orderRef}`;
  if (reason.startsWith('checkout_redeem_')) return `Reward redeemed${orderRef}`;
  if (entry.referenceType === 'customer_order' && entry.orderNumber != null) {
    return `Shop order #${entry.orderNumber}`;
  }
  if (reason === 'shop_order_purchase') return 'Shop order';
  if (reason === 'salesplay_purchase' || entry.referenceType === 'salesplay_receipt') {
    return 'In-store purchase';
  }
  if (reason.startsWith('redeem_')) {
    const code = reason.slice('redeem_'.length).toUpperCase();
    return code ? `Redeemed · ${code}` : 'Redeemed reward';
  }
  if (reason.startsWith('campaign_')) return 'Campaign bonus';
  if (reason === 'referral_reward' || entry.referenceType === 'referral') {
    return 'Referral reward';
  }
  if (reason === 'birthday_reward' || entry.referenceType === 'birthday') {
    return 'Birthday gift';
  }
  if (reason === 'manual' || entry.referenceType === 'manual') return 'Adjustment';
  // Fallback: pretty-print "some_reason_code" → "Some reason code"
  const pretty = reason.replace(/[._-]+/g, ' ').trim();
  if (!pretty) return 'Loyalty activity';
  return pretty.charAt(0).toUpperCase() + pretty.slice(1);
}

function formatLoyaltyDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-MY', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kuala_Lumpur',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function PointsHistoryCard({
  active,
}: {
  /** When true, fetch+display. Lets caller defer load to when the Account tab opens. */
  active: boolean;
}) {
  const [entries, setEntries] = useState<LoyaltyHistoryEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchMyLoyaltyHistory(50)
      .then((res) => {
        if (cancelled) return;
        setEntries(res.entries);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Failed to load points history');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active]);

  const visible = expanded ? entries ?? [] : (entries ?? []).slice(0, 5);
  const total = entries?.length ?? 0;

  return (
    <Card>
      <SectionHeader title="Points history" />
      {loading && entries == null ? (
        <p className="caption">Loading…</p>
      ) : error ? (
        <p className="err">{error}</p>
      ) : !entries || entries.length === 0 ? (
        <p className="caption" style={{ margin: 0 }}>
          No points activity yet. Spend in-store or in the shop to start earning.
        </p>
      ) : (
        <>
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            {visible.map((e) => {
              const positive = e.deltaPoints > 0;
              return (
                <li
                  key={e.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '10px 12px',
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(0,0,0,0.06)',
                    borderRadius: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <strong
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {humanizeLoyaltyReason(e)}
                    </strong>
                    <small
                      className="caption"
                      style={{ margin: 0, fontSize: 12, color: 'rgba(26,26,26,0.6)' }}
                    >
                      {formatLoyaltyDate(e.createdAt)} · Balance{' '}
                      {e.balanceAfter.toLocaleString()} pts
                    </small>
                  </div>
                  <span
                    style={{
                      fontSize: 14,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      fontVariantNumeric: 'tabular-nums',
                      color: positive ? '#15803d' : '#b91c1c',
                    }}
                  >
                    {positive ? '+' : ''}
                    {e.deltaPoints.toLocaleString()} pts
                  </span>
                </li>
              );
            })}
          </ul>
          {total > 5 ? (
            <button
              type="button"
              className="textAction"
              style={{ marginTop: 10 }}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? 'Show less' : `Show all (${total})`}
            </button>
          ) : null}
        </>
      )}
    </Card>
  );
}

/** "RM 5.00 off" / "15% off" for a wallet voucher, or null when it carries no discount figure. */
function voucherValueLabel(d: {
  rebateValueSen?: number | null;
  percentageOff?: number | null;
  voucherType?: string | null;
}): string | null {
  // Only a cash or percentage discount has a value worth stating. A delivery
  // discount, wallet credit or free item is left without one.
  if (d.voucherType && d.voucherType !== 'PERCENTAGE' && d.voucherType !== 'FIXED_AMOUNT') return null;
  if (d.percentageOff && d.percentageOff > 0) return `${d.percentageOff}% off`;
  if (d.rebateValueSen && d.rebateValueSen > 0) return `RM ${(d.rebateValueSen / 100).toFixed(2)} off`;
  return null;
}

function VoucherCard({
  title,
  conditions,
  value,
  minSpend,
  code,
  expiry,
  status,
}: {
  title: string;
  conditions: string;
  /** What the voucher is worth, e.g. "RM 5.00 off" or "15% off". */
  value: string | null;
  /** e.g. "Min. spend RM 20.00" or "No minimum spend". */
  minSpend: string;
  /** The code to paste into the voucher box at checkout. */
  code: string;
  expiry: string;
  status: string;
}) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  // Wallet vouchers from voucher-definition rewards are ISSUED; same as ACTIVE here.
  const rawStatus = String(status || 'ACTIVE').toUpperCase();
  const normalized = rawStatus === 'ISSUED' ? 'ACTIVE' : rawStatus;
  let isExpiring = false;
  if (normalized === 'ACTIVE' && expiry !== '-') {
    const d = new Date(expiry);
    if (!Number.isNaN(d.getTime())) {
      // eslint-disable-next-line react-hooks/purity -- relative expiry for voucher badge
      const diff = d.getTime() - Date.now();
      isExpiring = diff > 0 && diff < 1000 * 60 * 60 * 24 * 7;
    }
  }
  const badgeLabel = normalized === 'EXPIRED' ? 'Expired' : normalized === 'USED' ? 'Used' : isExpiring ? 'Expiring soon' : 'Active';
  return (
    <article className="voucherTicket">
      <div className="ticketTop">
        <strong>{title}</strong>
        <span className={`statusBadge ${isExpiring ? 'warning' : ''}`}>{badgeLabel}</span>
      </div>
      {value ? (
        <p style={{ margin: '4px 0 0', fontSize: 20, fontWeight: 800, color: '#00348d' }}>{value}</p>
      ) : null}
      {minSpend ? <small style={{ display: 'block' }}>{minSpend}</small> : null}
      {conditions ? <p>{conditions}</p> : null}
      {code ? (
        <p style={{ margin: '4px 0' }}>
          Code: <strong style={{ letterSpacing: '0.04em', userSelect: 'all' }}>{code}</strong>
        </p>
      ) : null}
      <small>Expiry: {expiry}</small>
      {normalized === 'ACTIVE' && code ? (
        <>
          <button
            type="button"
            onClick={() => {
              void copyText(code).then((ok) => {
                setCopied(ok ? 'yes' : 'no');
                window.setTimeout(() => setCopied(null), 2500);
              });
            }}
          >
            {copied === 'yes' ? 'Copied ✓' : 'Copy code'}
          </button>
          <small style={{ display: 'block', marginTop: 6 }}>
            {copied === 'no'
              ? 'Could not copy automatically — press and hold the code above to copy it.'
              : 'Paste it into the voucher box at checkout.'}
          </small>
        </>
      ) : null}
    </article>
  );
}

// Voucher redemption minimum-spend rule shown on every catalog card.
// Single source of truth for the T&C copy so changing the threshold (or
// migrating to a per-voucher VoucherDefinition.minSpendCents column later)
// is a one-line edit here. Value in sen so it matches the rest of the app.
const VOUCHER_MIN_SPEND_CENTS = 2000;

function formatRmCents(cents: number): string {
  return `RM ${(cents / 100).toFixed(2)}`;
}

function RewardCard({
  title,
  code,
  points,
  viaCode,
  pointsBalance,
  minSpendSen,
  onRedeem,
}: {
  title: string;
  code: string;
  points: number;
  /** Redeemed for a freshly generated code (so no fixed code is shown). */
  viaCode: boolean;
  pointsBalance: number;
  /** This reward's own minimum spend (sen); null/undefined = none. */
  minSpendSen?: number | null;
  onRedeem: () => void;
}) {
  const short = Math.max(0, points - pointsBalance);
  return (
    <article className="rewardCard rewardTicket">
      <div className="rewardTicketStub" aria-hidden="true">
        <span className="rewardTicketStubValue">{points}</span>
        <span className="rewardTicketStubUnit">pts</span>
      </div>
      <div className="rewardTicketBody">
        <h3 className="rewardTicketTitle">{title}</h3>
        {!viaCode && code ? <span className="rewardCode">{code}</span> : null}
        <p className="rewardTerms">
          <span className="rewardTermsLabel">Terms:</span>{' '}
          {viaCode
            ? minSpendSen
              ? `Min. spend ${formatRmCents(minSpendSen)} to use this voucher.`
              : 'No minimum spend.'
            : `Min. spend ${formatRmCents(VOUCHER_MIN_SPEND_CENTS)} to use this voucher.`}
        </p>
        <button
          type="button"
          className="rewardRedeemBtn"
          onClick={onRedeem}
          disabled={viaCode && short > 0}
        >
          {viaCode && short > 0 ? `Need ${short.toLocaleString()} more pts` : 'Redeem voucher'}
        </button>
      </div>
    </article>
  );
}

function App() {
  const [step, setStep] = useState<Step>('phone');
  const [tab, setTab] = useState<MemberTab>('home');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [maskedEmailHint, setMaskedEmailHint] = useState<string | null>(null);
  const [loginPin, setLoginPin] = useState('');
  const [code, setCode] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPinConfirm, setNewPinConfirm] = useState('');
  const newPinRef = useRef(newPin);
  newPinRef.current = newPin;
  const [setPinPhase, setSetPinPhase] = useState<'first' | 'confirm'>('first');
  // Sign-up opt-in for marketing emails; unticked unless the member ticks it.
  const [signupMarketingOptIn, setSignupMarketingOptIn] = useState(false);
  const [savingConsent, setSavingConsent] = useState(false);
  const [setupToken, setSetupToken] = useState('');
  const [otpFlowPurpose, setOtpFlowPurpose] = useState<OtpFlowPurpose>('register');
  const [otpExpiresAt, setOtpExpiresAt] = useState<string | null>(null);
  const [otpNow, setOtpNow] = useState<number>(() => Date.now());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  // Bumped when the OS hands the app a URL (App Links) or the app returns to
  // the foreground. The query-parameter effects below re-read the address, so
  // a deep link and a cold start from the same URL take the same path instead
  // of each having their own routing code.
  const [deepLinkTick, setDeepLinkTick] = useState(0);
  const [resumeTick, setResumeTick] = useState(0);
  // The install's current FCM token, as the plugin last reported it. Held so
  // sign-out can tell the server to stop notifying this phone.
  const pushTokenRef = useRef<string | null>(null);
  // Whether the sign-in overlay is showing. The app shell (Home/Shop/etc.)
  // renders underneath it at all times — guests can browse and build a cart
  // freely; this only opens when they ask to sign in, or when they try to
  // check out while unauthenticated.
  const [authOverlayOpen, setAuthOverlayOpen] = useState(false);
  const authIntentRef = useRef<AuthIntent>('manual');
  // Bumped after a checkout-triggered login succeeds so ShopFlow can move
  // the guest straight into the checkout screen instead of leaving them on
  // Cart after they just signed in to pay.
  const [authResumeSignal, setAuthResumeSignal] = useState(0);
  const [profile, setProfile] = useState<MemberProfile | null>(null);
  const [rewardsData, setRewardsData] = useState<MemberRewardsPayload | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [editingProfile, setEditingProfile] = useState(false);
  const [phoneQrUrl, setPhoneQrUrl] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [memberQrOpen, setMemberQrOpen] = useState(false);
  const [voucherTab, setVoucherTab] = useState<VoucherTab>('ACTIVE');
  const [rewardQuery, setRewardQuery] = useState('');
  const [rewardFilter, setRewardFilter] = useState<RewardFilter>('all');
  const [perksSub, setPerksSub] = useState<PerksSub>(
    SHOW_VOUCHERS ? 'vouchers' : 'rewards',
  );
  const [adSlides, setAdSlides] = useState<HomeAdSlide[]>([]);
  const [popularItems, setPopularItems] = useState<PopularProduct[]>([]);
  const [paymentResult, setPaymentResult] = useState<PaymentResult | null>(null);
  // The credit top-up screen. Non-null while it is open; `result` is set when the
  // member returns from the payment page, so it opens on the outcome.
  const [topUp, setTopUp] = useState<{ result: TopUpResult | null } | null>(null);
  const [shopInitialScreen, setShopInitialScreen] = useState<ShopScreen | null>(null);
  const cartItemCount = useShopStore((st) => st.cart.reduce((n, l) => n + l.qty, 0));
  const [redeemCheckoutNoticeOpen, setRedeemCheckoutNoticeOpen] = useState(false);
  // Redeeming a reward for a code: confirm → spend points → show the new code.
  const [redeemTarget, setRedeemTarget] = useState<{ id: string; title: string; points: number } | null>(null);
  const [redeemBusy, setRedeemBusy] = useState(false);
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [redeemedCode, setRedeemedCode] = useState<RewardCodeResult | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchHomeAdSlides()
      .then((list) => {
        if (!cancelled && list.length > 0) setAdSlides(list);
      })
      .catch(() => {});
    fetchPopularProducts()
      .then((list) => {
        if (!cancelled) setPopularItems(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formBirthday, setFormBirthday] = useState('');
  const syncFormFromProfile = useCallback((p: MemberProfile) => {
    setFormName(p.displayName ?? '');
    setFormEmail(p.email ?? '');
    setFormBirthday(p.birthday ? p.birthday.slice(0, 10) : '');
  }, []);

  const loadMemberData = useCallback(async () => {
    const [me, rewards] = await Promise.all([fetchMe(), fetchMeRewards()]);
    setProfile(me);
    setRewardsData(rewards);
    syncFormFromProfile(me);
    setSessionExpired(false);
    setAuthOverlayOpen(false);
    if (authIntentRef.current === 'checkout') {
      setAuthResumeSignal((n) => n + 1);
    }
    authIntentRef.current = 'manual';
  }, [syncFormFromProfile]);

  // Opens the sign-in overlay on top of the (always-visible) app shell.
  // `intent` records why, so we know whether to resume checkout afterwards.
  const openAuthOverlay = useCallback((intent: AuthIntent = 'manual') => {
    authIntentRef.current = intent;
    setStep('phone');
    setError(null);
    setHint(intent === 'checkout' ? 'Sign in to complete your purchase.' : null);
    setAuthOverlayOpen(true);
  }, []);

  // Dismisses the overlay and returns the guest to whatever they were doing
  // — cart and browsing state are untouched since the shell never unmounts.
  const closeAuthOverlay = useCallback(() => {
    setAuthOverlayOpen(false);
    setStep('phone');
    setLoginPin('');
    setCode('');
    setEmail('');
    setNewPin('');
    setNewPinConfirm('');
    setSetPinPhase('first');
    setSetupToken('');
    setError(null);
    setHint(null);
    authIntentRef.current = 'manual';
  }, []);

  useEffect(() => {
    if (step !== 'code' || !otpExpiresAt) return;
    setOtpNow(Date.now());
    const id = window.setInterval(() => setOtpNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [step, otpExpiresAt]);

  const otpSecondsLeft = useMemo(() => {
    if (!otpExpiresAt) return null;
    const ms = new Date(otpExpiresAt).getTime() - otpNow;
    return Math.max(0, Math.floor(ms / 1000));
  }, [otpExpiresAt, otpNow]);

  const otpCountdownLabel = useMemo(() => {
    if (otpSecondsLeft == null) return null;
    const m = Math.floor(otpSecondsLeft / 60);
    const s = otpSecondsLeft % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }, [otpSecondsLeft]);

  useEffect(() => {
    if (getToken()) {
      void loadMemberData().catch(() => {
        clearToken();
        setStep('phone');
      });
    }
  }, [loadMemberData]);

  // The API layer fires this when a request is rejected with 401 (invalid or
  // expired session). Drop back to the login screen and prompt for re-login.
  useEffect(() => {
    const onSessionExpired = () => {
      clearToken();
      setProfile(null);
      setRewardsData(null);
      setAuthOverlayOpen(false);
      setStep('phone');
      // Drop back to guest browsing rather than kicking them out of the app —
      // only leave member-only tabs, since those no longer have data to show.
      setTab((t) => (t === 'perks' || t === 'orders' || t === 'account' ? 'home' : t));
      setSessionExpired(true);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, []);

  useEffect(() => {
    try {
      const u = new URL(window.location.href);
      const handoff = u.searchParams.get('cartHandoff')?.trim();
      const shopScreen = u.searchParams.get('shopScreen')?.trim();
      if (handoff) sessionStorage.setItem(PENDING_CART_HANDOFF_KEY, handoff);
      if (shopScreen === 'cart' || shopScreen === 'checkout') {
        sessionStorage.setItem(PENDING_SHOP_SCREEN_KEY, shopScreen);
      }
      if (handoff) {
        setTab('shop');
      }
      // PWA shortcut / deep link into the guest-accessible shop tab. Member-only
      // tabs are handled after login (see the `profile` effect below).
      const guestShopTab = !handoff && u.searchParams.get('tab') === 'shop';
      if (guestShopTab) setTab('shop');
      const pwaSource = u.searchParams.has('source');
      if (handoff || shopScreen || guestShopTab || pwaSource) {
        u.searchParams.delete('cartHandoff');
        u.searchParams.delete('shopScreen');
        if (guestShopTab) u.searchParams.delete('tab');
        u.searchParams.delete('source');
        const qs = u.searchParams.toString();
        window.history.replaceState({}, '', `${u.pathname}${qs ? `?${qs}` : ''}`);
      }
    } catch {
      /* ignore invalid URL */
    }
  }, [deepLinkTick]);

  useEffect(() => {
    // Runs once on mount regardless of auth — cart-handoff consumption is a
    // public endpoint, so guests can preview an imported cart immediately
    // and only need to sign in once they actually reach checkout.
    const token = sessionStorage.getItem(PENDING_CART_HANDOFF_KEY);
    if (!token) return;

    sessionStorage.removeItem(PENDING_CART_HANDOFF_KEY);
    const pendingScreen = sessionStorage.getItem(PENDING_SHOP_SCREEN_KEY);
    sessionStorage.removeItem(PENDING_SHOP_SCREEN_KEY);

    void consumeShopCartHandoff(token)
      .then(({ lines, fulfillment }) => {
        if (lines.length === 0) {
          throw new Error('Cart handoff contained no items');
        }
        const store = useShopStore.getState();
        store.importExternalCart(
          lines.map((l) => ({
            productId: l.productId,
            name: l.name,
            imageUrl: l.imageUrl ?? '',
            unitPriceCents: l.unitPriceCents,
            qty: l.qty,
            variantLabel: l.variantLabel ?? undefined,
          })),
        );
        if (fulfillment?.method === 'pickup') {
          store.setFulfillmentMethod('pickup');
          if (fulfillment.preferredTime) {
            store.setPickupTime(fulfillment.preferredTime);
          }
        }
        setTab('shop');
        setShopInitialScreen(
          pendingScreen === 'checkout' ? 'checkout' : 'cart',
        );
        setHint('Your cart from Moja Maison shop is ready. Review items and pay below.');
      })
      .catch((err) => {
        setError(
          err instanceof Error ? err.message : 'Could not import shop cart',
        );
      });
  }, []);

  useEffect(() => {
    if (!profile) return;
    try {
      const u = new URL(window.location.href);
      const shopPay = u.searchParams.get('shopPayment');
      const walletTopUp = u.searchParams.get('walletTopup');
      const orderNumber = u.searchParams.get('orderNumber');
      const t = u.searchParams.get('tab');
      if (t === 'account' || t === 'home' || t === 'perks' || t === 'shop' || t === 'orders') {
        setTab(t);
      }
      if (shopPay === 'success') {
        clearPendingPayment();
        setPaymentResult({ status: 'success', orderNumber });
        void loadMemberData();
      } else if (shopPay === 'failed') {
        clearPendingPayment();
        setPaymentResult({ status: 'failed' });
      }
      if (walletTopUp === 'failed') {
        clearPendingPayment();
        setTopUp({ result: { status: 'failed' } });
      } else if (walletTopUp === 'success') {
        // The amounts arrive from the payment-status check below, which keeps
        // watching until the payment is confirmed; just make sure the balance is fresh.
        void loadMemberData();
      }
      if (shopPay || walletTopUp || t || orderNumber) {
        u.searchParams.delete('walletTopup');
        u.searchParams.delete('shopPayment');
        u.searchParams.delete('orderNumber');
        u.searchParams.delete('tab');
        const qs = u.searchParams.toString();
        window.history.replaceState({}, '', `${u.pathname}${qs ? `?${qs}` : ''}`);
      }
    } catch {
      /* ignore */
    }
  }, [profile, loadMemberData, deepLinkTick]);

  // Poll the server for a pending payment whenever the app is open and
  // visible. E-wallets like Touch 'n Go often don't redirect back to the
  // merchant in live mode, so we can't rely solely on the success URL.
  useEffect(() => {
    if (!profile) return;
    if (!getToken()) return;

    let cancelled = false;
    let intervalId: number | null = null;
    let pollingStartedAt = 0;
    const POLL_INTERVAL_MS = 3000;
    const POLL_MAX_MS = 5 * 60 * 1000;

    const stop = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };

    const tick = async () => {
      const pending = readPendingPayment();
      if (!pending) {
        stop();
        return;
      }
      if (Date.now() - pollingStartedAt > POLL_MAX_MS) {
        stop();
        return;
      }
      try {
        const res = await fetchPaymentIntentStatus(pending.referenceId);
        if (cancelled) return;
        if (res.status === 'SUCCEEDED') {
          clearPendingPayment();
          if (pending.purpose === 'wallet_topup') {
            setTopUp({
              result: {
                status: 'success',
                amountCents: res.amountCents,
                bonusCents: res.bonusCents,
              },
            });
          } else {
            const orderNumber =
              res.orderNumber != null
                ? String(res.orderNumber)
                : pending.orderNumber;
            setPaymentResult({ status: 'success', orderNumber });
          }
          void loadMemberData();
          stop();
        } else if (res.status === 'FAILED') {
          clearPendingPayment();
          if (pending.purpose === 'wallet_topup') {
            setTopUp({ result: { status: 'failed' } });
          } else {
            setPaymentResult({ status: 'failed' });
          }
          stop();
        }
      } catch {
        /* transient — keep polling */
      }
    };

    const start = () => {
      if (intervalId !== null) return;
      if (!readPendingPayment()) return;
      pollingStartedAt = Date.now();
      void tick();
      intervalId = window.setInterval(() => {
        void tick();
      }, POLL_INTERVAL_MS);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') start();
    };
    const onFocus = () => start();

    start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onFocus);
    };
  }, [profile, loadMemberData, resumeTick]);

  useEffect(() => {
    try {
      const u = new URL(window.location.href);
      const ref = u.searchParams.get('ref')?.trim();
      if (ref) sessionStorage.setItem(PENDING_REFERRAL_KEY, ref);
    } catch {
      /* ignore invalid URL */
    }
  }, [deepLinkTick]);

  const applyOtpResponseHint = useCallback(
    (res: { channel?: string; _devCode?: string }) => {
      if (res.channel === 'whatsapp') {
        setHint('Check WhatsApp for your verification code.');
      } else if (res.channel === 'email') {
        setHint('Check your email inbox for the verification code.');
      } else if (res.channel === 'mock' && res._devCode) {
        setHint(`Test mode (mock): your OTP is ${res._devCode}`);
      } else if (res._devCode) {
        setHint(`Dev mode: your code is ${res._devCode}`);
      } else {
        setHint('If you did not receive a code, contact support.');
      }
    },
    [],
  );

  const handlePhoneContinue = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setHint(null);
    setLoading(true);
    try {
      const { registered, hasPin, maskedEmail } = await lookupLogin(phone);
      if (registered && hasPin) {
        setStep('pin');
        setLoginPin('');
        return;
      }
      const purpose: OtpFlowPurpose =
        registered && !hasPin ? 'recovery' : 'register';
      setOtpFlowPurpose(purpose);
      setMaskedEmailHint(maskedEmail);
      setEmail('');
      setOtpExpiresAt(null);
      setStep('email');
      setCode('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  const handleEmailContinue = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setHint(null);
    setLoading(true);
    try {
      const res = await requestOtp(phone, otpFlowPurpose, email);
      setOtpExpiresAt(res.expiresAt ?? null);
      setStep('code');
      setCode('');
      applyOtpResponseHint(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPin = async () => {
    setError(null);
    setHint(null);
    setOtpFlowPurpose('recovery');
    setMaskedEmailHint(null);
    setEmail('');
    setOtpExpiresAt(null);
    setStep('email');
    setCode('');
  };

  const handleResendOtp = useCallback(async () => {
    if (loading) return;
    setError(null);
    setHint(null);
    setLoading(true);
    try {
      const res = await requestOtp(phone, otpFlowPurpose, email);
      setOtpExpiresAt(res.expiresAt ?? null);
      setCode('');
      applyOtpResponseHint(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend code');
    } finally {
      setLoading(false);
    }
  }, [applyOtpResponseHint, email, loading, otpFlowPurpose, phone]);

  const submitPinLoginWith = useCallback(
    async (pin: string) => {
      setError(null);
      setLoading(true);
      try {
        const { accessToken } = await loginWithPin(phone, pin);
        setToken(accessToken);
        setLoginPin('');
        await loadMemberData();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Login failed');
        setLoginPin('');
      } finally {
        setLoading(false);
      }
    },
    [phone, loadMemberData],
  );

  const onLoginPinChange = useCallback(
    (next: string) => {
      setLoginPin(next);
      if (next.length === 6) {
        void submitPinLoginWith(next);
      }
    },
    [submitPinLoginWith],
  );

  const handlePinSignInClick = useCallback(() => {
    if (loginPin.length !== 6) return;
    void submitPinLoginWith(loginPin);
  }, [loginPin, submitPinLoginWith]);

  const submitVerify = useCallback(
    async (codeValue: string) => {
      setError(null);
      setLoading(true);
      try {
        const pendingRef = sessionStorage.getItem(PENDING_REFERRAL_KEY)?.trim();
        const verified = await verifyOtp(phone, codeValue, {
          referralCode:
            otpFlowPurpose === 'register' ? pendingRef || undefined : undefined,
          email,
        });
        if (pendingRef && verified.purpose === 'register') {
          sessionStorage.removeItem(PENDING_REFERRAL_KEY);
        }
        setSetupToken(verified.setupToken);
        setOtpFlowPurpose(verified.purpose);
        setCode('');
        setNewPin('');
        setNewPinConfirm('');
        setSetPinPhase('first');
        setStep('setPin');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Verification failed');
      } finally {
        setLoading(false);
      }
    },
    [email, otpFlowPurpose, phone],
  );

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitVerify(code);
  };

  const onCodeChange = useCallback(
    (next: string) => {
      setCode(next);
      if (next.length === 6 && !loading) {
        void submitVerify(next);
      }
    },
    [loading, submitVerify],
  );

  const submitSetPinPair = useCallback(
    async (a: string, b: string) => {
      setError(null);
      if (a !== b) {
        setError('PIN entries do not match.');
        setNewPinConfirm('');
        return;
      }
      if (!/^\d{6}$/.test(a)) {
        setError('PIN must be exactly 6 digits.');
        return;
      }
      setLoading(true);
      try {
        const { accessToken } = await setInitialPin(setupToken, a, b);
        setToken(accessToken);
        setNewPin('');
        setNewPinConfirm('');
        setSetupToken('');
        setSetPinPhase('first');
        if (otpFlowPurpose === 'register' && signupMarketingOptIn) {
          // The account works either way; the member can opt in later in Profile.
          await updateMe({ marketingConsent: true }).catch(() => undefined);
        }
        await loadMemberData();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save PIN');
      } finally {
        setLoading(false);
      }
    },
    [setupToken, loadMemberData, otpFlowPurpose, signupMarketingOptIn],
  );

  const handleConsentToggle = async (next: boolean) => {
    if (savingConsent) return;
    setSavingConsent(true);
    setProfileMsg(null);
    try {
      setProfile(await updateMe({ marketingConsent: next }));
      setProfileMsg(next ? 'You will get offers and voucher news by email.' : 'Marketing emails turned off.');
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : 'Could not update email preference');
    } finally {
      setSavingConsent(false);
    }
  };

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    setSavingProfile(true);
    try {
      const updated = await updateMe({
        displayName: formName || undefined,
        email: formEmail || undefined,
        birthday: formBirthday || undefined,
      });
      setProfile(updated);
      setProfileMsg('Profile updated.');
      setEditingProfile(false);
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const buildInviteUrl = useCallback(() => {
    const code = profile?.referralCode?.trim();
    // An invite is for someone who does not have the app. In the shell
    // window.location.origin is the Capacitor origin — a real domain, but one
    // served from files inside the APK, so a link to it opens nothing for the
    // friend receiving it. Use the configured web host there instead.
    const base = isNative()
      ? publicWebOrigin()
      : `${window.location.origin}${window.location.pathname}`;
    return code ? `${base}?ref=${encodeURIComponent(code)}` : base;
  }, [profile?.referralCode]);

  const handleShare = async () => {
    const shareText = 'Join me on Moja Member app for rewards and vouchers!';
    const shareUrl = buildInviteUrl();
    try {
      if (navigator.share) {
        await navigator.share({
          title: 'Moja Member',
          text: shareText,
          url: shareUrl,
        });
      } else {
        await navigator.clipboard.writeText(`${shareText} ${shareUrl}`);
        setProfileMsg('Invite link copied to clipboard.');
        setShareOpen(true);
      }
    } catch {
      setProfileMsg('Unable to share right now.');
      setShareOpen(true);
    }
  };

  // Terms and Privacy live on the website. Inside the shell they have to open
  // in a Custom Tab: letting the WebView navigate would replace the app with a
  // web page and strand the session behind it, the same problem the payment
  // redirect has.
  const handleLegalLink = useCallback(
    (e: ReactMouseEvent<HTMLAnchorElement>) => {
      if (!isNative()) return;
      e.preventDefault();
      void openExternalUrl(e.currentTarget.href);
    },
    [],
  );

  const handleLogout = () => {
    // Stop notifying this phone before the token goes, or a shared device keeps
    // showing the previous member's orders. Sent while the session is still
    // valid; not awaited, since sign-out must not wait on the network.
    const device = pushTokenRef.current;
    if (device) {
      void unregisterPushDevice(device);
      pushTokenRef.current = null;
    }
    void clearDeliveredPushes();

    clearToken();
    setProfile(null);
    setRewardsData(null);
    setStep('phone');
    setEmail('');
    setMaskedEmailHint(null);
    setLoginPin('');
    setCode('');
    setNewPin('');
    setNewPinConfirm('');
    setSetPinPhase('first');
    setSetupToken('');
    setHint(null);
    setError(null);
    setTab('home');
    setShareOpen(false);
  };

  const memberName = useMemo(
    () => profile?.displayName?.trim() || 'Member',
    [profile?.displayName],
  );

  const profilePersonalIncomplete = useMemo(() => {
    if (!profile) return false;
    const nameOk = Boolean(profile.displayName?.trim());
    const emailOk = Boolean(profile.email?.trim());
    const birthdayOk = Boolean(profile.birthday?.trim());
    return !nameOk || !emailOk || !birthdayOk;
  }, [profile]);

  // Open the editor automatically for first-time / incomplete profiles, but
  // keep saved profiles read-only until the member taps Edit.
  useEffect(() => {
    if (!profile) return;
    const complete =
      Boolean(profile.displayName?.trim()) &&
      Boolean(profile.email?.trim()) &&
      Boolean(profile.birthday?.trim());
    setEditingProfile(!complete);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-evaluate on identity change
  }, [profile?.id]);

  const birthdayDisplay = useMemo(() => {
    const raw = profile?.birthday?.trim();
    if (!raw) return '';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;
    return d.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }, [profile?.birthday]);

  const memberInitial = useMemo(
    () => (memberName.trim()[0] ?? 'M').toUpperCase(),
    [memberName],
  );

  const walletCreditsLabel = useMemo(() => {
    const cents = profile?.storedWallet?.currentWalletBalance ?? 0;
    return `RM ${(cents / 100).toFixed(2)}`;
  }, [profile?.storedWallet?.currentWalletBalance]);

  const referralCount = profile?.referralCount ?? 0;

  const pointsBalance = rewardsData?.wallet.pointsBalance ?? 0;
  // The tier is judged on everything the member has earned, not on what is left
  // to spend — so redeeming points never moves them down a tier.
  const lifetimePoints = Math.max(rewardsData?.wallet.lifetimePoints ?? 0, pointsBalance);
  const tierProgress = useMemo(
    () => pointsTierProgress(lifetimePoints),
    [lifetimePoints],
  );
  const { pointsToNext, progressPct } = tierProgress;

  const normalizedTierKey = useMemo(() => {
    if (rewardsData) return POINT_TIER_KEYS[tierProgress.activeTierIndex];
    const raw = (profile?.memberTier ?? 'silver').trim().toLowerCase();
    if (raw.includes('plat')) return 'platinum';
    if (raw.includes('gold')) return 'gold';
    return 'silver';
  }, [rewardsData, tierProgress.activeTierIndex, profile?.memberTier]);

  const tierDisplayName =
    POINT_TIER_LABELS[POINT_TIER_KEYS.indexOf(normalizedTierKey)];

  const memberSince = useMemo(() => {
    const raw = profile?.createdAt;
    if (!raw) return null;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  }, [profile?.createdAt]);

  const confirmRedeem = async () => {
    if (!redeemTarget || redeemBusy) return;
    setRedeemBusy(true);
    setRedeemError(null);
    try {
      const result = await redeemRewardForCode(redeemTarget.id);
      // Name it after the reward the member picked, not the voucher campaign behind it.
      result.title = redeemTarget.title;
      setRedeemTarget(null);
      setCodeCopied(false);
      setRedeemedCode(result);
      // New balance, and the new voucher in the wallet.
      await loadMemberData().catch(() => undefined);
    } catch (err) {
      setRedeemError(err instanceof Error ? err.message : 'Could not redeem this reward.');
    } finally {
      setRedeemBusy(false);
    }
  };

  const copyRedeemedCode = async () => {
    if (!redeemedCode) return;
    // Falls back to the old copy method where the clipboard API is blocked.
    setCodeCopied(await copyText(redeemedCode.code));
  };

  const voucherItems = rewardsData?.vouchers ?? [];
  const visibleVouchers = voucherItems.filter((v) => {
    const status = String(v.status || '').toUpperCase();
    if (voucherTab === 'ACTIVE') return status === 'ISSUED' || status === 'ACTIVE';
    if (voucherTab === 'USED') return status === 'REDEEMED' || status === 'USED';
    return status === 'EXPIRED';
  });

  const normalizedRewards = (rewardsData?.rewards ?? []).map((r) => {
    const rawCategory = String(r.rewardCategory || '').trim().toLowerCase();
    const isDrinks = rawCategory.includes('drink') || rawCategory.includes('beverage');
    const isFood = rawCategory.includes('food') || rawCategory.includes('cake') || rawCategory.includes('bakery');
    const category: RewardFilter = isDrinks ? 'drinks' : isFood ? 'food' : 'food';
    return { ...r, category, imageUrl: r.imageUrl || '' };
  });
  const filteredRewards = normalizedRewards.filter((r) => {
    if (rewardFilter !== 'all' && r.category !== rewardFilter) return false;
    const q = rewardQuery.trim().toLowerCase();
    if (!q) return true;
    return `${r.title} ${r.description ?? ''} ${r.rewardCategory ?? ''}`.toLowerCase().includes(q);
  });

  const activeVouchersCount = useMemo(
    () =>
      voucherItems.filter((v) => {
        const status = String(v.status || '').toUpperCase();
        return status === 'ISSUED' || status === 'ACTIVE';
      }).length,
    [voucherItems],
  );

  useEffect(() => {
    let alive = true;
    // SalesPlay member IDs have no leading "+", so strip it from the phone number
    const p = profile?.phoneE164?.trim().replace(/^\+/, '');
    if (!p) {
      setPhoneQrUrl(null);
      return;
    }
    toDataURL(p, { margin: 1, width: 220, color: { dark: '#2B2B2B', light: '#ffffff' } })
      .then((url: string) => {
        if (alive) setPhoneQrUrl(url);
      })
      .catch(() => {
        if (alive) setPhoneQrUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [profile?.phoneE164]);

  // ——— Android hardware / gesture back ————————————————————————————
  // There is no router to walk, so back is resolved against the UI itself:
  // the top overlay, then whatever screen registered a handler (the shop
  // flow), then the tab bar, and only then the app exits.
  const closeTopOverlay = useCallback((): boolean => {
    if (redeemedCode) {
      setRedeemedCode(null);
      return true;
    }
    if (redeemTarget) {
      setRedeemTarget(null);
      return true;
    }
    if (paymentResult) {
      setPaymentResult(null);
      return true;
    }
    if (topUp) {
      setTopUp(null);
      return true;
    }
    if (authOverlayOpen) {
      setAuthOverlayOpen(false);
      return true;
    }
    return false;
  }, [redeemedCode, redeemTarget, paymentResult, topUp, authOverlayOpen]);
  useBackHandler(true, closeTopOverlay, BACK_PRIORITY.overlay);

  // Leaving the app is the one thing back must not do by accident, so the
  // home tab asks for a second press rather than closing on the first.
  const [exitPromptAt, setExitPromptAt] = useState<number | null>(null);
  useEffect(() => {
    if (exitPromptAt == null) return;
    const t = window.setTimeout(() => setExitPromptAt(null), EXIT_PROMPT_MS);
    return () => window.clearTimeout(t);
  }, [exitPromptAt]);

  // The platform subscription is created once, so it reads the current screen
  // through a ref rather than closing over stale state.
  const backExhausted = useRef<() => void>(() => {});
  useEffect(() => {
    backExhausted.current = () => {
      if (tab !== 'home') {
        setTab('home');
        return;
      }
      if (exitPromptAt != null && Date.now() - exitPromptAt < EXIT_PROMPT_MS) {
        void exitApp();
        return;
      }
      setExitPromptAt(Date.now());
    };
  }, [tab, exitPromptAt]);

  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void startBackButton(() => backExhausted.current()).then((d) => {
      if (cancelled) d();
      else dispose = d;
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  // Merges parameters onto the app's own address and replays the query-string
  // handling above, so an App Link, a tapped notification and a cold start from
  // the same URL all take one code path instead of each having its own routing.
  const applyIncomingParams = useCallback(
    (params: Iterable<[string, string]>) => {
      try {
        const target = new URL(window.location.href);
        for (const [key, value] of params) {
          target.searchParams.set(key, value);
        }
        window.history.replaceState(
          {},
          '',
          `${target.pathname}${target.search}`,
        );
      } catch {
        /* ignore an unparseable link */
      }
      setDeepLinkTick((t) => t + 1);
    },
    [],
  );

  // App Links for our own hostname: a payment return, or a referral invite
  // opened by someone who already has the app.
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void startDeepLinks((url) => {
      applyIncomingParams(url.searchParams);
    }).then((d) => {
      if (cancelled) d();
      else dispose = d;
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [applyIncomingParams]);

  // Push notifications. Three things happen here, all native-only:
  //
  //  - the FCM token arrives (and arrives again whenever FCM rotates it), and
  //    is registered against the signed-in member;
  //  - a tapped notification replays its `data` as query parameters, which is
  //    what lands the member on the order it is about;
  //  - a member who has already allowed notifications is re-registered on
  //    launch, since a reinstall or a cleared app gives a fresh token.
  //
  // Permission is not requested here — see the order-paid effect below.
  useEffect(() => {
    if (!profile) return;
    let dispose: (() => void) | undefined;
    let cancelled = false;

    void startPushRegistration({
      onToken: (token) => {
        pushTokenRef.current = token;
        void appVersionLabel().then((appVersion) =>
          registerPushDevice({ token, platform: pushPlatform(), appVersion }),
        );
      },
      onTap: (data) => {
        applyIncomingParams(Object.entries(data));
      },
    }).then((d) => {
      if (cancelled) d();
      else dispose = d;
    });

    // Re-register an install the member has already said yes to. `register()`
    // is what makes FCM hand us the token, and it has to be called every launch.
    void pushPermission().then((state) => {
      if (!cancelled && state === 'granted') void requestPushPermission();
    });

    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [profile, applyIncomingParams]);

  // Asks about notifications once the member has actually placed an order —
  // the moment the app has just promised to tell them when it is ready, which
  // is the only moment the request makes sense. Asking on first launch, before
  // there is anything to be notified about, is what gets it refused.
  useEffect(() => {
    if (!isNative()) return;
    if (!profile) return;
    if (paymentResult?.status !== 'success') return;
    let cancelled = false;

    void (async () => {
      const asked = await readPersisted(PUSH_ASKED_KEY);
      if (cancelled || asked) return;
      const state = await pushPermission();
      if (cancelled || state !== 'prompt') return;
      // Recorded before the dialog, not after: if the member dismisses it or
      // the app is killed mid-dialog, we must still not ask on every order.
      await writePersisted(PUSH_ASKED_KEY, '1');
      await requestPushPermission();
    })();

    return () => {
      cancelled = true;
    };
  }, [profile, paymentResult?.status]);

  // Coming back from a payment Custom Tab produces no deep link at all if the
  // member simply swiped it away, and a WebView under a tab does not always
  // fire focus/visibilitychange. The pending-payment poll is the safety net
  // for the whole payment flow, so make sure resuming always restarts it.
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void onAppResume(() => setResumeTick((t) => t + 1)).then((d) => {
      if (cancelled) d();
      else dispose = d;
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  // React has painted by now; drop the native splash (see capacitor.config.ts).
  useEffect(() => {
    void hideSplashScreen();
  }, []);

  return (
    <div className="app">
      {exitPromptAt != null && (
        <div className="exitToast" role="status">
          Press back again to exit
        </div>
      )}
      {authOverlayOpen && (
        <main className="authMain" role="dialog" aria-modal="true" aria-label="Sign in">
          <div className="authGlass">
            <button
              type="button"
              className="authOverlayClose"
              aria-label="Close and continue browsing"
              onClick={closeAuthOverlay}
            >
              ×
            </button>
            <AuthBrand />

            {step === 'phone' && (
              <section className="authCard authCardPin">
                <div className="authLayout">
                  <AuthHero icon="phone" />
                  <h1 className="authTitle">Welcome to Moja</h1>
                  <p className="authSub">
                    Sign in or create an account to unlock rewards, vouchers and your Moja Maison perks.
                  </p>
                  {sessionExpired && (
                    <p className="authNotice" role="status">
                      Your session has expired. Please log in again.
                    </p>
                  )}
                  <form onSubmit={handlePhoneContinue} className="authForm">
                    {sessionStorage.getItem(PENDING_REFERRAL_KEY) ? (
                      <p className="authInvite">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                        </svg>
                        <span>
                          You opened an invite link — your friend earns referral credit after you verify and set your PIN.
                        </span>
                      </p>
                    ) : null}
                    <label htmlFor="phone" className="authLabel">Phone number</label>
                    <div className={`authPhoneField${loading ? ' disabled' : ''}`}>
                      <span className="authPhonePrefix" aria-hidden>📱</span>
                      <input
                        id="phone"
                        type="tel"
                        inputMode="tel"
                        autoComplete="tel"
                        placeholder="6013 345 1345"
                        value={phone}
                        onChange={(ev) => setPhone(ev.target.value)}
                        required
                        disabled={loading}
                        className="authPhoneInput"
                      />
                    </div>
                    {error && <p className="err authErr">{error}</p>}
                    <button type="submit" className="authPrimary" disabled={loading}>
                      {loading ? 'Checking…' : (
                        <>
                          <span>Continue</span>
                          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden>
                            <path d="M5 12h14M13 5l7 7-7 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </>
                      )}
                    </button>
                    <p className="authTrust">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                        <rect x="4" y="10" width="16" height="11" rx="2" />
                        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
                      </svg>
                      New sign-ins use a one-time code sent to your email.
                    </p>
                  </form>
                </div>
              </section>
            )}

            {step === 'pin' && (
              <section className="authCard authCardPin">
                <div className="authLayout">
                  <AuthBackLink
                    onClick={() => {
                      setStep('phone');
                      setLoginPin('');
                      setError(null);
                    }}
                    disabled={loading}
                  />
                  <AuthHero icon="lock" />
                  <h1 className="authTitle">Enter your PIN</h1>
                  <p className="authSub">
                    6-digit login PIN
                    {phone.trim() ? (
                      <>
                        {' '}for <strong className="authSubStrong">{phone.trim()}</strong>
                      </>
                    ) : null}
                  </p>
                  <OtpBoxes
                    id="loginPinInput"
                    value={loginPin}
                    onChange={onLoginPinChange}
                    autoFocus
                    disabled={loading}
                    ariaLabel="6-digit PIN"
                  />
                  {error && <p className="err authErr">{error}</p>}
                  <button
                    type="button"
                    className="authPrimary"
                    onClick={handlePinSignInClick}
                    disabled={loading || loginPin.length !== 6}
                  >
                    {loading ? 'Signing in…' : 'Sign in'}
                  </button>
                  <button
                    type="button"
                    className="authSecondary"
                    onClick={() => void handleForgotPin()}
                    disabled={loading}
                  >
                    Forgot PIN? Use email OTP
                  </button>
                  <p className="authHelper">
                    Use your registered email to verify and set a new PIN.
                  </p>
                </div>
              </section>
            )}

            {step === 'email' && (
              <section className="authCard authCardPin">
                <div className="authLayout">
                  <AuthBackLink
                    onClick={() => {
                      setStep(otpFlowPurpose === 'recovery' ? 'pin' : 'phone');
                      setError(null);
                      setHint(null);
                    }}
                    disabled={loading}
                  />
                  <AuthHero icon="chat" />
                  <h1 className="authTitle">Verify with email</h1>
                  <p className="authSub">
                    Enter the email for{' '}
                    <strong className="authSubStrong">{phone.trim()}</strong> to receive a 6-digit verification code.
                  </p>
                  {maskedEmailHint ? (
                    <p className="authHint">Registered email hint: {maskedEmailHint}</p>
                  ) : null}
                  <form onSubmit={handleEmailContinue} className="authForm">
                    <label htmlFor="email-otp" className="authLabel">Email address</label>
                    <div className={`authPhoneField${loading ? ' disabled' : ''}`}>
                      <span className="authPhonePrefix" aria-hidden>✉️</span>
                      <input
                        id="email-otp"
                        type="email"
                        autoComplete="email"
                        placeholder="you@email.com"
                        value={email}
                        onChange={(ev) => setEmail(ev.target.value)}
                        required
                        disabled={loading}
                        className="authPhoneInput"
                      />
                    </div>
                    {error && <p className="err authErr">{error}</p>}
                    <button type="submit" className="authPrimary" disabled={loading}>
                      {loading ? 'Sending code…' : 'Send code'}
                    </button>
                  </form>
                </div>
              </section>
            )}

            {step === 'code' && (
              <section className="authCard authCardPin">
                <div className="authLayout">
                  <AuthBackLink
                    onClick={() => {
                      setStep('email');
                      setCode('');
                      setError(null);
                    }}
                    disabled={loading}
                  />
                  <AuthStepDots step={1} total={otpFlowPurpose === 'recovery' ? 2 : 2} />
                  <AuthHero icon="chat" />
                  <h1 className="authTitle">Enter verification code</h1>
                  <p className="authSub">
                    We sent a 6-digit code to{' '}
                    <strong className="authSubStrong">{email.trim() || 'your email'}</strong>.
                  </p>
                  {hint && <p className="authHint">{hint}</p>}
                  <form onSubmit={handleVerify} className="authForm">
                    <OtpBoxes
                      id="otpCodeInput"
                      value={code}
                      onChange={onCodeChange}
                      autoFocus
                      disabled={loading}
                      ariaLabel="OTP code"
                    />
                    <div className="authOtpMeta">
                      {otpCountdownLabel != null && (
                        <span
                          className={`otpTimer${otpSecondsLeft === 0 ? ' otpTimerExpired' : ''}`}
                          aria-live="polite"
                        >
                          {otpSecondsLeft === 0 ? 'Code expired' : `Code expires in ${otpCountdownLabel}`}
                        </span>
                      )}
                      <span className="otpResend">
                        Didn't receive it?
                        <button
                          type="button"
                          className="otpResendBtn"
                          onClick={() => void handleResendOtp()}
                          disabled={loading || (otpSecondsLeft != null && otpSecondsLeft > 0)}
                        >
                          Resend code
                        </button>
                      </span>
                    </div>
                    {error && <p className="err authErr">{error}</p>}
                    <button
                      type="submit"
                      className="authPrimary"
                      disabled={loading || code.length !== 6}
                    >
                      {loading ? 'Verifying…' : 'Verify & continue'}
                    </button>
                  </form>
                </div>
              </section>
            )}

            {step === 'setPin' && (
              <section className="authCard authCardPin">
                <div className="authLayout">
                  <AuthBackLink
                    label={setPinPhase === 'confirm' ? 'Edit PIN' : 'Back'}
                    onClick={() => {
                      if (setPinPhase === 'confirm') {
                        setSetPinPhase('first');
                        setNewPinConfirm('');
                        setError(null);
                      } else {
                        setStep('code');
                        setNewPin('');
                        setNewPinConfirm('');
                        setSetPinPhase('first');
                        setError(null);
                      }
                    }}
                    disabled={loading}
                  />
                  <AuthStepDots step={2} total={2} />
                  <AuthHero icon="shield" />
                  <h1 className="authTitle">
                    {setPinPhase === 'first'
                      ? otpFlowPurpose === 'recovery'
                        ? 'Create a new PIN'
                        : 'Create your PIN'
                      : 'Confirm your PIN'}
                  </h1>
                  <p className="authSub">
                    {setPinPhase === 'first'
                      ? 'Choose 6 digits. You will use this for quick sign-in instead of requesting a code each time.'
                      : 'Re-enter the same 6 digits to confirm.'}
                  </p>
                  <div className="authPhaseDots" aria-hidden>
                    <span className={`authPhaseDot${setPinPhase === 'first' ? ' active' : ' done'}`} />
                    <span className={`authPhaseDot${setPinPhase === 'confirm' ? ' active' : ''}`} />
                  </div>
                  <OtpBoxes
                    key={setPinPhase}
                    id="setPinInput"
                    name={setPinPhase === 'first' ? 'newPin' : 'newPinConfirm'}
                    value={setPinPhase === 'first' ? newPin : newPinConfirm}
                    onChange={(next) => {
                      if (setPinPhase === 'first') {
                        setNewPin(next);
                        if (next.length === 6) setSetPinPhase('confirm');
                      } else {
                        setNewPinConfirm(next);
                        if (next.length === 6) {
                          void submitSetPinPair(newPinRef.current, next);
                        }
                      }
                    }}
                    autoFocus
                    disabled={loading}
                    ariaLabel="6-digit PIN"
                  />
                  {error && <p className="err authErr">{error}</p>}
                  {otpFlowPurpose === 'register' ? (
                    <label className="consentRow">
                      <input
                        type="checkbox"
                        checked={signupMarketingOptIn}
                        onChange={(e) => setSignupMarketingOptIn(e.target.checked)}
                        disabled={loading}
                      />
                      <span>Email me offers and voucher news. You can turn this off anytime in Profile.</span>
                    </label>
                  ) : null}
                  <button
                    type="button"
                    className="authPrimary"
                    onClick={() => {
                      if (setPinPhase === 'first') {
                        if (newPin.length === 6) setSetPinPhase('confirm');
                      } else {
                        if (newPinConfirm.length === 6) {
                          void submitSetPinPair(newPinRef.current, newPinConfirm);
                        }
                      }
                    }}
                    disabled={
                      loading ||
                      (setPinPhase === 'first' ? newPin.length !== 6 : newPinConfirm.length !== 6)
                    }
                  >
                    {loading
                      ? 'Saving…'
                      : setPinPhase === 'first'
                        ? 'Next'
                        : 'Confirm PIN'}
                  </button>
                  <p className="authHelper">
                    Tip: avoid obvious patterns like 123456 or your birth year.
                  </p>
                </div>
              </section>
            )}

            <p className="authLegal">
              By continuing you agree to our{' '}
              <a
                href={legalPageUrl('/terms')}
                className="authLegalLink"
                onClick={handleLegalLink}
              >
                Terms
              </a>{' '}
              and{' '}
              <a
                href={legalPageUrl('/privacy')}
                className="authLegalLink"
                onClick={handleLegalLink}
              >
                Privacy Policy
              </a>
              .
            </p>
          </div>
        </main>
      )}

      <div className="pmShell">
        <main className="pmContent">
            {tab === 'home' && (
              <>
                <header className="pmTopBar">
                  <h2>{profile ? `Hi ${memberName}` : 'Welcome to Moja'}</h2>
                  {profile ? (
                    <>
                      <button type="button" className="iconBtn" onClick={() => setMemberQrOpen(true)} aria-label="Show my member QR">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <rect x="3" y="3" width="7" height="7" rx="1" />
                          <rect x="14" y="3" width="7" height="7" rx="1" />
                          <rect x="3" y="14" width="7" height="7" rx="1" />
                          <path d="M14 14h3v3" />
                          <path d="M21 14v7h-7" />
                          <path d="M18 18h.01" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="iconBtn"
                        style={{ position: 'relative' }}
                        onClick={() => {
                          setShopInitialScreen('cart');
                          setTab('shop');
                        }}
                        aria-label={cartItemCount > 0 ? `Shopping cart, ${cartItemCount} item${cartItemCount === 1 ? '' : 's'}` : 'Shopping cart'}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
                          <path d="M6 2h12l1.5 4H4.5z" />
                          <path d="M4 6h16v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
                          <path d="M9 11h6" />
                        </svg>
                        {cartItemCount > 0 ? (
                          <span className="shopCartBadge">{cartItemCount > 99 ? '99+' : cartItemCount}</span>
                        ) : null}
                      </button>
                    </>
                  ) : (
                    <button type="button" className="pmSignInPill" onClick={() => openAuthOverlay('manual')}>
                      Sign in
                    </button>
                  )}
                </header>

                {profile ? (
                  <div className="homeSummaryRow homeStatRow">
                    <button
                      type="button"
                      className="pmCard homeSummaryCard"
                      onClick={() => setMemberQrOpen(true)}
                      aria-label={`${tierDisplayName} member, ${pointsBalance.toLocaleString()} points. Show my member QR`}
                    >
                      <span className="homeSummaryIcon homeSummaryIcon--reward" aria-hidden>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <rect x="3" y="8" width="18" height="13" rx="1" />
                          <path d="M12 8v13" />
                          <path d="M3 12h18" />
                          <path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5z" />
                        </svg>
                      </span>
                      <span className="homeSummaryText">
                        <span className="homeSummaryLabel">Points</span>
                        <span className="homeSummaryValue">{pointsBalance.toLocaleString()}</span>
                      </span>
                    </button>
                    {SHOW_VOUCHERS && (
                      <button
                        type="button"
                        className="pmCard homeSummaryCard"
                        onClick={() => {
                          setPerksSub('vouchers');
                          setTab('perks');
                        }}
                        aria-label={`My vouchers, ${activeVouchersCount} active`}
                      >
                        <span className="homeSummaryIcon homeSummaryIcon--voucher" aria-hidden>
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="3" y="7" width="18" height="13" rx="2" />
                            <path d="M3 11h18" />
                            <path d="M9 15l2 2 4-4" />
                          </svg>
                        </span>
                        <span className="homeSummaryText">
                          <span className="homeSummaryLabel">Vouchers</span>
                          <span className="homeSummaryValue">{activeVouchersCount}</span>
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="pmCard homeSummaryCard"
                      onClick={() => setShareOpen(true)}
                      aria-label={`My referrals, ${referralCount} joined. Invite friends`}
                    >
                      <span className="homeSummaryIcon homeSummaryIcon--referral" aria-hidden>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <circle cx="9" cy="8" r="3" />
                          <path d="M3 20a6 6 0 0 1 12 0" />
                          <path d="M16 11a3 3 0 1 0-1-5.8" />
                          <path d="M21 20a6 6 0 0 0-5-5.9" />
                        </svg>
                      </span>
                      <span className="homeSummaryText">
                        <span className="homeSummaryLabel">Referrals</span>
                        <span className="homeSummaryValue">{referralCount}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="pmCard homeSummaryCard"
                      onClick={() => setTopUp({ result: null })}
                      aria-label={`Credits ${walletCreditsLabel}. Top up`}
                    >
                      <span className="homeSummaryIcon homeSummaryIcon--credit" aria-hidden>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <rect x="2" y="6" width="20" height="13" rx="2" />
                          <path d="M2 10h20" />
                          <path d="M6 15h4" />
                        </svg>
                      </span>
                      <span className="homeSummaryText">
                        <span className="homeSummaryLabel">Credits</span>
                        <span className="homeSummaryValue">{walletCreditsLabel}</span>
                      </span>
                    </button>
                  </div>
                ) : (
                  <div className="quickActionsRow">
                    <QuickAction
                      tone="a"
                      label="Shop"
                      onClick={() => setTab('shop')}
                      icon={
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M6 2h12l1.5 4H4.5z" />
                          <path d="M4 6h16v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
                          <path d="M9 11h6" />
                        </svg>
                      }
                    />
                    <QuickAction
                      tone="b"
                      label="Rewards"
                      onClick={() => {
                        setPerksSub('rewards');
                        setTab('perks');
                      }}
                      icon={
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <rect x="3" y="8" width="18" height="13" rx="1" />
                          <path d="M12 8v13" />
                          <path d="M3 12h18" />
                          <path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5z" />
                        </svg>
                      }
                    />
                    {SHOW_VOUCHERS && (
                      <QuickAction
                        tone="a"
                        label="Vouchers"
                        onClick={() => {
                          setPerksSub('vouchers');
                          setTab('perks');
                        }}
                        icon={
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <rect x="3" y="7" width="18" height="13" rx="2" />
                            <path d="M3 11h18" />
                            <path d="M9 15l2 2 4-4" />
                          </svg>
                        }
                      />
                    )}
                    <QuickAction
                      tone="b"
                      label="Orders"
                      onClick={() => setTab('orders')}
                      icon={
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
                          <rect x="9" y="3" width="6" height="4" rx="1" />
                          <path d="M9 12h6M9 16h6" />
                        </svg>
                      }
                    />
                  </div>
                )}

                <AdCarousel slides={adSlides} />

                {!profile && (
                  <button
                    type="button"
                    className="homeMembershipBanner"
                    onClick={() => openAuthOverlay('manual')}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <circle cx="12" cy="8" r="6" />
                      <path d="M8 13l-2 8 6-3 6 3-2-8" />
                    </svg>
                    <span className="homeMembershipBannerText">
                      Sign in to start earning points on every order
                    </span>
                    <span className="homeMembershipBannerLink">Join free →</span>
                  </button>
                )}

                <InstallBanner />

                {popularItems.length > 0 && (
                  <section>
                    <div className="popularHeader">
                      <h3>Popular this week</h3>
                      <button
                        type="button"
                        className="popularMore"
                        onClick={() => setTab('shop')}
                      >
                        See all
                      </button>
                    </div>
                    <div className="popularGrid">
                      {popularItems.map((item) => {
                        const img = item.imageUrl || '';
                        const price = Number.isFinite(item.basePriceCents)
                          ? `RM ${(item.basePriceCents / 100).toFixed(2)}`
                          : '';
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="popularGridCard"
                            onClick={() => setTab('shop')}
                          >
                            <span
                              className="popularGridImage"
                              style={
                                img
                                  ? {
                                      backgroundImage: `url(${img})`,
                                      backgroundPosition: `${item.imageOffsetX ?? 50}% ${item.imageOffsetY ?? 50}%`,
                                    }
                                  : undefined
                              }
                              aria-hidden
                            />
                            <span className="popularGridBody">
                              <span className="popularGridName">{item.name}</span>
                              {price ? <span className="popularGridPrice">{price}</span> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}
              </>
            )}

            {tab === 'perks' && !profile && (
              <>
                <header className="pmTopBar">
                  <h2>Rewards</h2>
                </header>
                <SignInPrompt
                  title="Sign in to see your vouchers & rewards"
                  body="Members earn points on every order and unlock exclusive vouchers."
                  onSignIn={() => openAuthOverlay('manual')}
                />
              </>
            )}

            {tab === 'perks' && profile && (
              <>
                <header className="pmTopBar">
                  <h2>Rewards</h2>
                </header>
                {SHOW_VOUCHERS && (
                  <div className="tabsRow">
                    <button
                      type="button"
                      className={perksSub === 'vouchers' ? 'chip active' : 'chip'}
                      onClick={() => setPerksSub('vouchers')}
                    >
                      Vouchers
                    </button>
                    <button
                      type="button"
                      className={perksSub === 'rewards' ? 'chip active' : 'chip'}
                      onClick={() => setPerksSub('rewards')}
                    >
                      Redeem
                    </button>
                  </div>
                )}
                {SHOW_VOUCHERS && perksSub === 'vouchers' ? (
                  <>
                    <p className="caption" style={{ margin: '6px 0 0' }}>
                      Your <strong>issued</strong> vouchers (added to your wallet). They are not the same as the points catalog under Redeem.
                    </p>
                    <div className="tabsRow" style={{ marginTop: 8 }}>
                      {(['ACTIVE', 'USED', 'EXPIRED'] as VoucherTab[]).map((vt) => (
                        <button
                          key={vt}
                          type="button"
                          className={voucherTab === vt ? 'chip active' : 'chip'}
                          onClick={() => setVoucherTab(vt)}
                        >
                          {vt === 'ACTIVE' ? 'Active' : vt === 'USED' ? 'Used' : 'Expired'}
                        </button>
                      ))}
                    </div>
                    <div className="voucherList">
                      {visibleVouchers.map((v) => (
                        <VoucherCard
                          key={v.id}
                          title={v.definition.title}
                          conditions={v.definition.description || ''}
                          value={voucherValueLabel(v.definition)}
                          minSpend={
                            v.definition.minSpendSen
                              ? `Min. spend ${formatRmCents(v.definition.minSpendSen)}`
                              : // "No minimum" only reads right next to a stated value.
                                voucherValueLabel(v.definition)
                                ? 'No minimum spend'
                                : ''
                          }
                          code={v.definition.code}
                          expiry={v.expiresAt ? v.expiresAt.slice(0, 10) : '-'}
                          status={v.status}
                        />
                      ))}
                      {!visibleVouchers.length && (
                        <Card>
                          <p className="caption">No vouchers in this section.</p>
                        </Card>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="caption" style={{ margin: '6px 0 0' }}>
                      Redeem with <strong>points</strong> when the store lists an item here. Cash or rebate vouchers you receive appear under <strong>Vouchers</strong> after they are issued to you.
                    </p>
                    <Card>
                      <input
                        className="searchInput"
                        placeholder="Search rewards"
                        value={rewardQuery}
                        onChange={(e) => setRewardQuery(e.target.value)}
                      />
                      <div className="chips">
                        {(['all', 'food', 'drinks'] as RewardFilter[]).map((f) => (
                          <button
                            key={f}
                            type="button"
                            className={rewardFilter === f ? 'chip active' : 'chip'}
                            onClick={() => setRewardFilter(f)}
                          >
                            {f === 'all' ? 'All' : f === 'food' ? 'Food' : 'Drinks'}
                          </button>
                        ))}
                      </div>
                    </Card>
                    <div className="rewardsGrid">
                      {filteredRewards.map((r) => (
                        <RewardCard
                          key={r.id}
                          title={r.title}
                          code={r.code}
                          points={r.pointsCost ?? 0}
                          viaCode={r.redeemVia === 'code'}
                          pointsBalance={pointsBalance}
                          minSpendSen={r.minSpendSen}
                          onRedeem={() => {
                            if (r.redeemVia === 'code') {
                              setRedeemError(null);
                              setRedeemTarget({ id: r.id, title: r.title, points: r.pointsCost ?? 0 });
                            } else {
                              setRedeemCheckoutNoticeOpen(true);
                            }
                          }}
                        />
                      ))}
                      {!filteredRewards.length && (
                        <Card>
                          <p className="caption">No rewards match your search.</p>
                        </Card>
                      )}
                    </div>
                  </>
                )}
              </>
            )}

            {tab === 'shop' && (
              <ShopFlow
                pointsBalance={pointsBalance}
                memberRewards={rewardsData}
                initialScreen={shopInitialScreen}
                onInitialScreenApplied={() => setShopInitialScreen(null)}
                isAuthenticated={Boolean(profile)}
                onRequireAuth={() => openAuthOverlay('checkout')}
                authResumeSignal={authResumeSignal}
                creditsBalanceCents={profile?.storedWallet?.currentWalletBalance ?? 0}
                memberName={profile?.displayName}
                memberPhone={profile?.phoneE164}
                onCreditsChanged={() => void loadMemberData().catch(() => undefined)}
              />
            )}

            {tab === 'orders' && !profile && (
              <>
                <header className="pmTopBar">
                  <h2>Orders</h2>
                </header>
                <SignInPrompt
                  title="Sign in to view your orders"
                  body="Your order history and pickup codes appear here once you're signed in."
                  onSignIn={() => openAuthOverlay('manual')}
                />
              </>
            )}

            {tab === 'orders' && profile && (
              <OrdersTab
                active={tab === 'orders'}
                onGoToShop={() => setTab('shop')}
                onCreditsChanged={() => void loadMemberData().catch(() => undefined)}
              />
            )}

            {tab === 'account' && !profile && (
              <>
                <header className="pmTopBar">
                  <h2>Account</h2>
                </header>
                <Card className="accountGuestCard">
                  <h3 className="signInPromptTitle">You're browsing as a guest</h3>
                  <p className="caption" style={{ margin: '4px 0 14px' }}>
                    Sign in to save your cart across visits, earn points, collect vouchers, and track your orders.
                  </p>
                  <ul className="accountGuestBenefits">
                    <li>Earn points on every purchase</li>
                    <li>
                      Reach Gold at {POINT_TIER_THRESHOLDS[1].toLocaleString()} pts for{' '}
                      {POINT_TIER_EARN[1]} points, and Platinum at{' '}
                      {POINT_TIER_THRESHOLDS[2].toLocaleString()} pts for {POINT_TIER_EARN[2]}
                    </li>
                    <li>Get member-only vouchers &amp; rewards</li>
                    <li>Track your order history</li>
                  </ul>
                  <button type="button" className="rowAction primary" onClick={() => openAuthOverlay('manual')}>
                    Sign in / Create account
                  </button>
                </Card>
              </>
            )}

            {tab === 'account' && profile && (
              <>
                <header className="pmTopBar">
                  <h2>Account</h2>
                </header>
                <Card className={`accountHeroCard accountHeroCard--${normalizedTierKey}`}>
                  <div className="accountHeroTop">
                    <span className="accountAvatar" aria-hidden>
                      {memberInitial}
                    </span>
                    <div className="accountHeroId">
                      <h3>{memberName}</h3>
                      {memberSince ? (
                        <p className="accountSince">Member since {memberSince}</p>
                      ) : null}
                    </div>
                    <span
                      className={`tierPill tierPill--${normalizedTierKey}`}
                      aria-label={`Member tier ${tierDisplayName}`}
                    >
                      {tierDisplayName}
                    </span>
                  </div>
                  <div className="accountPointsRow">
                    <span className="accountPointsValue">
                      {pointsBalance.toLocaleString()}
                    </span>
                    <span className="accountPointsUnit">
                      pts balance
                      <span className="accountPointsEarned">
                        ({lifetimePoints.toLocaleString()} earned in total)
                      </span>
                    </span>
                  </div>
                  <div
                    className="progressWrap"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(progressPct)}
                    aria-label={
                      tierProgress.nextTierLabel
                        ? `Progress from ${tierDisplayName} to ${tierProgress.nextTierLabel}`
                        : `${tierDisplayName} — top tier`
                    }
                  >
                    <div
                      className="progressBar"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  {/* One tier at a time: the bar is the journey from this tier to the next,
                      so it starts again at Gold and again at Platinum. */}
                  <div className="tierTrack" aria-hidden>
                    <span className="tierTrackStop active">
                      {POINT_TIER_LABELS[tierProgress.activeTierIndex]}
                    </span>
                    <span className="tierTrackStop">
                      {tierProgress.nextTierLabel
                        ? `${tierProgress.nextTierLabel} · ${POINT_TIER_THRESHOLDS[tierProgress.activeTierIndex + 1].toLocaleString()}`
                        : 'Top tier'}
                    </span>
                  </div>
                  <p className="accountTierHint">
                    Note: {tierProgress.earnLabel}
                    {pointsToNext > 0 && tierProgress.nextTierLabel
                      ? ` · ${pointsToNext.toLocaleString()} more points to reach ${tierProgress.nextTierLabel}`
                      : ' · Top tier'}
                  </p>
                </Card>

                <button
                  type="button"
                  className="memberQrCta"
                  onClick={() => setMemberQrOpen(true)}
                  aria-label="Show my member QR code"
                >
                  <span className="memberQrCtaIcon" aria-hidden>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="3" y="3" width="7" height="7" rx="1" />
                      <rect x="14" y="3" width="7" height="7" rx="1" />
                      <rect x="3" y="14" width="7" height="7" rx="1" />
                      <path d="M14 14h3v3" />
                      <path d="M21 14v7h-7" />
                      <path d="M18 18h.01" />
                    </svg>
                  </span>
                  <span className="memberQrCtaText">
                    <span className="memberQrCtaTitle">Show my member QR</span>
                    <span className="memberQrCtaSub">Let the cashier scan to collect points</span>
                  </span>
                  <span className="memberQrCtaChevron" aria-hidden>›</span>
                </button>

                <div className="homeSummaryRow accountStatRow">
                  {SHOW_VOUCHERS && (
                    <button
                      type="button"
                      className="pmCard homeSummaryCard"
                      onClick={() => {
                        setPerksSub('vouchers');
                        setTab('perks');
                      }}
                      aria-label={`My vouchers, ${activeVouchersCount} active`}
                    >
                      <span className="homeSummaryIcon homeSummaryIcon--voucher" aria-hidden>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <rect x="3" y="7" width="18" height="13" rx="2" />
                          <path d="M3 11h18" />
                          <path d="M9 15l2 2 4-4" />
                        </svg>
                      </span>
                      <span className="homeSummaryText">
                        <span className="homeSummaryLabel">My Vouchers</span>
                        <span className="homeSummaryValue">{activeVouchersCount}</span>
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="pmCard homeSummaryCard"
                    onClick={() => setTopUp({ result: null })}
                    aria-label={`Credits ${walletCreditsLabel}. Top up`}
                  >
                    <span className="homeSummaryIcon homeSummaryIcon--credit" aria-hidden>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <rect x="2" y="6" width="20" height="13" rx="2" />
                        <path d="M2 10h20" />
                        <path d="M6 15h4" />
                      </svg>
                    </span>
                    <span className="homeSummaryText">
                      <span className="homeSummaryLabel">Credits</span>
                      <span className="homeSummaryValue">{walletCreditsLabel}</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="pmCard homeSummaryCard"
                    onClick={() => setShareOpen(true)}
                    aria-label={`My referrals, ${referralCount} joined`}
                  >
                    <span className="homeSummaryIcon homeSummaryIcon--referral" aria-hidden>
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="9" cy="8" r="3" />
                        <path d="M3 20a6 6 0 0 1 12 0" />
                        <path d="M16 11a3 3 0 1 0-1-5.8" />
                        <path d="M21 20a6 6 0 0 0-5-5.9" />
                      </svg>
                    </span>
                    <span className="homeSummaryText">
                      <span className="homeSummaryLabel">My Referrals</span>
                      <span className="homeSummaryValue">{referralCount}</span>
                    </span>
                  </button>
                </div>

                <SavingsCard active={tab === 'account'} />

                <PointsHistoryCard active={tab === 'account'} />

                <AddressBookCard memberName={profile.displayName} memberPhone={profile.phoneE164} />

                <Card>
                  <SectionHeader
                    title="Personal info"
                    actionLabel={editingProfile ? undefined : 'Edit'}
                    onAction={
                      editingProfile
                        ? undefined
                        : () => {
                            syncFormFromProfile(profile);
                            setProfileMsg(null);
                            setEditingProfile(true);
                          }
                    }
                  />
                  <div className="profileIdRow profileIdRow--static">
                    <span className="profileIdLabel">Member ID · contact</span>
                    <span className="profileIdValue">{profile.phoneE164}</span>
                  </div>
                  {editingProfile ? (
                    <>
                      {profilePersonalIncomplete ? (
                        <p className="profileIncompleteCue" role="status">
                          *Complete your details below
                        </p>
                      ) : null}
                      <form onSubmit={handleProfileSave}>
                        <label htmlFor="name">Name</label>
                        <input id="name" value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="Your name" />
                        <label htmlFor="email">Email</label>
                        <input id="email" type="email" value={formEmail} onChange={(e) => setFormEmail(e.target.value)} placeholder="you@email.com" />
                        <label htmlFor="birthday">Birthday</label>
                        <input id="birthday" type="date" value={formBirthday} onChange={(e) => setFormBirthday(e.target.value)} />
                        {profileMsg && <p className="hint">{profileMsg}</p>}
                        <div className="profileFormActions">
                          <button type="submit" className="rowAction primary" disabled={savingProfile}>
                            {savingProfile ? 'Saving…' : 'Save'}
                          </button>
                          {!profilePersonalIncomplete ? (
                            <button
                              type="button"
                              className="rowAction"
                              onClick={() => {
                                syncFormFromProfile(profile);
                                setProfileMsg(null);
                                setEditingProfile(false);
                              }}
                            >
                              Cancel
                            </button>
                          ) : null}
                        </div>
                      </form>
                    </>
                  ) : (
                    <div className="profileInfoList">
                      <div className="profileInfoRow">
                        <span className="profileInfoLabel">Name</span>
                        <span className="profileInfoValue">{profile.displayName?.trim() || '—'}</span>
                      </div>
                      <div className="profileInfoRow">
                        <span className="profileInfoLabel">Email</span>
                        <span className="profileInfoValue">{profile.email?.trim() || '—'}</span>
                      </div>
                      <div className="profileInfoRow">
                        <span className="profileInfoLabel">Birthday</span>
                        <span className="profileInfoValue">{birthdayDisplay || '—'}</span>
                      </div>
                      <label className="consentRow">
                        <input
                          type="checkbox"
                          checked={profile.marketingConsent === true}
                          onChange={(e) => void handleConsentToggle(e.target.checked)}
                          disabled={savingConsent || (!profile.email?.trim() && profile.marketingConsent !== true)}
                        />
                        <span>
                          Email me offers and voucher news
                          {!profile.email?.trim() ? <small>Add your email above to turn this on.</small> : null}
                        </span>
                      </label>
                      {profileMsg ? <p className="hint">{profileMsg}</p> : null}
                    </div>
                  )}
                </Card>
                <Card>
                  <SectionHeader title="Invite & favourites" />
                  <p className="caption" style={{ marginTop: 0 }}>
                    Your code:{' '}
                    <strong>{profile.referralCode?.trim() || '—'}</strong>
                    {' · '}
                    Friends joined: <strong>{profile.referralCount ?? 0}</strong>
                  </p>
                  <p className="caption" style={{ marginTop: 8 }}>
                    Share your link with friends to enjoy referral rewards
                  </p>
                  <button type="button" className="rowAction primary" style={{ marginTop: 18 }} onClick={() => setShareOpen(true)}>
                    Share app &amp; invite
                  </button>
                  {(profile.favoriteProducts?.length ?? 0) > 0 ? (
                    <div style={{ marginTop: 12 }}>
                      <p className="caption" style={{ margin: '0 0 6px' }}>
                        Top picks (from your orders)
                      </p>
                      <div className="favChips">
                        {(profile.favoriteProducts ?? []).map((f) => (
                          <span key={f.productId} className="favChip">
                            {f.name}
                            <span className="favChipQty">×{f.totalQty}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <p className="caption" style={{ marginTop: 12 }}>
                      Favourites appear after you place shop orders — we group what you buy most.
                    </p>
                  )}
                </Card>
                <Card>
                  <SectionHeader title="Activity" />
                  <div className="profileActions">
                    <button type="button" className="rowAction" onClick={() => setTab('orders')}>
                      Orders
                    </button>
                    <button
                      type="button"
                      className="rowAction"
                      onClick={() => {
                        setPerksSub(SHOW_VOUCHERS ? 'vouchers' : 'rewards');
                        setTab('perks');
                      }}
                    >
                      {SHOW_VOUCHERS ? 'Vouchers & rewards' : 'Rewards'}
                    </button>
                  </div>
                </Card>
                <Card>
                  <SectionHeader title="Settings" />
                  <div className="profileActions">
                    <button type="button" className="rowAction danger" onClick={handleLogout}>Logout</button>
                  </div>
                </Card>
              </>
            )}
          </main>

          <nav className="bottomTabs">
            <button type="button" className={tab === 'home' ? 'active' : ''} onClick={() => setTab('home')} aria-label="Home">
              <div className="tabIconSlot">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 10.5 12 3l9 7.5V21a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 22v-7h6v7"/></svg>
              </div>
              <span className="tabLabel">Home</span>
            </button>
            <button type="button" className={tab === 'perks' ? 'active' : ''} onClick={() => setTab('perks')} aria-label="Rewards">
              <div className="tabIconSlot">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="8" width="18" height="13" rx="1"/><path d="M12 8v13"/><path d="M3 12h18"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5z"/></svg>
              </div>
              <span className="tabLabel">Rewards</span>
            </button>
            <button
              type="button"
              className={tab === 'shop' ? 'active' : ''}
              onClick={() => setTab('shop')}
              aria-label="Shop"
            >
              <div className="tabIconSlot">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 2h12l1.5 4H4.5z"/><path d="M4 6h16v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M9 11h6"/></svg>
              </div>
              <span className="tabLabel">Shop</span>
            </button>
            <button type="button" className={tab === 'orders' ? 'active' : ''} onClick={() => setTab('orders')} aria-label="Orders">
              <div className="tabIconSlot">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h6"/></svg>
              </div>
              <span className="tabLabel">Orders</span>
            </button>
            <button
              type="button"
              className={[tab === 'account' ? 'active' : '', profilePersonalIncomplete ? 'tabProfileIncomplete' : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => setTab('account')}
              aria-label={
                profilePersonalIncomplete
                  ? 'Account — add your name, email, and birthday'
                  : 'Account'
              }
            >
              <div className="tabIconSlot">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="8" r="4" />
                  <path d="M4 21a8 8 0 0 1 16 0" />
                </svg>
                {profilePersonalIncomplete ? (
                  <div className="tabIconBadge" aria-hidden>
                    !
                  </div>
                ) : null}
              </div>
              <span className="tabLabel">Account</span>
            </button>
          </nav>

          {paymentResult && (
            <div
              className="paymentResultOverlay"
              role="dialog"
              aria-modal="true"
              aria-labelledby="paymentResultTitle"
              onClick={(e) => {
                if (e.target === e.currentTarget) setPaymentResult(null);
              }}
            >
              <div
                className={`paymentResultSheet paymentResultSheet--${paymentResult.status}`}
              >
                {paymentResult.status === 'success' ? (
                  <>
                    <div
                      className="paymentResultIcon paymentResultIcon--success"
                      aria-hidden
                    >
                      <svg viewBox="0 0 64 64" fill="none">
                        <circle cx="32" cy="32" r="30" fill="currentColor" opacity="0.12" />
                        <circle cx="32" cy="32" r="22" fill="currentColor" />
                        <path
                          d="M22 32.5l7 7 14-14"
                          stroke="#fff"
                          strokeWidth="4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                    <h2 id="paymentResultTitle" className="paymentResultTitle">
                      Payment received
                    </h2>
                    <p className="paymentResultBody">
                      Thank you! We&apos;re confirming your order — it&apos;ll appear in{' '}
                      <strong>Orders</strong> in a moment.
                    </p>
                    {paymentResult.orderNumber ? (
                      <div className="paymentResultOrderNum">
                        Order #{paymentResult.orderNumber}
                      </div>
                    ) : null}
                    <div className="paymentResultActions">
                      <button
                        type="button"
                        className="paymentResultPrimary"
                        onClick={() => {
                          setPaymentResult(null);
                          setTab('orders');
                        }}
                      >
                        View order
                      </button>
                      <button
                        type="button"
                        className="paymentResultGhost"
                        onClick={() => {
                          setPaymentResult(null);
                          setTab('shop');
                        }}
                      >
                        Continue shopping
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div
                      className="paymentResultIcon paymentResultIcon--failed"
                      aria-hidden
                    >
                      <svg viewBox="0 0 64 64" fill="none">
                        <circle cx="32" cy="32" r="30" fill="currentColor" opacity="0.12" />
                        <circle cx="32" cy="32" r="22" fill="currentColor" />
                        <path
                          d="M22 22l20 20M42 22L22 42"
                          stroke="#fff"
                          strokeWidth="4"
                          strokeLinecap="round"
                        />
                      </svg>
                    </div>
                    <h2 id="paymentResultTitle" className="paymentResultTitle">
                      Payment didn&apos;t go through
                    </h2>
                    <p className="paymentResultBody">
                      Your card or wallet wasn&apos;t charged. Head back to checkout and try again — pick another method if you like.
                    </p>
                    <div className="paymentResultActions">
                      <button
                        type="button"
                        className="paymentResultPrimary"
                        onClick={() => {
                          setPaymentResult(null);
                          setTab('shop');
                        }}
                      >
                        Try again
                      </button>
                      <button
                        type="button"
                        className="paymentResultGhost"
                        onClick={() => setPaymentResult(null)}
                      >
                        Close
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {redeemTarget && (
            <div className="shareOverlay" role="dialog" aria-modal="true" aria-labelledby="redeemConfirmTitle">
              <div className="shareSheet">
                <h3 id="redeemConfirmTitle" className="shareSheetTitle">Redeem {redeemTarget.title}?</h3>
                <p className="caption">
                  This uses <strong>{redeemTarget.points.toLocaleString()} points</strong> (you have{' '}
                  {pointsBalance.toLocaleString()}). You&apos;ll get a one-time redemption code to paste into the
                  voucher box at checkout.
                </p>
                {redeemError ? <p className="err">{redeemError}</p> : null}
                <div className="shareActions">
                  <button type="button" onClick={() => void confirmRedeem()} disabled={redeemBusy}>
                    {redeemBusy ? 'Redeeming…' : `Redeem for ${redeemTarget.points.toLocaleString()} pts`}
                  </button>
                  <button type="button" className="ghost" onClick={() => setRedeemTarget(null)} disabled={redeemBusy}>
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {redeemedCode && (
            <div className="shareOverlay" role="dialog" aria-modal="true" aria-labelledby="redeemedCodeTitle">
              <div className="shareSheet">
                <h3 id="redeemedCodeTitle" className="shareSheetTitle">
                  {redeemedCode.repeat ? 'Your redemption code' : 'Redeemed!'}
                </h3>
                <p className="caption" style={{ marginTop: 0 }}>
                  {redeemedCode.title}
                  {redeemedCode.repeat
                    ? ' — you already redeemed this a moment ago, so no more points were used.'
                    : ` — ${redeemedCode.pointsSpent.toLocaleString()} points used, ${redeemedCode.pointsBalance.toLocaleString()} left.`}
                </p>
                <div
                  style={{
                    margin: '10px 0',
                    padding: '14px 12px',
                    border: '1px dashed #94a3b8',
                    borderRadius: 12,
                    background: '#f8fafc',
                    textAlign: 'center',
                    fontSize: 24,
                    fontWeight: 800,
                    letterSpacing: '0.08em',
                    userSelect: 'all',
                  }}
                  aria-label={`Redemption code ${redeemedCode.code}`}
                >
                  {redeemedCode.code}
                </div>
                <p className="caption">
                  Copy this code and paste it into the voucher box at checkout. One use only
                  {redeemedCode.expiresAt ? ` · valid until ${redeemedCode.expiresAt.slice(0, 10)}` : ''}. It&apos;s
                  also saved under Rewards → Vouchers.
                </p>
                <div className="shareActions">
                  <button type="button" onClick={() => void copyRedeemedCode()}>
                    {codeCopied ? 'Copied ✓' : 'Copy code'}
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setRedeemedCode(null);
                      setTab('shop');
                      setShopInitialScreen('browse');
                    }}
                  >
                    Go to Shop
                  </button>
                  <button type="button" className="ghost" onClick={() => setRedeemedCode(null)}>
                    Done
                  </button>
                </div>
              </div>
            </div>
          )}

          {redeemCheckoutNoticeOpen && (
            <div className="shareOverlay" role="dialog" aria-modal="true" aria-labelledby="redeemCheckoutTitle">
              <div className="shareSheet">
                <h3 id="redeemCheckoutTitle" className="shareSheetTitle">Redeem at checkout</h3>
                <p className="caption">
                  Add items in Shop, then apply this reward on the checkout screen before you pay.
                </p>
                <div className="shareActions">
                  <button
                    type="button"
                    onClick={() => {
                      setRedeemCheckoutNoticeOpen(false);
                      setTab('shop');
                      setShopInitialScreen('browse');
                    }}
                  >
                    OK, go to Shop
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => setRedeemCheckoutNoticeOpen(false)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {topUp && profile && (
            <TopUpScreen
              // Re-mount when the outcome arrives so the screen opens on it.
              key={topUp.result ? topUp.result.status : 'pick'}
              balanceCents={profile.storedWallet?.currentWalletBalance ?? 0}
              result={topUp.result}
              onClose={() => setTopUp(null)}
              onToppedUp={() => void loadMemberData()}
            />
          )}

          {memberQrOpen && profile && (
            <div
              className="memberQrOverlay"
              role="dialog"
              aria-modal="true"
              onClick={() => setMemberQrOpen(false)}
            >
              <div className="memberQrCard" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="memberQrCloseX"
                  aria-label="Close"
                  onClick={() => setMemberQrOpen(false)}
                >
                  ×
                </button>
                <h3 className="memberQrName">{memberName}</h3>
                <p className="memberQrHint">Show this to the cashier to collect your points</p>
                {phoneQrUrl ? (
                  <img src={phoneQrUrl} alt="Member QR code" className="memberQrImg" />
                ) : (
                  <div className="memberQrImg memberQrImg--empty">Generating…</div>
                )}
                <div className="memberQrMeta">
                  <span className="memberQrMetaLabel">Member ID</span>
                  <code className="memberQrMetaValue">{profile.phoneE164?.replace(/^\+/, '')}</code>
                </div>
                <button
                  type="button"
                  className="memberQrCloseBtn"
                  onClick={() => setMemberQrOpen(false)}
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {shareOpen && profile && (
            <div className="shareOverlay" role="dialog" aria-modal="true">
              <div className="shareSheet">
                <SectionHeader title="Invite Friends" />
                <p className="caption">Invite your friends to join Moja and enjoy bakery rewards together.</p>
                <div className="shareReward">
                  <span className="shareRewardIcon" aria-hidden>🎁</span>
                  <p>
                    Share with a friend and you&rsquo;ll get an <strong>RM5 voucher</strong> — redeemable on a
                    minimum spend of <strong>RM30 per bill</strong>.
                  </p>
                </div>
                <Card className="shareCodeCard">
                  <p className="caption">Referral code</p>
                  <h3>{profile.referralCode?.trim() || '—'}</h3>
                  <p className="caption" style={{ marginTop: 8 }}>
                    Friends joined: {profile.referralCount ?? 0}
                  </p>
                </Card>
                {phoneQrUrl ? (
                  <div className="shareQr">
                    <img src={phoneQrUrl} alt={`QR for ${profile.phoneE164}`} />
                    <code>{profile.phoneE164}</code>
                  </div>
                ) : null}
                <div className="shareActions">
                  <button type="button" onClick={handleShare}>Copy invite link</button>
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      const u = encodeURIComponent(buildInviteUrl());
                      const t = encodeURIComponent('Join me on Moja Member!');
                      window.open(`https://wa.me/?text=${t}%20${u}`, '_blank', 'noopener,noreferrer');
                    }}
                  >
                    Share WhatsApp
                  </button>
                  <button type="button" className="ghost" onClick={handleShare}>
                    System share
                  </button>
                </div>
                <button type="button" className="textAction" onClick={() => setShareOpen(false)}>Close</button>
              </div>
            </div>
          )}
        </div>
    </div>
  );
}

export default App;
