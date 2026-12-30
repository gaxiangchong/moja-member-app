/* Moja member simulator console.
 *
 * The member's own journey runs against the real public API — /auth,
 * /customers/me, /payments, /rewards-wallet — so what this exercises is the
 * product itself. Only what a browser cannot reach (the ops queue behind its
 * key, the POS webhook, admin fixtures, the notification feed) goes through
 * /sim. The page is served from the API's own origin, so there is no CORS to
 * arrange and no token to configure.
 */
'use strict';

var PIN = '246810';

var state = {
  config: null,
  member: null, // { token, id, phone, name }
  products: [],
  vouchers: [],
  rewards: [],
  fixtures: null,
  deviceToken: null,
  lastNoteId: 0,
  openNotes: {},
};

// --- plumbing ---------------------------------------------------------------

function $(id) { return document.getElementById(id); }

function log(message, kind) {
  var box = $('log');
  var line = document.createElement('div');
  line.className = 'line' + (kind ? ' ' + kind : '');
  var t = document.createElement('span');
  t.className = 't';
  t.textContent = new Date().toLocaleTimeString();
  line.appendChild(t);
  line.appendChild(document.createTextNode(message));
  box.insertBefore(line, box.firstChild);
  while (box.childNodes.length > 200) box.removeChild(box.lastChild);
}

/** One call to the API. Throws an Error carrying the server's own message. */
async function api(method, path, opts) {
  opts = opts || {};
  var headers = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.token) headers.authorization = 'Bearer ' + opts.token;
  var res = await fetch(path, {
    method: method,
    headers: headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  var text = await res.text();
  var data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  if (!res.ok) {
    var msg = data && typeof data === 'object'
      ? (data.message || data.code || JSON.stringify(data))
      : String(data || res.status);
    if (Array.isArray(msg)) msg = msg.join('; ');
    var err = new Error(method + ' ' + path + ' → ' + res.status + ': ' + msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

function asMember(method, path, body) {
  if (!state.member) throw new Error('No member is signed in.');
  return api(method, path, { token: state.member.token, body: body });
}

/** Wraps a button click: disables it, logs the outcome, refreshes the view. */
function action(id, label, fn, opts) {
  opts = opts || {};
  var btn = $(id);
  if (!btn) return;
  btn.addEventListener('click', async function () {
    btn.disabled = true;
    try {
      var detail = await fn();
      log(label + (detail ? ' — ' + detail : ''), 'ok');
      if (opts.refresh !== false) await refreshAll();
    } catch (err) {
      log(label + ' failed: ' + err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });
}

function money(cents) {
  return 'RM ' + ((cents || 0) / 100).toFixed(2);
}

function randomPhone() {
  return '011' + String(Math.floor(10000000 + Math.random() * 89999999));
}

function idemKey(tag) {
  return 'sim-' + tag + '-' + Date.now().toString(36) + '-' +
    Math.floor(Math.random() * 1e6).toString(36);
}

// --- configuration banner ----------------------------------------------------

function flag(id, on, text) {
  var el = $(id);
  el.textContent = text;
  el.className = 'flag ' + (on ? 'on' : 'off');
}

async function loadConfig() {
  var c = await api('GET', '/sim/config');
  state.config = c;
  flag('flagPayments', c.demoPayments, c.demoPayments ? 'demo payments' : 'LIVE payments');
  flag('flagOtp', c.otpMode === 'mock', 'otp: ' + c.otpMode);
  flag('flagEmail', c.emailConfigured, c.emailConfigured ? 'email live' : 'email captured only');
  flag('flagPush', c.pushConfigured, c.pushConfigured ? 'push live' : 'push captured only');
  flag('flagStaff', c.staffAlert.on || c.staffAlertCaptured,
    c.staffAlert.on
      ? 'staff alert → ' + c.staffAlert.recipient
      : c.staffAlertCaptured
        ? 'staff alert captured'
        : 'staff alert off');

  var box = $('warnings');
  box.innerHTML = '';
  if (c.warnings && c.warnings.length) {
    var head = document.createElement('strong');
    head.textContent = 'Worth knowing on this host:';
    var ul = document.createElement('ul');
    c.warnings.forEach(function (w) {
      var li = document.createElement('li');
      li.textContent = w;
      ul.appendChild(li);
    });
    box.appendChild(head);
    box.appendChild(ul);
  }
}

// --- members ------------------------------------------------------------------

async function signUp() {
  var phone = randomPhone();
  var name = ($('suName').value || 'Sim Member').trim();
  var email = 'sim.' + Date.now().toString(36) + '@example.com';
  var birthday = $('suBirthday').value || null;
  var referral = ($('suReferral').value || '').trim();

  await api('POST', '/auth/otp/request', {
    body: { phone: phone, purpose: 'register', email: email },
  });
  var code = state.config.otpFixedCode;
  if (!code) {
    throw new Error('OTP_MOCK_FIXED_CODE is unset, so this console cannot complete the code step.');
  }
  var verify = await api('POST', '/auth/otp/verify', {
    body: Object.assign({ phone: phone, code: code, email: email },
      referral ? { referralCode: referral } : {}),
  });
  var pin = await api('POST', '/auth/pin/set-initial', {
    body: { setupToken: verify.setupToken, pin: PIN, pinConfirm: PIN },
  });
  var token = pin.accessToken;
  await api('PATCH', '/customers/me', {
    token: token,
    body: Object.assign({ displayName: name, email: email },
      birthday ? { birthday: birthday } : {}),
  });
  var me = await api('GET', '/customers/me', { token: token });
  await api('POST', '/sim/members/claim', {
    body: { customerId: me.id, label: name },
  });
  state.member = {
    token: token,
    id: me.id,
    // The server normalises 011… to +6011…; the picker and the POS webhook
    // both want that form, so keep it rather than what was typed.
    phone: me.phoneE164 || phone,
    name: name,
  };
  state.deviceToken = null;
  await loadMembers();
  $('memberPicker').value = state.member.phone;
  return name + ' on ' + state.member.phone +
    (me.referralCode ? ', referral code ' + me.referralCode : '');
}

async function pinLogin() {
  var phone = $('memberPicker').value;
  if (!phone) throw new Error('Pick a member first.');
  var out = await api('POST', '/auth/pin/login', { body: { phone: phone, pin: PIN } });
  var me = await api('GET', '/customers/me', { token: out.accessToken });
  state.member = {
    token: out.accessToken,
    id: me.id,
    phone: me.phoneE164 || phone,
    name: me.displayName || phone,
  };
  state.deviceToken = null;
  return 'signed in as ' + state.member.name;
}

async function loadMembers() {
  var members = await api('GET', '/sim/members');
  var sel = $('memberPicker');
  var current = sel.value;
  sel.innerHTML = '<option value="">—</option>';
  members.forEach(function (m) {
    var o = document.createElement('option');
    o.value = m.phoneE164;
    o.textContent = (m.displayName || 'Member') + ' · ' + m.phoneE164;
    sel.appendChild(o);
  });
  sel.value = current;
}

// --- the member's live state ----------------------------------------------------

function setGroupsEnabled(on) {
  ['grpMember', 'grpOrder', 'grpMoney', 'grpRewards', 'grpBento'].forEach(function (id) {
    $(id).disabled = !on;
  });
}

async function refreshMember() {
  if (!state.member) {
    setGroupsEnabled(false);
    $('memberBadge').textContent = 'nobody signed in';
    $('memberState').innerHTML = '';
    $('memberOrders').innerHTML = '<tr><td colspan="4" class="empty">No member signed in.</td></tr>';
    return;
  }
  setGroupsEnabled(true);
  var me = await asMember('GET', '/customers/me');
  var wallet = await asMember('GET', '/customers/me/wallet');
  var rewardsWallet = await asMember('GET', '/rewards-wallet/me');
  var orders = await asMember('GET', '/customers/me/orders?limit=20');
  var devices = await asMember('GET', '/customers/me/devices');

  $('memberBadge').textContent = (me.displayName || 'Member') + ' · ' + state.member.phone;

  // Three balances, and they really are three things: loyalty points, the
  // stored wallet that pays for orders, and the rewards wallet that gift codes
  // credit. Showing one would hide where a top-up or a gift actually landed.
  var points = (me.loyalty && me.loyalty.pointsBalance) || 0;
  var credits = (wallet && wallet.summary && wallet.summary.currentWalletBalance) || 0;
  var rewardsBalance = (rewardsWallet && rewardsWallet.wallet &&
    rewardsWallet.wallet.walletBalance) || 0;
  var pairs = [
    ['Points', String(points)],
    ['Wallet credits', money(credits)],
    ['Rewards wallet', money(rewardsBalance)],
    ['Tier', me.memberTier || '—'],
    ['Referral code', me.referralCode || '—'],
    ['Email', me.email || '—'],
    ['Birthday', me.birthday ? String(me.birthday).slice(0, 10) : '—'],
    ['App installs', String(((devices && devices.devices) || []).length)],
  ];
  $('memberState').innerHTML = pairs.map(function (p) {
    return '<dt></dt><dd></dd>';
  }).join('');
  var nodes = $('memberState').childNodes;
  pairs.forEach(function (p, i) {
    nodes[i * 2].textContent = p[0];
    nodes[i * 2 + 1].textContent = p[1];
  });

  state.vouchers = (rewardsWallet && rewardsWallet.vouchers) || [];
  fillVouchers();
  renderMemberOrders(orders);
}

function fillVouchers() {
  var sel = $('voucherPicker');
  var current = sel.value;
  sel.innerHTML = '<option value="">—</option>';
  state.vouchers
    .filter(function (v) { return (v.status || 'ACTIVE') === 'ACTIVE'; })
    .forEach(function (v) {
      var o = document.createElement('option');
      o.value = v.id;
      o.textContent = (v.name || v.code || 'Voucher') +
        (v.discountAmountCents ? ' · ' + money(v.discountAmountCents) : '');
      sel.appendChild(o);
    });
  sel.value = current;
}

function renderMemberOrders(orders) {
  var rows = (orders && orders.orders) || (Array.isArray(orders) ? orders : []);
  var body = $('memberOrders');
  body.innerHTML = '';
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="4" class="empty">No orders yet.</td></tr>';
    return;
  }
  rows.forEach(function (o) {
    var tr = document.createElement('tr');
    var num = document.createElement('td');
    num.textContent = '#' + o.orderNumber;
    var st = document.createElement('td');
    var pill = document.createElement('span');
    pill.className = 'pill ' + o.status;
    pill.textContent = o.status;
    st.appendChild(pill);
    var total = document.createElement('td');
    total.textContent = money(o.totalCents);
    var act = document.createElement('td');
    if (o.status === 'placed') {
      var b = document.createElement('button');
      b.className = 'danger small';
      b.textContent = 'Cancel';
      b.addEventListener('click', async function () {
        b.disabled = true;
        try {
          await asMember('POST', '/customers/me/orders/' + o.id + '/cancel');
          log('Member cancelled #' + o.orderNumber, 'ok');
          await refreshAll();
        } catch (err) {
          log('Cancel failed: ' + err.message, 'err');
          b.disabled = false;
        }
      });
      act.appendChild(b);
    }
    [num, st, total, act].forEach(function (td) { tr.appendChild(td); });
    body.appendChild(tr);
  });
}

// --- catalog and ordering ---------------------------------------------------

async function loadProducts() {
  var list = await api('GET', '/shop/catalog/products');
  var products = Array.isArray(list) ? list : list.products || [];
  state.products = [];
  products.forEach(function (p) {
    if (p.isActive === false || p.soldOut) return;
    (p.variants || []).forEach(function (v) {
      if (v.available === false || !v.priceCents) return;
      state.products.push({
        productId: p.id,
        name: p.name,
        variantLabel: v.label || null,
        unitPriceCents: v.priceCents,
        // Drives the pre-order notice at checkout, so it has to travel with
        // the product rather than be guessed when the order is built.
        categories: p.category ? [p.category] : (p.categories || []),
      });
    });
  });
  var sel = $('productPicker');
  sel.innerHTML = '';
  state.products.forEach(function (p, i) {
    var o = document.createElement('option');
    o.value = String(i);
    o.textContent = p.name + (p.variantLabel ? ' (' + p.variantLabel + ')' : '') +
      ' · ' + money(p.unitPriceCents);
    sel.appendChild(o);
  });
  if (!state.products.length) {
    sel.innerHTML = '<option value="">No purchasable product in the catalog</option>';
  }
}

/**
 * First pickup slot the shop would actually accept.
 *
 * Starting at tomorrow is not enough: a cart holding a pre-order category (a
 * whole cake, say) needs the shop's notice period, and checkout re-checks it,
 * so the search begins at the earliest date the availability rules allow and
 * asks for the cart's own categories.
 */
async function firstPickupSlot(categories) {
  var rules = await api('GET', '/shop/availability-rules');
  var from = (rules.preorder && rules.preorder.earliestDate) || rules.today;
  var query = categories && categories.length
    ? '&categories=' + encodeURIComponent(categories.join(','))
    : '';
  var start = new Date(from + 'T00:00:00Z').getTime();
  for (var i = 0; i < 21; i += 1) {
    var date = new Date(start + i * 86400000).toISOString().slice(0, 10);
    var day = await api('GET', '/shop/pickup-slots?date=' + date + query);
    var slot = (day.slots || []).find(function (s) { return s.available; });
    if (!day.closed && slot) return { date: date, slot: slot.start };
  }
  throw new Error('No pickup slot the shop would accept in the three weeks from ' +
    from + ' — check the pickup rules and capacity.');
}

async function buildOrder() {
  var pick = state.products[Number($('productPicker').value)];
  if (!pick) throw new Error('No product selected.');
  var qty = Math.max(1, Number($('orderQty').value) || 1);
  var kind = $('fulfilment').value;
  var order = {
    totalCents: pick.unitPriceCents * qty,
    fulfilmentType: kind,
    lines: [{
      productId: pick.productId,
      name: pick.name,
      variantLabel: pick.variantLabel,
      unitPriceCents: pick.unitPriceCents,
      qty: qty,
    }],
  };
  // IN_STORE reserves today's count, so it fails on a product the kitchen has
  // not stocked for today; PICKUP reserves against the chosen day instead.
  if (kind === 'PICKUP') {
    var slot = await firstPickupSlot(pick.categories);
    order.scheduledDate = slot.date;
    order.scheduledSlot = slot.slot;
    order.fulfillmentSummary = ['Date: ' + slot.date, 'Time: ' + slot.slot];
  }
  if (kind === 'DELIVERY') {
    order.deliveryMethod = 'LOCAL';
    order.delivery = {
      address: $('addrLine').value || '12 Jalan Bangsar, Kuala Lumpur',
      contactName: state.member.name,
      contactPhone: state.member.phone,
      arrangement: 'MOJA',
    };
    order.fulfillmentSummary = ['Deliver to: ' + order.delivery.address];
  }
  return order;
}

async function placeOrder(pay) {
  var order = await buildOrder();
  var voucherId = $('voucherPicker').value || undefined;
  var credits = $('payWith').value === 'credits';
  var body = {
    order: order,
    idempotencyKey: idemKey('order'),
  };
  if (voucherId) body.voucherId = voucherId;
  var checkoutReward = $('checkoutRewardPicker').value;
  if (checkoutReward) body.rewardDefinitionId = checkoutReward;
  if (credits) body.payWithCredits = true;
  else body.channelCode = 'TOUCHNGO';

  var checkout = await api('POST', '/payments/xendit/shop-order', {
    token: state.member.token,
    body: body,
  });
  var orderId = checkout.orderId || (checkout.order && checkout.order.id);
  if (!pay) {
    return 'order ' + (checkout.orderNumber ? '#' + checkout.orderNumber : orderId) +
      ' left unpaid';
  }
  if (credits || checkout.status === 'PAID' || checkout.paid) {
    return 'paid from credits';
  }
  if (!state.config.demoPayments) {
    return 'handed off to Xendit — finish it at ' + (checkout.redirectUrl || 'the payment page');
  }
  await api('POST', '/payments/demo/complete-shop-order', {
    token: state.member.token,
    body: { orderId: orderId },
  });
  return 'paid in demo mode';
}

// --- ops queue ----------------------------------------------------------------

var NEXT = {
  placed: ['preparing', 'ready', 'completed', 'cancelled'],
  preparing: ['ready', 'completed', 'cancelled'],
  ready: ['completed', 'cancelled'],
  pending_payment: ['cancelled'],
  completed: [],
  cancelled: [],
  refunded: [],
};

async function loadQueue() {
  var data = await api('GET', '/sim/queue');
  var orders = data.pending || [];
  var box = $('queue');
  box.innerHTML = '';
  if (data.history && data.history.length) {
    var note = document.createElement('p');
    note.className = 'muted';
    note.style.fontSize = '12px';
    note.style.margin = '0 0 8px';
    note.textContent = data.history.length + ' completed order(s) not shown.';
    box.appendChild(note);
  }
  if (!orders.length) {
    var none = document.createElement('p');
    none.className = 'empty';
    none.textContent = 'Nothing waiting in the kitchen.';
    box.appendChild(none);
    return;
  }
  orders.forEach(function (o) {
    var card = document.createElement('div');
    card.style.cssText = 'border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-bottom:8px';
    var head = document.createElement('div');
    head.style.cssText = 'display:flex;gap:8px;align-items:baseline';
    var num = document.createElement('strong');
    num.textContent = '#' + o.orderNumber;
    var pill = document.createElement('span');
    pill.className = 'pill ' + o.status;
    pill.textContent = o.status;
    var kind = document.createElement('span');
    kind.className = 'muted';
    kind.style.fontSize = '12px';
    kind.textContent = (o.fulfilmentType || '') + ' · ' + money(o.totalCents);
    head.appendChild(num); head.appendChild(pill); head.appendChild(kind);
    card.appendChild(head);

    if (o.customerName || o.customer) {
      var who = document.createElement('div');
      who.className = 'muted';
      who.style.fontSize = '12px';
      who.textContent = o.customerName || (o.customer && o.customer.displayName) || '';
      card.appendChild(who);
    }
    var items = (o.lines || []).map(function (l) {
      return l.qty + ' × ' + l.name + (l.variantLabel ? ' (' + l.variantLabel + ')' : '');
    });
    if (items.length) {
      var li = document.createElement('div');
      li.style.fontSize = '12px';
      li.textContent = items.join(', ');
      card.appendChild(li);
    }

    var acts = document.createElement('div');
    acts.className = 'actions';
    (NEXT[o.status] || []).forEach(function (next) {
      var b = document.createElement('button');
      b.className = (next === 'cancelled' ? 'danger small' : 'ghost small');
      b.textContent = next;
      b.addEventListener('click', async function () {
        b.disabled = true;
        try {
          await api('PATCH', '/sim/orders/' + o.id + '/status', {
            body: next === 'cancelled'
              ? { status: next, reason: 'Simulated from the console' }
              : { status: next },
          });
          log('Kitchen moved #' + o.orderNumber + ' to ' + next, 'ok');
          await refreshAll();
        } catch (err) {
          log('Status change failed: ' + err.message, 'err');
          b.disabled = false;
        }
      });
      acts.appendChild(b);
    });
    card.appendChild(acts);
    box.appendChild(card);
  });
}

// --- notification feed ---------------------------------------------------------

async function pollFeed() {
  try {
    var out = await api('GET', '/sim/notifications?since=' + state.lastNoteId);
    (out.items || []).forEach(addNote);
  } catch (err) {
    /* The API may be restarting; the next tick picks it up. */
  }
}

function addNote(n) {
  state.lastNoteId = Math.max(state.lastNoteId, n.id);
  var feed = $('feed');
  var placeholder = feed.querySelector('.empty');
  if (placeholder) placeholder.remove();

  var el = document.createElement('div');
  el.className = 'note';
  el.dataset.open = state.openNotes[n.label] ? '1' : '0';

  var head = document.createElement('div');
  head.className = 'head';
  var ch = document.createElement('span');
  ch.className = 'ch ' + n.channel;
  ch.textContent = n.channel;
  var who = document.createElement('span');
  who.className = 'who ' + n.audience;
  who.textContent = (n.audience === 'staff' ? 'to the shop' : 'to the member') +
    ' · ' + n.to;
  var time = document.createElement('span');
  time.className = 'who';
  time.style.marginLeft = 'auto';
  time.textContent = new Date(n.at).toLocaleTimeString();
  head.appendChild(ch); head.appendChild(who); head.appendChild(time);

  var subject = document.createElement('div');
  subject.className = 'subject';
  subject.textContent = n.subject || n.label || '(no subject)';

  var meta = document.createElement('div');
  meta.className = 'meta';
  var verdict = document.createElement('span');
  verdict.className = n.delivered ? 'yep' : 'nope';
  verdict.textContent = n.delivered ? 'delivered' : (n.detail || 'not sent');
  meta.appendChild(verdict);
  if (n.label) {
    meta.appendChild(document.createTextNode(' · ' + n.label));
  }

  var body = document.createElement('pre');
  body.textContent = n.text || '(no text part)';

  el.appendChild(head);
  el.appendChild(subject);
  el.appendChild(meta);
  el.appendChild(body);
  el.addEventListener('click', function (ev) {
    if (ev.target.tagName === 'PRE') return;
    el.dataset.open = el.dataset.open === '1' ? '0' : '1';
  });

  feed.insertBefore(el, feed.firstChild);
  while (feed.childNodes.length > 120) feed.removeChild(feed.lastChild);
}

// --- rewards --------------------------------------------------------------------

async function loadRewards() {
  var out = await api('GET', '/sim/rewards');
  state.rewards = out.pointsRewards || [];
  state.checkoutRewards = out.checkoutRewards || [];

  fillSelect('rewardPicker', state.rewards, function (r) {
    return (r.name || r.code) + ' · ' + (r.pointsCost || 0) + ' pts';
  });
  fillSelect('checkoutRewardPicker', state.checkoutRewards, function (r) {
    return (r.title || r.code) + ' · ' + (r.pointsCost || 0) + ' pts → ' +
      money(r.rebateValueSen || 0);
  });
}

/** Refills a <select> from a list without losing the current choice. */
function fillSelect(id, rows, label) {
  var sel = $(id);
  if (!sel) return;
  var current = sel.value;
  sel.innerHTML = '<option value="">—</option>';
  rows.forEach(function (r) {
    var o = document.createElement('option');
    o.value = r.id;
    o.textContent = label(r);
    sel.appendChild(o);
  });
  sel.value = current;
}

// --- refresh ----------------------------------------------------------------------

var refreshing = false;
async function refreshAll() {
  if (refreshing) return;
  refreshing = true;
  try {
    await refreshMember();
    await loadRewards();
    await loadQueue();
    await pollFeed();
  } catch (err) {
    log('Refresh failed: ' + err.message, 'err');
  } finally {
    refreshing = false;
  }
}

// --- wiring ---------------------------------------------------------------------

action('btnSignUp', 'Signed up a member', signUp);
action('btnPinLogin', 'PIN login', pinLogin);
action('btnSignOut', 'Signed out', async function () {
  if (state.member && state.deviceToken) {
    try {
      await asMember('DELETE', '/customers/me/devices', { token: state.deviceToken });
    } catch (e) { /* the member is going anyway */ }
  }
  state.member = null;
  state.deviceToken = null;
  return 'token discarded';
});

action('btnRefresh', 'Refreshed', async function () { return ''; });

action('btnRegisterDevice', 'Registered a phone for push', async function () {
  state.deviceToken = 'sim-device-' + Date.now().toString(36) +
    '-' + Math.random().toString(36).slice(2, 10);
  await asMember('POST', '/customers/me/devices', {
    token: state.deviceToken, platform: 'android', appVersion: '1.0.0 (sim)',
  });
  return 'this member now has an app install';
});

action('btnUnregisterDevice', 'Forgot the phone', async function () {
  if (!state.deviceToken) {
    throw new Error('This console has not registered a phone for the member signed in now.');
  }
  await asMember('DELETE', '/customers/me/devices', { token: state.deviceToken });
  state.deviceToken = null;
  return 'the member has one less app install';
});

action('btnAddAddress', 'Saved an address', async function () {
  var out = await asMember('POST', '/customers/me/addresses', {
    label: 'Home',
    line1: $('addrLine').value,
    city: 'Kuala Lumpur',
    isDefault: true,
  });
  return out && out.id ? 'address ' + out.id.slice(0, 8) : '';
});

action('btnListAddresses', 'Listed addresses', async function () {
  var list = await asMember('GET', '/customers/me/addresses');
  return (list.addresses || list || []).length + ' on file';
});

action('btnOrder', 'Placed an order', function () { return placeOrder(true); });
action('btnOrderUnpaid', 'Placed an unpaid order', function () { return placeOrder(false); });

action('btnTopUp', 'Topped up the wallet', async function () {
  var rm = Math.max(1, Number($('topupRm').value) || 50);
  var options = await asMember('GET', '/payments/xendit/wallet-topup/options');
  if (!options.enabled) {
    throw new Error('Wallet top-up is switched off for this shop. Turn it on in ' +
      'the admin dashboard (Wallet → top-up settings) to simulate it.');
  }
  var cents = Math.round(rm * 100);
  if (cents < options.minTopUpCents || cents > options.maxTopUpCents) {
    throw new Error('Top-up must be between ' + money(options.minTopUpCents) +
      ' and ' + money(options.maxTopUpCents) + ' on this shop.');
  }
  var session = await asMember('POST', '/payments/xendit/wallet-topup', {
    amountCents: cents,
    channelCode: 'TOUCHNGO',
  });
  if (!state.config.demoPayments) {
    return 'handed off to Xendit — finish it at ' + (session.redirectUrl || 'the payment page');
  }
  await asMember('POST', '/payments/demo/complete-wallet-topup', {
    referenceId: session.referenceId,
  });
  return 'RM' + rm.toFixed(2) + ' added';
});

action('btnReceipt', 'Posted a POS receipt', async function () {
  var rm = Number($('receiptRm').value) || 45.9;
  var out = await api('POST', '/sim/in-store-receipt', {
    body: { phoneE164: state.member.phone, amountRm: rm },
  });
  return 'receipt ' + out.receiptId + ' for RM' + rm.toFixed(2);
});

action('btnSeed', 'Seeded reward fixtures', async function () {
  state.fixtures = await api('POST', '/sim/seed/rewards', { body: {} });
  return state.fixtures.created.length
    ? 'created ' + state.fixtures.created.join(', ')
    : 'already in place';
});

action('btnGiftVoucher', 'Gifted a voucher', async function () {
  if (!state.fixtures) state.fixtures = await api('POST', '/sim/seed/rewards', { body: {} });
  await api('POST', '/sim/seed/gift-voucher', {
    body: { customerId: state.member.id, campaignId: state.fixtures.giftCampaignId },
  });
  return 'RM20 voucher is in the member\'s wallet';
});

action('btnRedeemReward', 'Redeemed a reward with points', async function () {
  var id = $('rewardPicker').value;
  if (!id) throw new Error('Pick a reward. Seed the fixtures first if the list is empty.');
  await asMember('POST', '/rewards-wallet/me/redeem-reward/' + id, {
    idempotencyKey: idemKey('redeem'),
  });
  return '';
});

action('btnNewGiftCode', 'Made a gift code', async function () {
  var out = await api('POST', '/sim/seed/gift-code', { body: { amountSen: 2000 } });
  $('giftCode').value = out.code;
  return out.code + ' is worth ' + money(out.amountSen);
});

action('btnRedeemGift', 'Redeemed a gift code', async function () {
  var code = ($('giftCode').value || '').trim();
  if (!code) throw new Error('Enter or generate a gift code first.');
  await asMember('POST', '/rewards-wallet/me/redeem-gift-code', {
    code: code, idempotencyKey: idemKey('gift'),
  });
  return code + ' credited to the wallet';
});

action('btnBentoPackages', 'Loaded bento packages', async function () {
  var out = await asMember('GET', '/bento/packages');
  var packages = out.packages || out || [];
  var sel = $('bentoPackage');
  sel.innerHTML = '';
  packages.forEach(function (p) {
    var o = document.createElement('option');
    o.value = p.code;
    o.textContent = p.name + (p.priceCents ? ' · ' + money(p.priceCents) : '');
    sel.appendChild(o);
  });
  return packages.length + ' package(s)';
});

function bentoBody() {
  var code = $('bentoPackage').value;
  if (!code) throw new Error('Load the packages and pick one first.');
  return {
    packageCode: code,
    mealOption: 'LUNCH_AND_DINNER',
    lunchVariant: 'MEAT',
    dinnerVariant: 'MEAT',
    riceType: 'WHITE',
    includeDrinkAddon: false,
    sets: 1,
  };
}

action('btnBentoQuote', 'Quoted a bento plan', async function () {
  var q = await asMember('POST', '/bento/subscriptions/quote', bentoBody());
  return money(q.totalCents || q.total || 0);
});

action('btnBentoCheckout', 'Subscribed to a bento plan', async function () {
  var out = await asMember('POST', '/bento/subscriptions/checkout',
    Object.assign(bentoBody(), { channelCode: 'TOUCHNGO' }));
  var subId = out.subscriptionId || (out.subscription && out.subscription.id);
  if (!state.config.demoPayments) {
    return 'handed off to Xendit — finish it at ' + (out.redirectUrl || 'the payment page');
  }
  await asMember('POST', '/payments/demo/complete-bento-subscription',
    { subscriptionId: subId });
  return 'subscription paid';
});

action('btnQueue', 'Refreshed the queue', async function () { return ''; });

action('btnClearFeed', 'Cleared the feed', async function () {
  await api('DELETE', '/sim/notifications');
  $('feed').innerHTML = '<p class="empty" style="padding:0 14px">Cleared.</p>';
  state.lastNoteId = 0;
  return '';
}, { refresh: false });

action('btnReset', 'Reset the simulator', async function () {
  if (!window.confirm('Delete every member this console created, with their orders, vouchers and wallets?')) {
    throw new Error('cancelled');
  }
  var out = await api('POST', '/sim/reset', { body: {} });
  state.member = null;
  state.deviceToken = null;
  await loadMembers();
  return out.deleted + ' member(s) deleted';
});

$('memberPicker').addEventListener('change', function () {
  if ($('memberPicker').value) log('Picked ' + $('memberPicker').value + ' — press "Sign in with PIN".');
});

// --- start -------------------------------------------------------------------------

(async function boot() {
  try {
    await loadConfig();
    await loadMembers();
    await loadProducts();
    await loadQueue();
    await pollFeed();
    log('Console ready.', 'ok');
  } catch (err) {
    log('Startup failed: ' + err.message, 'err');
  }
  setInterval(function () {
    if ($('followFeed').checked) void pollFeed();
  }, 2000);
})();
