const base = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:3153';

const TOKEN_KEY = 'moja_admin_access_token';
const API_KEY_KEY = 'moja_admin_api_key';
const AUTH_MODE_KEY = 'moja_admin_auth_mode';
const IDENTITY_KEY = 'moja_admin_identity';

/**
 * Admin-web signs in with an admin email + password only (the same account as
 * the admin dashboard and the ops screens). The backend still accepts the
 * shared `x-admin-api-key` for scripts, but this app no longer offers it; an
 * old saved key session is treated as signed out.
 */
export type AdminIdentity =
  | { kind: 'user'; id: string; email: string; role: string; displayName: string | null }
  | { kind: 'api_key'; actorLabel: string };

type AuthMode = 'jwt' | 'api_key';

function getAuthMode(): AuthMode | null {
  const m = localStorage.getItem(AUTH_MODE_KEY);
  return m === 'jwt' || m === 'api_key' ? m : null;
}

export function hasSession(): boolean {
  return getAuthMode() === 'jwt' && Boolean(localStorage.getItem(TOKEN_KEY));
}

export function getStoredIdentity(): AdminIdentity | null {
  const raw = localStorage.getItem(IDENTITY_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AdminIdentity;
  } catch {
    return null;
  }
}

function setJwtSession(token: string, identity: AdminIdentity): void {
  localStorage.setItem(AUTH_MODE_KEY, 'jwt');
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  localStorage.removeItem(API_KEY_KEY);
}

export function clearSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(API_KEY_KEY);
  localStorage.removeItem(AUTH_MODE_KEY);
  localStorage.removeItem(IDENTITY_KEY);
}

/** Dispatched when the API rejects a request with 401 (invalid/expired session). */
export const SESSION_EXPIRED_EVENT = 'moja-admin:session-expired';

export class SessionExpiredError extends Error {
  constructor(message = 'Your session has expired. Please log in again.') {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

function handleSessionExpired(): void {
  clearSession();
  try {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  } catch {
    /* no window (non-browser env) */
  }
}

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(text || res.statusText);
  }
}

function extractMessage(
  data: { message?: string | string[] },
  res: Response,
): string {
  const msg =
    typeof data.message === 'string'
      ? data.message
      : Array.isArray(data.message)
        ? data.message.join(', ')
        : '';
  return msg || `Request failed (${res.status})`;
}

function authHeader(): Record<string, string> {
  const token = getAuthMode() === 'jwt' ? localStorage.getItem(TOKEN_KEY) : null;
  if (!token) throw new SessionExpiredError();
  return { Authorization: `Bearer ${token}` };
}

/**
 * fetch() for authenticated admin endpoints: attaches whichever credential
 * is active (JWT bearer or API key) and converts a 401 into a
 * session-expiry (clears the session, prompts re-login) so callers never
 * have to special-case a raw 401 themselves.
 */
async function authorizedFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...authHeader(),
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 401) {
    handleSessionExpired();
    throw new SessionExpiredError();
  }
  return res;
}

export async function login(
  email: string,
  password: string,
): Promise<AdminIdentity> {
  const res = await fetch(`${base}/admin/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await parseJson<{
    accessToken?: string;
    user?: { id: string; email: string; role: string; displayName: string | null };
    message?: string | string[];
  }>(res);
  if (!res.ok || !data.accessToken || !data.user) {
    throw new Error(extractMessage(data, res));
  }
  const identity: AdminIdentity = { kind: 'user', ...data.user };
  setJwtSession(data.accessToken, identity);
  return identity;
}

export function logout(): void {
  clearSession();
}

export async function fetchMe(): Promise<AdminIdentity> {
  const res = await authorizedFetch('/admin/auth/me');
  const data = await parseJson<AdminIdentity & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data as { message?: string | string[] }, res));
  return data;
}

export type OverviewStats = {
  members: number;
  activeMembers: number;
  newMembers: { today: number; thisWeek: number; thisMonth: number };
  loyalty: {
    pointsIssued: number;
    pointsRedeemed: number;
    walletTopUpTotal: number;
  };
  vouchers: {
    issued: number;
    redeemed: number;
    expired: number;
    void: number;
    redemptionRate: number;
  };
  otpVerifiedCount: number;
  birthdayMembersThisMonth: number;
  commerce: { ordersLast30Days: number; gmvLast30DaysCents: number };
  recentRegistrations: Array<{
    id: string;
    phoneE164: string;
    displayName: string | null;
    status: string;
    createdAt: string;
  }>;
  recentVoucherActivity: Array<{
    id: string;
    status: string;
    code: string;
    title: string;
    memberPhone: string;
    issuedAt: string | null;
    redeemedAt: string | null;
    updatedAt: string;
  }>;
  recentWalletActivity: Array<{
    id: string;
    memberPhone: string;
    deltaPoints: number;
    balanceAfter: number;
    reason: string;
    referenceType: string;
    createdAt: string;
  }>;
};

export async function fetchOverview(): Promise<OverviewStats> {
  const res = await authorizedFetch('/admin/overview');
  const data = await parseJson<OverviewStats & { message?: string | string[] }>(
    res,
  );
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export type TopSpender = {
  id: string;
  phoneE164: string;
  displayName: string | null;
  lifetimeSpentCents: number;
};

export type TopReferrer = {
  id: string;
  phoneE164: string;
  displayName: string | null;
  referralCode: string;
  referralsSignedUp: number;
};

export type TopProduct = {
  productId: string;
  name: string;
  qtySold: number;
  orders: number;
};

export type ReportingDashboard = {
  marketing: {
    signupsByDay: Array<{
      date: string;
      newMembers: number;
      referredSignups: number;
      organicSignups: number;
    }>;
    topSpenders: TopSpender[];
    topSpendersToday: TopSpender[];
    topSpendersThisMonth: TopSpender[];
    topSpendersThisYear: TopSpender[];
    topReferrers: TopReferrer[];
    topProducts: TopProduct[];
  };
};

/**
 * Requires REPORT_VIEW — some admin roles don't have it. Callers should
 * treat a failure here as "chart panels unavailable", not a page-level error
 * (mirrors the legacy dashboard's try/catch around this same call).
 */
export async function fetchReportingDashboard(): Promise<ReportingDashboard> {
  const res = await authorizedFetch('/admin/reports/dashboard');
  const data = await parseJson<ReportingDashboard & { message?: string | string[] }>(
    res,
  );
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export type AdminCustomer = {
  id: string;
  phoneE164: string;
  status: string;
  displayName: string | null;
  email: string | null;
  memberTier: string | null;
  signupSource?: string | null;
  marketingConsent?: boolean;
  tags?: string[];
  pointsBalance: number;
  lifetimeSpentCents: number;
  referralsMade: number;
  activeVoucherCount: number;
  createdAt: string;
  lastLoginAt: string | null;
  /** Latest paid order or in-store receipt; null = has never bought. */
  lastPurchaseAt: string | null;
  /** Purchase-based, not account status: bought within `activeDays`, bought before, or never. */
  activity: CustomerActivity;
  awards?: CustomerAwards;
  /** Days to the next birthday, null when none is recorded. */
  birthdayDaysUntil?: number | null;
};

export type CustomerActivity = 'active' | 'lapsed' | 'never';

/** State of one automatic voucher for one member. */
export type AwardState = 'none' | 'available' | 'used' | 'expired';

export type CustomerAwards = {
  welcome: AwardState;
  birthday: AwardState;
  /** Referral rewards repeat (one per friend), so they are counted. */
  referral: { earned: number; used: number; available: number };
};

export type CustomersPage = {
  items: AdminCustomer[];
  page: number;
  pageSize: number;
  total: number;
  /** What "active" meant for this response. */
  activeDays: number;
};

/** Every filter the customer grid can apply. All optional; they AND together. */
export type CustomerFilters = {
  search?: string;
  name?: string;
  phone?: string;
  email?: string;
  status?: string;
  memberTier?: string;
  signupSource?: string;
  tag?: string;
  minPoints?: string;
  maxPoints?: string;
  minSpentCents?: string;
  maxSpentCents?: string;
  joinedFrom?: string;
  joinedTo?: string;
  lastLoginFrom?: string;
  lastLoginTo?: string;
  neverLoggedIn?: string;
  marketingConsent?: string;
  hasEmail?: string;
  hasActiveVoucher?: string;
  /** '' | CustomerActivity */
  activity?: string;
  /** What "recently" means for `activity`; the server defaults to 60. */
  activeDays?: string;
  /** '' | none | issued | available | used | expired — per voucher column. */
  welcomeVoucher?: string;
  birthdayVoucher?: string;
  referralVoucher?: string;
};

export type CustomerSortBy =
  | 'createdAt'
  | 'lastLoginAt'
  | 'points'
  | 'spent'
  | 'name'
  | 'referrals';

export type CustomerQuery = {
  page?: number;
  pageSize?: number;
  sortBy?: CustomerSortBy;
  sortDir?: 'asc' | 'desc';
  filters?: CustomerFilters;
};

/** Filters + paging + sort as URL params, skipping anything blank. */
export function customerQueryString(params: CustomerQuery): string {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortDir) qs.set('sortDir', params.sortDir);
  for (const [k, v] of Object.entries(params.filters ?? {})) {
    const val = typeof v === 'string' ? v.trim() : v;
    if (val) qs.set(k, String(val));
  }
  return qs.toString();
}

/**
 * Downloads a CSV of every customer matching the current filters. The server
 * reuses the same where clause as the list, so the export always matches what
 * the grid is showing (paging aside).
 */
export async function downloadCustomersCsv(params: CustomerQuery): Promise<void> {
  const query = customerQueryString({
    ...params,
    page: undefined,
    pageSize: undefined,
  });
  const res = await authorizedFetch(
    `/admin/customers/export${query ? `?${query}` : ''}`,
  );
  if (!res.ok) {
    const data = await parseJson<{ message?: string | string[] }>(res);
    throw new Error(extractMessage(data, res));
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `customers-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function fetchCustomers(params: CustomerQuery): Promise<CustomersPage> {
  const query = customerQueryString(params);
  const res = await authorizedFetch(`/admin/customers${query ? `?${query}` : ''}`);
  const data = await parseJson<CustomersPage & { message?: string | string[] }>(
    res,
  );
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export type ActivitySummary = {
  activeDays: number;
  active: number;
  lapsed: number;
  never: number;
  total: number;
};

/** How many activated members have bought within `activeDays`, bought earlier, or never bought. */
export async function fetchActivitySummary(activeDays: number): Promise<ActivitySummary> {
  const res = await authorizedFetch(`/admin/customers/activity-summary?activeDays=${activeDays}`);
  return parseCatalogResponse<ActivitySummary>(res);
}

/**
 * Ids of every member matching the grid's filters (not just the visible page),
 * so a campaign can be pushed to the whole filtered set.
 */
export async function fetchCustomerIds(
  filters: CustomerFilters,
): Promise<{ ids: string[]; total: number; capped: boolean }> {
  const query = customerQueryString({ filters });
  const res = await authorizedFetch(`/admin/customers/ids${query ? `?${query}` : ''}`);
  return parseCatalogResponse<{ ids: string[]; total: number; capped: boolean }>(res);
}

export type AdminOrderLine = {
  id: string;
  productId: string;
  name: string;
  variantLabel: string | null;
  unitPriceCents: number;
  qty: number;
};

/** How the order leaves the shop. */
export type OrderKind = 'in_store' | 'pickup' | 'delivery' | 'parcel';

/** Status tabs on the Orders screen. */
export type OrderTab = 'all' | 'to_make' | 'ready' | 'collected' | 'awaiting_payment' | 'cancelled';

export type AdminOrder = {
  id: string;
  orderNumber: string;
  placedAt: string;
  preparingAt?: string | null;
  readyAt?: string | null;
  completedAt: string | null;
  cancelledAt?: string | null;
  totalCents: number;
  status: string;
  kind?: OrderKind;
  /** yyyy-mm-dd pickup or delivery day; null for in-store and parcels. */
  scheduledDate?: string | null;
  /** HH:mm slot start. */
  scheduledSlot?: string | null;
  fulfillmentSummary: string[];
  customerId?: string;
  customerDisplayName: string | null;
  customerPhone?: string;
  customerPhoneMasked: string;
  lineCount: number;
  lines: AdminOrderLine[];
};

/** One order with everything the side panel shows. */
export type AdminOrderDetail = AdminOrder & {
  customerEmail: string | null;
  subtotalCents: number;
  deliveryFeeCents: number;
  earlyOrderDiscountCents: number;
  paidWithCreditsCents: number;
  rewardTitle: string | null;
  rewardPointsSpent: number;
  cancelReason: string | null;
  delivery: { address: string; contactName: string | null; contactPhone: string | null; arrangement: string | null } | null;
  payment: { channel: string; status: string; at: string | null } | null;
  pointsEarned: number;
  salesplay: { id: string; at: string | null } | null;
};

export type OrdersSummary = {
  paidCents: number;
  paidOrders: number;
  averageCents: number;
  openOrders: number;
  /** Paid revenue for the same number of days just before; null without a range. */
  previousPaidCents: number | null;
  tabs: Record<OrderTab, number>;
};

export async function fetchOrdersSummary(params: {
  customerId?: string;
  from?: string;
  to?: string;
  kind?: OrderKind;
  search?: string;
}): Promise<OrdersSummary> {
  const qs = new URLSearchParams();
  if (params.customerId) qs.set('customerId', params.customerId);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.kind) qs.set('kind', params.kind);
  if (params.search?.trim()) qs.set('search', params.search.trim());
  const res = await authorizedFetch(`/admin/commerce/orders/summary?${qs.toString()}`);
  return parseCatalogResponse<OrdersSummary>(res);
}

export async function fetchCommerceOrder(id: string): Promise<AdminOrderDetail> {
  const res = await authorizedFetch(`/admin/commerce/orders/${encodeURIComponent(id)}`);
  return parseCatalogResponse<AdminOrderDetail>(res);
}

/** Moves an order on (same endpoint and rules as the ops queue). */
export async function setOrderStatus(
  id: string,
  status: 'preparing' | 'ready' | 'completed' | 'cancelled',
  reason?: string,
): Promise<void> {
  const res = await authorizedFetch(`/ops/queue/orders/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(reason ? { reason } : {}) }),
  });
  await parseCatalogResponse<unknown>(res);
}

export type CommerceOrdersQuery = {
  tab?: OrderTab;
  kind?: OrderKind;
  search?: string;
  customerId?: string;
  /** `shop`: from/to are Kuala Lumpur days, not UTC days. */
  dayZone?: 'shop';
  status?: 'placed' | 'completed' | 'all';
  dateField?: 'placed' | 'completed';
  from?: string;
  to?: string;
  productContains?: string;
  productId?: string;
  sort?:
    | 'placed_desc'
    | 'placed_asc'
    | 'total_desc'
    | 'total_asc'
    | 'completed_desc'
    | 'completed_asc';
  limit?: number;
};

export async function fetchCommerceOrders(
  params: CommerceOrdersQuery,
): Promise<{ orders: AdminOrder[]; total?: number }> {
  const qs = new URLSearchParams();
  if (params.tab) qs.set('tab', params.tab);
  if (params.kind) qs.set('kind', params.kind);
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.customerId) qs.set('customerId', params.customerId);
  if (params.dayZone) qs.set('dayZone', params.dayZone);
  if (params.status) qs.set('status', params.status);
  if (params.dateField) qs.set('dateField', params.dateField);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.productContains?.trim()) qs.set('productContains', params.productContains.trim());
  if (params.productId?.trim()) qs.set('productId', params.productId.trim());
  if (params.sort) qs.set('sort', params.sort);
  if (params.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  const res = await authorizedFetch(`/admin/commerce/orders${query ? `?${query}` : ''}`);
  const data = await parseJson<{ orders: AdminOrder[]; total?: number } & { message?: string | string[] }>(
    res,
  );
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

/** Resolves a relative API-hosted asset path (e.g. `/uploads/products/x.jpg`) to an absolute URL. */
export function resolveApiAssetUrl(url: string | null | undefined): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url) || /^data:/i.test(url)) return url;
  const prefix = base.replace(/\/$/, '');
  return prefix + (url.startsWith('/') ? url : `/${url}`);
}

export const SHOP_CATALOG_CATEGORIES = [
  'whole_cakes',
  'cake_slices',
  'drinks',
  'specials',
  'cookies',
] as const;
export type ShopCatalogCategory = (typeof SHOP_CATALOG_CATEGORIES)[number];

export type ShopCatalogVariant = {
  id?: string;
  label: string;
  priceCents: number;
  available?: boolean;
};

export type ShopCatalogProduct = {
  id: string;
  category: ShopCatalogCategory;
  categoryLabel?: string;
  name: string;
  shortDescription: string;
  description: string;
  imageUrl: string;
  imageOffsetX?: number;
  imageOffsetY?: number;
  imageScale?: number;
  basePriceCents: number;
  priceDisplay?: string;
  variants?: ShopCatalogVariant[];
  badge?: string;
  soldOut?: boolean;
  /** Can be posted anywhere in the country. Set per product, whatever the category. */
  shippable?: boolean;
  isActive: boolean;
  sortOrder: number;
  /** SalesPlay POS product code for this product (the POS is the master for it). */
  salesplayProductCode?: string | null;
  /** SalesPlay code per size, keyed by the variant label (a size code wins over the product code). */
  salesplayVariantCodes?: Record<string, string>;
};

export type ShopCatalogProductInput = {
  /** Only honoured when creating; leave out to get a slug of the name. */
  id?: string;
  category: ShopCatalogCategory;
  name: string;
  shortDescription: string;
  description: string;
  imageUrl: string;
  imageOffsetX?: number;
  imageOffsetY?: number;
  imageScale?: number;
  basePriceCents: number;
  sortOrder?: number;
  isActive?: boolean;
  categoryLabel?: string;
  priceDisplay?: string;
  badge?: string;
  soldOut?: boolean;
  shippable?: boolean;
  variants?: ShopCatalogVariant[];
  salesplayProductCode?: string;
  salesplayVariantCodes?: Record<string, string>;
};

async function parseCatalogResponse<T>(res: Response): Promise<T> {
  const data = await parseJson<T & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data as { message?: string | string[] }, res));
  return data;
}

export async function fetchShopCatalogProducts(): Promise<ShopCatalogProduct[]> {
  const res = await authorizedFetch('/admin/shop-catalog/products');
  return parseCatalogResponse<ShopCatalogProduct[]>(res);
}

export async function createShopCatalogProduct(
  input: ShopCatalogProductInput,
): Promise<ShopCatalogProduct> {
  const res = await authorizedFetch('/admin/shop-catalog/products', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<ShopCatalogProduct>(res);
}

export async function updateShopCatalogProduct(
  id: string,
  input: Partial<ShopCatalogProductInput>,
): Promise<ShopCatalogProduct> {
  const res = await authorizedFetch(`/admin/shop-catalog/products/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<ShopCatalogProduct>(res);
}

export async function deleteShopCatalogProduct(id: string): Promise<void> {
  const res = await authorizedFetch(`/admin/shop-catalog/products/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const data = await parseJson<{ message?: string | string[] }>(res);
    throw new Error(extractMessage(data, res));
  }
}

/** Multipart upload — deliberately no Content-Type header so the browser sets the boundary. */
export async function uploadShopCatalogProductImage(
  id: string,
  file: File,
): Promise<ShopCatalogProduct> {
  const form = new FormData();
  form.append('file', file);
  const res = await authorizedFetch(`/admin/shop-catalog/products/${encodeURIComponent(id)}/image`, {
    method: 'POST',
    body: form,
  });
  return parseCatalogResponse<ShopCatalogProduct>(res);
}

export async function clearShopCatalogProductImage(id: string): Promise<ShopCatalogProduct> {
  const res = await authorizedFetch(`/admin/shop-catalog/products/${encodeURIComponent(id)}/image`, {
    method: 'DELETE',
  });
  return parseCatalogResponse<ShopCatalogProduct>(res);
}

/** POS codes seen on synced SalesPlay receipts — suggestions for the code fields. */
export async function fetchSalesplayCodeSuggestions(): Promise<string[]> {
  const res = await authorizedFetch('/admin/shop-catalog/salesplay-codes');
  const data = await parseCatalogResponse<unknown>(res);
  if (!Array.isArray(data)) return [];
  // The API returns { code, name, lineCount, … } per code.
  return data
    .map((c: unknown) =>
      typeof c === 'string' ? c : typeof (c as { code?: unknown })?.code === 'string' ? (c as { code: string }).code : '',
    )
    .filter(Boolean);
}

export type SalesplayCodeCheck = {
  code: string;
  /** Null when no SalesPlay product list has been uploaded. */
  inProductList: boolean | null;
  productListName: string | null;
  productListEnabled: boolean | null;
  /** Receipt lines with this code from the till. */
  tillSales: number;
  tillName: string | null;
  /** Catalog products / sizes already mapped to this code. */
  usedBy: { productId: string; name: string; variantLabel: string | null }[];
};

/** Checks codes against the SalesPlay product list and till receipts. */
export async function checkSalesplayCodes(
  codes: string[],
): Promise<{ productListUploadedAt: string | null; results: SalesplayCodeCheck[] }> {
  const res = await authorizedFetch('/admin/shop-catalog/salesplay-codes/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codes }),
  });
  return parseCatalogResponse(res);
}

export type SalesplaySyncHealth = {
  configured: boolean;
  pullEnabled: boolean;
  reconcileEnabled: boolean;
  lastWebhookAt: string | null;
  lastPulledAt: string | null;
  receiptsToday: number;
  creditNotesToday: number;
  unmatchedReceiptsToday: number;
  totalReceipts: number;
  intervalHours: number;
  nextPullDueAt: string | null;
  pullInProgress: boolean;
  lastReceipt: {
    receiptNumber: string | null;
    netCents: number;
    soldAt: string | null;
    receivedAt: string;
    source: string;
    matchedMember: boolean;
  } | null;
  /** The light receipt poll that runs every few minutes. */
  live: {
    receiptsEnabled: boolean;
    intervalSec: number;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
    consecutiveFailures: number;
    membersPendingPush: number;
  };
};

export async function fetchSalesplaySyncHealth(): Promise<SalesplaySyncHealth> {
  const res = await authorizedFetch('/admin/reports/pos/sync-health');
  return parseCatalogResponse<SalesplaySyncHealth>(res);
}

/** Pulls recent receipts from SalesPlay now (catches anything the webhook missed). */
export async function pullSalesplayNow(): Promise<unknown> {
  const res = await authorizedFetch('/admin/reports/pos/pull', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode: 'reconcile' }),
  });
  return parseCatalogResponse(res);
}

export type SalesplayCsvInfo = { exists: boolean; uploadedAt?: string; rowCount?: number };

export async function fetchSalesplayCsvInfo(): Promise<SalesplayCsvInfo> {
  const res = await authorizedFetch('/admin/shop-catalog/salesplay-csv/info');
  return parseCatalogResponse<SalesplayCsvInfo>(res);
}

/** Stores the Back Office "Product list" export on the server (multipart). */
export async function uploadSalesplayCsv(
  file: File,
): Promise<{ rowCount: number; skippedCount: number; uploadedAt: string }> {
  const form = new FormData();
  form.append('file', file);
  const res = await authorizedFetch('/admin/shop-catalog/salesplay-csv/file', {
    method: 'POST',
    body: form,
  });
  return parseCatalogResponse(res);
}

export type SalesplaySyncOptionsInput = {
  /** Categories to consider; leave out for the server default. */
  categories?: string[];
  updateCodes: boolean;
  updatePrices: boolean;
  createMissingProducts: boolean;
  createMissingVariants: boolean;
  missingAction: 'keep' | 'hide' | 'delete';
  assignments: {
    code: string;
    productId: string;
    variantLabel: string | null;
    /** Set to add the POS item to `productId` as a new size with this name. */
    newSizeLabel?: string;
  }[];
};

export type SalesplayMatch = {
  code: string;
  csvName: string;
  category: string;
  csvPriceCents: number;
  enabled: boolean;
  productId: string;
  productName: string;
  variantLabel: string | null;
  via: 'code' | 'name' | 'manual';
  currentCode: string | null;
  codeAction: 'set' | 'replace' | 'unchanged';
  currentPriceCents: number;
  priceAction: 'set' | 'unchanged' | 'locked';
};

export type SalesplaySizeAddition = {
  code: string;
  csvName: string;
  category: string;
  csvPriceCents: number;
  enabled: boolean;
  productId: string;
  productName: string;
  sizeLabel: string;
  /** The product has no sizes yet: its current item becomes "Regular". */
  convertsPlain: boolean;
};

export type SalesplayCsvOnly = {
  code: string;
  csvName: string;
  baseName: string;
  variantLabel: string | null;
  category: string;
  csvPriceCents: number;
  enabled: boolean;
  kind: 'new-product' | 'new-variant';
  suggestedProductId: string | null;
  suggestedProductName: string | null;
  willCreate: boolean;
  skipReason: string | null;
};

export type SalesplayCatalogOnly = {
  productId: string;
  productName: string;
  variantLabel: string | null;
  currentCode: string | null;
  isActive: boolean;
  reason: 'missing' | 'disabled' | 'out-of-scope';
  action: 'keep' | 'hide' | 'delete';
  blockedReason: string | null;
};

export type SalesplaySyncPlan = {
  categories: { name: string; rowCount: number; included: boolean }[];
  summary: {
    csvRows: number;
    csvRowsInScope: number;
    catalogUnits: number;
    matched: number;
    matchedDisabled: number;
    codesToWrite: number;
    pricesToWrite: number;
    pricesLocked: number;
    productsToCreate: number;
    variantsToCreate: number;
    sizesToAdd: number;
    toHide: number;
    toDelete: number;
    removalBlocked: number;
    csvOnly: number;
    catalogOnly: number;
  };
  matched: SalesplayMatch[];
  sizeAdditions: SalesplaySizeAddition[];
  csvOnly: SalesplayCsvOnly[];
  catalogOnly: SalesplayCatalogOnly[];
  skipped: { line: number; name: string; reason: string }[];
};

export async function previewSalesplaySync(
  body: SalesplaySyncOptionsInput,
): Promise<SalesplaySyncPlan> {
  const res = await authorizedFetch('/admin/shop-catalog/salesplay-csv/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseCatalogResponse<SalesplaySyncPlan>(res);
}

export type SalesplaySyncResult = {
  plan: SalesplaySyncPlan;
  productsUpdated: number;
  productsCreated: number;
  productsHidden: number;
  productsDeleted: number;
  deletedProductNames: string[];
};

export async function applySalesplaySync(
  body: SalesplaySyncOptionsInput,
): Promise<SalesplaySyncResult> {
  const res = await authorizedFetch('/admin/shop-catalog/salesplay-csv/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseCatalogResponse<SalesplaySyncResult>(res);
}

export type HomePopularConfig = {
  productIds: string[];
  maxLimit: number;
};

export async function fetchHomePopularConfig(): Promise<HomePopularConfig> {
  const res = await authorizedFetch('/admin/shop-catalog/popular');
  return parseCatalogResponse<HomePopularConfig>(res);
}

export async function updateHomePopularConfig(
  input: Partial<HomePopularConfig>,
): Promise<HomePopularConfig> {
  const res = await authorizedFetch('/admin/shop-catalog/popular', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<HomePopularConfig>(res);
}

export type HomeAdSlide = {
  id: string;
  title: string;
  body: string;
  backgroundCss: string;
  imageUrl?: string | null;
  sortOrder: number;
  isActive: boolean;
};

export type HomeAdSlideInput = {
  title: string;
  body: string;
  backgroundCss: string;
  sortOrder?: number;
  isActive?: boolean;
};

export async function fetchHomeAdSlides(): Promise<HomeAdSlide[]> {
  const res = await authorizedFetch('/admin/home-ads/slides');
  return parseCatalogResponse<HomeAdSlide[]>(res);
}

export async function createHomeAdSlide(input: HomeAdSlideInput): Promise<HomeAdSlide> {
  const res = await authorizedFetch('/admin/home-ads/slides', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<HomeAdSlide>(res);
}

export async function updateHomeAdSlide(
  id: string,
  input: Partial<HomeAdSlideInput>,
): Promise<HomeAdSlide> {
  const res = await authorizedFetch(`/admin/home-ads/slides/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<HomeAdSlide>(res);
}

export async function deleteHomeAdSlide(id: string): Promise<void> {
  const res = await authorizedFetch(`/admin/home-ads/slides/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const data = await parseJson<{ message?: string | string[] }>(res);
    throw new Error(extractMessage(data, res));
  }
}

export async function uploadHomeAdSlideImage(id: string, file: File): Promise<HomeAdSlide> {
  const form = new FormData();
  form.append('file', file);
  const res = await authorizedFetch(`/admin/home-ads/slides/${encodeURIComponent(id)}/image`, {
    method: 'POST',
    body: form,
  });
  return parseCatalogResponse<HomeAdSlide>(res);
}

export async function clearHomeAdSlideImage(id: string): Promise<HomeAdSlide> {
  const res = await authorizedFetch(`/admin/home-ads/slides/${encodeURIComponent(id)}/image`, {
    method: 'DELETE',
  });
  return parseCatalogResponse<HomeAdSlide>(res);
}

export type ShopCatalogSection = {
  id: string;
  title: string;
  description: string;
  productIds: string[];
};

export type ShopCatalogLayout = {
  homeFeaturedProductIds: string[];
  shopSections: ShopCatalogSection[];
};

/** Also drives the public shop website — this is the same layout served at GET /shop/catalog/layout. */
export async function fetchShopCatalogLayout(): Promise<ShopCatalogLayout> {
  const res = await authorizedFetch('/admin/shop-catalog/layout');
  return parseCatalogResponse<ShopCatalogLayout>(res);
}

export async function updateShopCatalogLayout(
  input: Partial<ShopCatalogLayout>,
): Promise<ShopCatalogLayout> {
  const res = await authorizedFetch('/admin/shop-catalog/layout', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<ShopCatalogLayout>(res);
}

// --- Points (loyalty) & wallet (stored money) — two distinct balances. ---

export type AdminCustomerDetail = {
  id: string;
  phoneE164: string;
  displayName: string | null;
  wallet: { pointsCached: number } | null;
  ledgerEntries: LoyaltyLedgerEntry[];
  email?: string | null;
  memberTier?: string | null;
  signupSource?: string | null;
  createdAt?: string;
  lastLoginAt?: string | null;
  storedWallet?: { lifetimeSpentCents: number } | null;
};

export async function fetchCustomerDetail(id: string): Promise<AdminCustomerDetail> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(id)}`);
  return parseCatalogResponse<AdminCustomerDetail>(res);
}

/**
 * A member's purchases, in-store (SalesPlay receipts) and online, newest first,
 * with the points each one earned. `summary.spendCents` covers the purchases
 * returned, so it is the member's whole spend only when `purchases` is below
 * the limit asked for.
 */
export type PurchaseHistoryItem = {
  channel: 'in_store' | 'online';
  id: string;
  reference: string;
  occurredAt: string;
  amountCents: number;
  items: { name: string; qty: number; lineTotalCents: number }[];
  pointsEarned: number;
  pointsRedeemed: number;
  pointsReversed: number;
  basePoints: number;
  check: 'ok' | 'missing' | 'mismatch' | 'reversed' | 'not_eligible';
  note: string | null;
  refunded: boolean;
};

export type PurchaseHistory = {
  pointsPerRm: number;
  summary: {
    purchases: number;
    spendCents: number;
    pointsFromPurchases: number;
    missing: number;
    mismatch: number;
    ledger: {
      purchases: number;
      redemptions: number;
      reversals: number;
      other: number;
      balance: number;
    };
  };
  purchases: PurchaseHistoryItem[];
};

export async function fetchCustomerPurchaseHistory(
  id: string,
  limit = 200,
): Promise<PurchaseHistory> {
  const res = await authorizedFetch(
    `/admin/customers/${encodeURIComponent(id)}/purchase-history?limit=${limit}`,
  );
  return parseCatalogResponse<PurchaseHistory>(res);
}

/**
 * One member whose stored lifetime spend disagrees with the orders and receipts
 * behind it.
 */
export type SpendCorrection = {
  customerId: string;
  phoneE164: string;
  displayName: string | null;
  storedCents: number;
  actualCents: number;
  differenceCents: number;
};

export type SpendRecalcResult = {
  dryRun: boolean;
  membersChecked: number;
  membersCorrected: number;
  differenceCents: number;
  sample: SpendCorrection[];
};

/** What repairing lifetime spend would change. Writes nothing. */
export async function previewMemberSpendRecalc(): Promise<SpendRecalcResult> {
  const res = await authorizedFetch('/admin/reports/member-spend/recalc');
  return parseCatalogResponse<SpendRecalcResult>(res);
}

/** Writes every member's lifetime spend back to what they actually spent. */
export async function applyMemberSpendRecalc(): Promise<SpendRecalcResult> {
  const res = await authorizedFetch('/admin/reports/member-spend/recalc', {
    method: 'POST',
  });
  return parseCatalogResponse<SpendRecalcResult>(res);
}

/** The aggregate view of the membership behind Customer reports. */
export type CustomerReport = {
  members: number;
  spend: {
    bands: { key: string; label: string; members: number }[];
    buyers: number;
    totalCents: number;
    averagePerBuyerCents: number;
    medianPerBuyerCents: number;
    topTenthSharePercent: number;
  };
  channels: {
    inStoreOnly: number;
    onlineOnly: number;
    both: number;
    neither: number;
  };
  reachability: {
    mailable: number;
    withEmail: number;
    consented: number;
    byTier: { tier: string; members: number; mailable: number }[];
  };
};

export async function fetchCustomerReport(): Promise<CustomerReport> {
  const res = await authorizedFetch('/admin/reports/customers');
  return parseCatalogResponse<CustomerReport>(res);
}

/** Whether members come back, across both channels. */
export type RepeatPurchaseReport = {
  buyers: number;
  once: number;
  twice: number;
  threePlus: number;
  repeatRatePercent: number;
  medianDaysToReturn: number | null;
  returnWindows: { key: string; label: string; members: number }[];
  cohorts: {
    month: string;
    members: number;
    buyers: number;
    judged: number;
    returned: number;
    returnRatePercent: number | null;
  }[];
};

export async function fetchRepeatPurchaseReport(): Promise<RepeatPurchaseReport> {
  const res = await authorizedFetch('/admin/reports/customers/repeat');
  return parseCatalogResponse<RepeatPurchaseReport>(res);
}

/** Where members' points came from, and which have no purchase behind them. */
export type PointsProvenanceReport = {
  membersWithPoints: number;
  membersWithoutPurchases: number;
  sources: { key: string; label: string; members: number; points: number }[];
  orphans: {
    entries: number;
    points: number;
    members: number;
    sample: {
      customerId: string;
      phoneE164: string;
      displayName: string | null;
      points: number;
      reason: string;
      referenceType: string | null;
      referenceId: string | null;
      kind: 'missing' | 'other_member' | 'unreferenced';
    }[];
  };
};

export async function fetchPointsProvenance(): Promise<PointsProvenanceReport> {
  const res = await authorizedFetch('/admin/reports/customers/points-provenance');
  return parseCatalogResponse<PointsProvenanceReport>(res);
}

/** What the Login PIN panel needs to know about a member. */
export type CustomerLoginStatus = {
  id: string;
  phoneE164: string;
  displayName: string | null;
  hasLoginPin: boolean;
  lastLoginAt: string | null;
};

export async function fetchCustomerLoginStatus(id: string): Promise<CustomerLoginStatus> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(id)}`);
  return parseCatalogResponse<CustomerLoginStatus>(res);
}

/** Sets a fresh random 6-digit login PIN. It is returned once and cannot be looked up again. */
export async function generateCustomerLoginPin(id: string): Promise<{ pin: string }> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(id)}/login-pin`, { method: 'POST' });
  return parseCatalogResponse<{ pin: string }>(res);
}

/** Removes the PIN; the member signs in with a WhatsApp code and chooses a new one. */
export async function clearCustomerLoginPin(id: string): Promise<{ cleared: boolean }> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(id)}/login-pin`, { method: 'DELETE' });
  return parseCatalogResponse<{ cleared: boolean }>(res);
}

export type LoyaltyLedgerEntry = {
  id: string;
  customerId: string;
  customerPhone?: string;
  deltaPoints: number;
  balanceAfter: number;
  referenceType: string | null;
  referenceId: string | null;
  reason: string;
  createdAt: string;
};

export async function adjustCustomerLoyalty(
  id: string,
  input: { deltaPoints: number; reason: string; referenceType?: string; referenceId?: string },
): Promise<{ customerId: string; pointsBalance: number }> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(id)}/loyalty/adjustments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<{ customerId: string; pointsBalance: number }>(res);
}

export async function fetchLoyaltyLedgerGlobal(limit = 20): Promise<LoyaltyLedgerEntry[]> {
  const res = await authorizedFetch(`/admin/loyalty-ledger?limit=${limit}`);
  return parseCatalogResponse<LoyaltyLedgerEntry[]>(res);
}

export type WalletTxnType = 'TOPUP' | 'SPEND' | 'REFUND' | 'MANUAL_ADJUSTMENT' | 'PROMOTIONAL_BONUS' | 'REVERSAL';

export type WalletSummary = {
  walletId: string;
  customerId: string;
  currentWalletBalance: number;
  lifetimeTopUpAmount: number;
  lifetimeSpentAmount: number;
  manualAdjustmentTotal: number;
  promotionalCreditTotal: number;
  pendingCredit: number;
  isFrozen: boolean;
  updatedAt: string;
};

export type WalletLedgerEntry = {
  id: string;
  customerId: string;
  customerPhone?: string;
  type: WalletTxnType;
  amountCents: number;
  balanceBefore: number;
  balanceAfter: number;
  reason: string;
  createdByType: string;
  createdBy: string | null;
  reversedByTxnId: string | null;
  createdAt: string;
};

export async function fetchCustomerWallet(
  id: string,
): Promise<{ summary: WalletSummary; transactions: WalletLedgerEntry[] }> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(id)}/wallet`);
  return parseCatalogResponse<{ summary: WalletSummary; transactions: WalletLedgerEntry[] }>(res);
}

export async function adjustCustomerWallet(
  id: string,
  input: { type: WalletTxnType; amountCents: number; reason: string; campaignCode?: string },
): Promise<{ entry: WalletLedgerEntry; summary: WalletSummary }> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(id)}/wallet/adjustments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<{ entry: WalletLedgerEntry; summary: WalletSummary }>(res);
}

export async function reverseWalletTransaction(
  id: string,
  transactionId: string,
  reason: string,
): Promise<{ original: WalletLedgerEntry; reversal: WalletLedgerEntry; summary: WalletSummary }> {
  const res = await authorizedFetch(
    `/admin/customers/${encodeURIComponent(id)}/wallet/reverse/${encodeURIComponent(transactionId)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    },
  );
  return parseCatalogResponse<{ original: WalletLedgerEntry; reversal: WalletLedgerEntry; summary: WalletSummary }>(res);
}

export async function setWalletFreeze(
  id: string,
  freeze: boolean,
): Promise<{ customerId: string; walletId: string; isFrozen: boolean; updatedAt: string }> {
  const res = await authorizedFetch(
    `/admin/customers/${encodeURIComponent(id)}/wallet/${freeze ? 'freeze' : 'unfreeze'}`,
    { method: 'POST' },
  );
  return parseCatalogResponse<{ customerId: string; walletId: string; isFrozen: boolean; updatedAt: string }>(res);
}

export async function fetchWalletLedgerGlobal(limit = 20): Promise<WalletLedgerEntry[]> {
  const res = await authorizedFetch(`/admin/wallet-ledger?limit=${limit}`);
  return parseCatalogResponse<WalletLedgerEntry[]>(res);
}

// --- Voucher campaigns (promo vouchers pushed to a member's wallet — distinct
// from the points-catalog vouchers surfaced elsewhere). ---

export type CampaignTemplateKey = 'WELCOME' | 'BIRTHDAY' | 'REFERRAL' | 'WINBACK' | 'SPEND_EARN' | 'CUSTOM';
export type CampaignVoucherType = 'PERCENTAGE' | 'FIXED_AMOUNT' | 'FREE_ITEM' | 'DELIVERY_DISCOUNT' | 'WALLET_TOPUP_CODE';
export type VoucherLifecycleStatus = 'ACTIVE' | 'LOCKED' | 'USED' | 'EXPIRED' | 'VOID';

export type CampaignTemplatePreset = {
  template: CampaignTemplateKey;
  codePrefix: string;
  voucherType: CampaignVoucherType;
  discountPercent?: number;
  discountAmountRM?: number;
  minSpendRM?: number;
  voucherValidDays: number;
  usageLimitPerUser: number;
  autoCreditTrigger: string | null;
  /** Applied when the template's own trigger is used and no value is typed. */
  defaultThreshold?: number;
  /** REFERRAL_PURCHASE: default minimum RM of the friend's first order. */
  qualifyingMinSpendRM?: number;
  tncText: string;
};

export async function fetchCampaignTemplates(): Promise<CampaignTemplatePreset[]> {
  const res = await authorizedFetch('/admin/campaigns/templates');
  return parseCatalogResponse<CampaignTemplatePreset[]>(res);
}

/** A campaign voucher in one member's wallet, as the admin sees it. */
export type MemberVoucher = {
  id: string;
  code: string;
  name: string;
  status: VoucherLifecycleStatus;
  /** ACTIVE with a date in the past counts as EXPIRED. */
  effectiveStatus: VoucherLifecycleStatus;
  expiresAt: string | null;
  issuedAt: string;
  usedAt: string | null;
  campaign: { id: string; name: string; code: string; discount: string } | null;
  withdrawnReason: string | null;
  /** False once it has been used. */
  canEdit: boolean;
};

export type MemberVouchersPayload = {
  member: { id: string; displayName: string | null; phoneE164: string };
  vouchers: MemberVoucher[];
};

export async function fetchMemberVouchers(customerId: string): Promise<MemberVouchersPayload> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(customerId)}/campaign-vouchers`);
  return parseCatalogResponse<MemberVouchersPayload>(res);
}

/** `expiresAt`: a yyyy-mm-dd day, or null for no expiry. `reinstate` brings a withdrawn voucher back. */
export async function updateMemberVoucher(
  customerId: string,
  voucherId: string,
  patch: { name?: string; expiresAt?: string | null; reinstate?: boolean; reason?: string },
): Promise<MemberVouchersPayload> {
  const res = await authorizedFetch(
    `/admin/customers/${encodeURIComponent(customerId)}/campaign-vouchers/${encodeURIComponent(voucherId)}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) },
  );
  return parseCatalogResponse<MemberVouchersPayload>(res);
}

export async function revokeMemberVoucher(
  customerId: string,
  voucherId: string,
  reason?: string,
): Promise<MemberVouchersPayload> {
  const res = await authorizedFetch(
    `/admin/customers/${encodeURIComponent(customerId)}/campaign-vouchers/${encodeURIComponent(voucherId)}/revoke`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) },
  );
  return parseCatalogResponse<MemberVouchersPayload>(res);
}

export async function issueMemberVoucher(
  customerId: string,
  input: { campaignId: string; expiresAt?: string; reason?: string },
): Promise<MemberVouchersPayload> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(customerId)}/campaign-vouchers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<MemberVouchersPayload>(res);
}

/** One day of points redeemed by cashiers at the counter. */
export type CounterRedemptionsDay = {
  date: string;
  totals: {
    count: number;
    undone: number;
    pointsSpent: number;
    cashDiscountCents: number;
    withoutReceipt: number;
  };
  items: Array<{
    id: string;
    createdAt: string;
    status: 'ACTIVE' | 'UNDONE';
    member: { id: string; displayName: string | null; phoneE164: string };
    rewardTitle: string;
    pointsSpent: number;
    discountCents: number | null;
    percentageOff: number | null;
    voucherCode: string;
    verification: 'QR' | 'PHONE';
    staffCode: string;
    staffName: string | null;
    salesplayReceiptRef: string | null;
    undoneAt: string | null;
    undoneByStaff: string | null;
    undoReason: string | null;
  }>;
};

export async function fetchCounterRedemptions(date?: string): Promise<CounterRedemptionsDay> {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  const res = await authorizedFetch(`/admin/counter-redemptions${qs}`);
  return parseCatalogResponse<CounterRedemptionsDay>(res);
}

export type CampaignSummary = {
  id: string;
  code: string;
  name: string;
  template: CampaignTemplateKey;
  voucherType: CampaignVoucherType;
  status: 'active' | 'scheduled' | 'ended' | 'paused';
  vouchersIssued: number;
  totalRedemptionCap: number | null;
  discountDisplay: string;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  linkedRewards: number;
  autoCreditTrigger: AutoCreditTrigger | null;
};

export async function fetchCampaigns(): Promise<CampaignSummary[]> {
  const res = await authorizedFetch('/admin/campaigns');
  return parseCatalogResponse<CampaignSummary[]>(res);
}

export type CampaignIssuedVoucher = {
  id: string;
  code: string;
  name: string;
  status: VoucherLifecycleStatus;
  expiresAt: string | null;
  usedAt: string | null;
  createdAt: string;
  customer: { id: string; displayName: string | null; phoneE164: string } | null;
};

export const AUTO_CREDIT_TRIGGERS = [
  'NEW_MEMBER',
  'BIRTHDAY',
  'REFERRAL_PURCHASE',
  'REFERRAL_COUNT',
  'INACTIVE_DAYS',
  'MIN_PURCHASE',
  'ALL_MEMBERS',
] as const;
export type AutoCreditTrigger = (typeof AUTO_CREDIT_TRIGGERS)[number];

export type CampaignDetail = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  voucherType: CampaignVoucherType;
  percentageOff: number | null;
  fixedAmountOffRM: number | null;
  minSpendRM: number | null;
  isActive: boolean;
  /** Email members who agreed to marketing emails when they are issued this voucher (no code in the email). */
  emailOnIssue: boolean;
  startsAt: string | null;
  endsAt: string | null;
  voucherValidDays: number;
  usageLimitPerUser: number | null;
  totalRedemptionCap: number | null;
  tncText: string | null;
  /** null = manual issue only. MIN_PURCHASE's threshold is stored in sen; others are plain counts or days. */
  autoCreditTrigger: AutoCreditTrigger | null;
  autoCreditThreshold: number | null;
  /** REFERRAL_PURCHASE: the friend's first order must reach this many RM. null = no minimum. */
  qualifyingMinSpendRM: number | null;
  vouchers: CampaignIssuedVoucher[];
  stats: Partial<Record<VoucherLifecycleStatus, number>>;
};

export async function fetchCampaignDetail(id: string): Promise<CampaignDetail> {
  const res = await authorizedFetch(`/admin/campaigns/${encodeURIComponent(id)}`);
  return parseCatalogResponse<CampaignDetail>(res);
}

export type CreateCampaignInput = {
  template: CampaignTemplateKey;
  name: string;
  description?: string;
  voucherType: CampaignVoucherType;
  discountPercent?: number;
  discountAmountRM?: number;
  minSpendRM?: number;
  trigger: {
    type: 'AUTO' | 'MANUAL' | 'POINTS_REDEEM';
    criteria?: AutoCreditTrigger;
    /** Days ahead, per-referrer max, referral count, days inactive, or RM spend (MIN_PURCHASE only — converted to sen server-side). Omit for the template default. */
    thresholdValue?: number;
  };
  /** REFERRAL_PURCHASE: minimum RM of the friend's first order. Omit for the template default (RM30); 0 = none. */
  qualifyingMinSpendRM?: number;
  startsAt: string;
  endsAt?: string;
  voucherValidDays?: number;
  maxTotalIssued?: number;
  usageLimitPerUser?: number;
  tncText?: string;
  emailOnIssue?: boolean;
};

export async function createCampaign(input: CreateCampaignInput): Promise<CampaignSummary> {
  const res = await authorizedFetch('/admin/campaigns', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<CampaignSummary>(res);
}

export type UpdateCampaignInput = Partial<{
  name: string;
  description: string;
  discountPercent: number;
  discountAmountRM: number;
  minSpendRM: number;
  startsAt: string;
  endsAt: string;
  voucherValidDays: number;
  maxTotalIssued: number;
  usageLimitPerUser: number;
  tncText: string;
  isActive: boolean;
  emailOnIssue: boolean;
  /** '' clears the trigger (manual issue only). */
  autoCreditTrigger: AutoCreditTrigger | '';
  autoCreditThresholdValue: number;
  /** REFERRAL_PURCHASE: minimum RM of the friend's first order; 0 clears it. */
  qualifyingMinSpendRM: number;
}>;

export async function updateCampaign(id: string, input: UpdateCampaignInput): Promise<CampaignDetail> {
  const res = await authorizedFetch(`/admin/campaigns/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<CampaignDetail>(res);
}

/** `force` confirms removing unused vouchers from members' wallets; the server never deletes used ones. */
export async function deleteCampaign(id: string, force = false): Promise<void> {
  const res = await authorizedFetch(`/admin/campaigns/${encodeURIComponent(id)}${force ? '?force=true' : ''}`, { method: 'DELETE' });
  if (!res.ok) {
    const data = await parseJson<{ message?: string | string[] }>(res);
    throw new Error(extractMessage(data, res));
  }
}

export async function issueCampaignVoucherToCustomer(
  campaignId: string,
  customerId: string,
  input: { expiresAt?: string; reason?: string } = {},
): Promise<CampaignIssuedVoucher> {
  const res = await authorizedFetch(
    `/admin/campaigns/${encodeURIComponent(campaignId)}/issue/${encodeURIComponent(customerId)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) },
  );
  return parseCatalogResponse<CampaignIssuedVoucher>(res);
}

export async function issueCampaignToAllActive(
  campaignId: string,
  reason?: string,
): Promise<{ issued: number; failed: number; skipped: number; skippedBirthday: number; eligible: number }> {
  const res = await authorizedFetch(`/admin/campaigns/${encodeURIComponent(campaignId)}/issue-all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  return parseCatalogResponse<{ issued: number; failed: number; skipped: number; skippedBirthday: number; eligible: number }>(res);
}

/** Push a campaign's voucher to a chosen set of members. Anyone already holding one is skipped. */
export async function issueCampaignToCustomers(
  campaignId: string,
  customerIds: string[],
  reason?: string,
): Promise<{ issued: number; failed: number; skippedHolding: number; skippedBirthday: number }> {
  const res = await authorizedFetch(`/admin/campaigns/${encodeURIComponent(campaignId)}/bulk-issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customerIds, reason }),
  });
  return parseCatalogResponse<{ issued: number; failed: number; skippedHolding: number; skippedBirthday: number }>(res);
}

/** Runs the birthday, win-back and all-members sweeps now instead of waiting for the schedule. */
export async function runVoucherAutomationNow(): Promise<{ birthday: number; winback: number; allMembers: number }> {
  const res = await authorizedFetch('/admin/campaigns/run-automation', { method: 'POST' });
  return parseCatalogResponse<{ birthday: number; winback: number; allMembers: number }>(res);
}

/** How long someone must have been a member before a birthday voucher counts. */
export type BirthdayGateSettings = {
  /** Days the account must exist. 0 = no gate. */
  minMembershipDays: number;
};

export async function fetchBirthdayGateSettings(): Promise<BirthdayGateSettings> {
  const res = await authorizedFetch('/admin/campaigns/birthday-gate');
  const data = await parseJson<BirthdayGateSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function updateBirthdayGateSettings(
  settings: BirthdayGateSettings,
): Promise<BirthdayGateSettings> {
  const res = await authorizedFetch('/admin/campaigns/birthday-gate', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const data = await parseJson<BirthdayGateSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function revokeCampaignVoucher(voucherId: string, reason?: string): Promise<void> {
  const res = await authorizedFetch(`/admin/campaigns/vouchers/${encodeURIComponent(voucherId)}/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) {
    const data = await parseJson<{ message?: string | string[] }>(res);
    throw new Error(extractMessage(data, res));
  }
}

// --- In-store voucher redemption (member's active vouchers, either points-
// catalog or campaign-issued, marked used to prevent reuse after the discount
// is applied manually at the till). ---

export type RedeemableVoucher = {
  id: string;
  source: 'CATALOG' | 'CAMPAIGN';
  code: string;
  title: string;
  discountLabel: string;
  expiresAt: string | null;
  locked: boolean;
};

export async function fetchRedeemableVouchers(customerId: string): Promise<RedeemableVoucher[]> {
  const res = await authorizedFetch(`/admin/customers/${encodeURIComponent(customerId)}/vouchers/redeemable`);
  return parseCatalogResponse<RedeemableVoucher[]>(res);
}

export async function redeemVoucherInStore(
  customerId: string,
  voucherId: string,
  source: 'CATALOG' | 'CAMPAIGN',
  reason?: string,
): Promise<void> {
  const res = await authorizedFetch(
    `/admin/customers/${encodeURIComponent(customerId)}/vouchers/${encodeURIComponent(voucherId)}/redeem`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source, reason }) },
  );
  if (!res.ok) {
    const data = await parseJson<{ message?: string | string[] }>(res);
    throw new Error(extractMessage(data, res));
  }
}

// --- Gift rewards (points-redeemable reward catalog) ---

export type RewardType = 'FREE_ITEM' | 'DISCOUNT_VOUCHER' | 'LIMITED_TIME';

export type RewardCatalogEntry = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  rewardType: RewardType;
  pointsCost: number;
  voucherCampaignId: string | null;
  visibleInRewardsWallet: boolean;
  isActive: boolean;
  tncText: string | null;
  createdAt: string;
};

export async function fetchRewardCatalog(): Promise<RewardCatalogEntry[]> {
  const res = await authorizedFetch('/admin/rewards-workflow/reward-catalog');
  return parseCatalogResponse<RewardCatalogEntry[]>(res);
}

export type RewardCatalogInput = {
  code?: string;
  name?: string;
  description?: string;
  rewardType?: RewardType;
  pointsCost?: number;
  voucherCampaignId?: string;
  isActive?: boolean;
  visibleInRewardsWallet?: boolean;
  tncText?: string;
};

export async function createRewardCatalogEntry(input: RewardCatalogInput): Promise<RewardCatalogEntry> {
  const res = await authorizedFetch('/admin/rewards-workflow/reward-catalog', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<RewardCatalogEntry>(res);
}

export async function updateRewardCatalogEntry(id: string, input: RewardCatalogInput): Promise<RewardCatalogEntry> {
  const res = await authorizedFetch(`/admin/rewards-workflow/reward-catalog/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseCatalogResponse<RewardCatalogEntry>(res);
}

export type PickupSlotRule = {
  start: string;
  label: string;
  weekdays: number[];
  leadMinutes: number;
  cutoffTime: string | null;
  capacity: number | null;
  /** When the window closes. With no lead time the slot stays orderable until then. */
  endTime?: string | null;
};

export type PickupRules = {
  timeZone: string;
  openTime: string;
  closeTime: string;
  /** Opening hours for particular weekdays (keys 0 = Sunday … 6); other days use openTime–closeTime. */
  weekdayHours?: Record<string, { open: string; close: string }>;
  closedWeekdays: number[];
  closedDates: string[];
  maxAdvanceDays: number;
  /** Days of notice for a cart holding any of `preorderCategories`. 0 = off. */
  preorderDays: number;
  preorderCategories: string[];
  /** "In-store today": collect today from what the kitchen counted. */
  inStore: {
    enabled: boolean;
    categories: string[];
    prepMinutes: number;
    cutoffMinutes: number;
  };
  slots: PickupSlotRule[];
};

export async function fetchPickupRules(): Promise<PickupRules> {
  const res = await authorizedFetch('/admin/shop/pickup-rules');
  const data = await parseJson<PickupRules & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function updatePickupRules(rules: PickupRules): Promise<PickupRules> {
  const res = await authorizedFetch('/admin/shop/pickup-rules', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(rules),
  });
  const data = await parseJson<PickupRules & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function deleteRewardCatalogEntry(id: string): Promise<void> {
  const res = await authorizedFetch(`/admin/rewards-workflow/reward-catalog/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const data = await parseJson<{ message?: string | string[] }>(res);
    throw new Error(extractMessage(data, res));
  }
}


/** What the member app's Orders page shows. */
export type MemberOrdersSettings = {
  /** Finished orders stay on a member's Orders page for this many days. */
  historyDays: number;
};

export async function fetchMemberOrdersSettings(): Promise<MemberOrdersSettings> {
  const res = await authorizedFetch('/admin/shop/member-orders-settings');
  const data = await parseJson<MemberOrdersSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function updateMemberOrdersSettings(
  settings: MemberOrdersSettings,
): Promise<MemberOrdersSettings> {
  const res = await authorizedFetch('/admin/shop/member-orders-settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const data = await parseJson<MemberOrdersSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

/** Percent off whole cakes when the collection day is at least `minDaysAhead` days away. */
export type EarlyOrderDiscountSettings = {
  enabled: boolean;
  percent: number;
  minDaysAhead: number;
};

export async function fetchEarlyOrderDiscountSettings(): Promise<EarlyOrderDiscountSettings> {
  const res = await authorizedFetch('/admin/shop/early-order-discount');
  const data = await parseJson<EarlyOrderDiscountSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function updateEarlyOrderDiscountSettings(
  settings: EarlyOrderDiscountSettings,
): Promise<EarlyOrderDiscountSettings> {
  const res = await authorizedFetch('/admin/shop/early-order-discount', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const data = await parseJson<EarlyOrderDiscountSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

/** Delivery at checkout: on/off and Moja Maison's WhatsApp number for courier help. */
export type DeliverySettings = {
  enabled: boolean;
  /** Digits with country code; empty = not set. */
  whatsappNumber: string;
  /** Members can choose "Ship to me" for nationwide products (cookies). */
  shippingEnabled: boolean;
  /** Flat parcel fee in sen. */
  shippingFeeCents: number;
  /** Shipping is free when the goods come to more than this many sen; 0 = never. */
  freeShippingOverCents: number;
  /** Postcode prefixes local (courier) delivery covers; empty = anywhere. */
  localDeliveryPostcodes: string[];
};

export async function fetchDeliverySettings(): Promise<DeliverySettings> {
  const res = await authorizedFetch('/admin/shop/delivery-settings');
  const data = await parseJson<DeliverySettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function updateDeliverySettings(settings: DeliverySettings): Promise<DeliverySettings> {
  const res = await authorizedFetch('/admin/shop/delivery-settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const data = await parseJson<DeliverySettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

/** Credit top-ups: on/off, the allowed range, and the bonus members earn. Amounts are in sen. */
export type TopUpSettings = {
  enabled: boolean;
  minTopUpCents: number;
  maxTopUpCents: number;
  /** Top up at least `topUpCents`, get `bonusCents` extra. The server keeps these ascending. */
  tiers: { topUpCents: number; bonusCents: number }[];
};

export async function fetchTopUpSettings(): Promise<TopUpSettings> {
  const res = await authorizedFetch('/admin/wallet/topup-settings');
  const data = await parseJson<TopUpSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}

export async function updateTopUpSettings(settings: TopUpSettings): Promise<TopUpSettings> {
  const res = await authorizedFetch('/admin/wallet/topup-settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const data = await parseJson<TopUpSettings & { message?: string | string[] }>(res);
  if (!res.ok) throw new Error(extractMessage(data, res));
  return data;
}
