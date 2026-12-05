/**
 * FoodBridge — NGO Live Feed & Claims Controller (ngo.html)
 *
 * Features:
 * - Strict route guard (verified NGO only)
 * - Real-time available food cards via onSnapshot(where('status', '==', 'available'), limit(50))
 * - Live search, category filter, diet filter, and sort (Newest / Expiring Soonest)
 * - Live 1-second expiry countdown ticker; expired items automatically hidden from active feed
 * - Race-condition-safe transactional "Claim Pickup" using Firestore runTransaction()
 * - "My Claims" tab via onSnapshot(where('claimedBy', '==', uid), limit(50)) with donor contact info
 */

import {
  collection,
  doc,
  query,
  where,
  limit,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';
import {
  db,
  OperationType,
  handleFirestoreError,
  CATEGORY_LABELS,
  DIET_LABELS,
  STATUS_LABELS,
  DEFAULT_CATEGORY_IMAGES,
  sanitizeImageUrl,
  formatRelativeTime,
  getExpiryCountdown,
  showToast,
  initThemeToggle,
} from './firebase-config.js';
import { guardRoute, bindLogoutButtons } from './auth.js';
import { syncClaimToSupabase } from './supabase-client.js';

let currentUser = null;
let currentProfile = null;
let availableDonations = [];
let myClaims = [];
let activeTab = 'feed'; // 'feed' | 'claims'
let countdownInterval = null;

// ============================================================================
// 1. Bootstrap & Route Guard
// ============================================================================
async function initNgoDashboard() {
  initThemeToggle();
  bindLogoutButtons();
  initMobileSidebar();

  const { user, profile } = await guardRoute('ngo');
  currentUser = user;
  currentProfile = profile;

  document.getElementById('guard-loading')?.classList.add('hidden');
  document.getElementById('dashboard-shell')?.classList.remove('hidden');

  const ngoName = profile.orgName || profile.name;
  setText('sidebar-ngo-name', ngoName);
  setText(
    'sidebar-ngo-meta',
    profile.regNo ? `Reg #${profile.regNo} · ${profile.city}` : `Verified NGO · ${profile.city}`
  );

  bindNavigationTabs();
  bindFilterControls();
  subscribeToAvailableFeed();
  subscribeToMyClaims();
  startCountdownTicker();

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function initMobileSidebar() {
  const toggleBtn = document.getElementById('mobile-sidebar-toggle');
  const sidebar = document.getElementById('dashboard-sidebar');
  if (!toggleBtn || !sidebar) return;

  toggleBtn.addEventListener('click', () => {
    sidebar.classList.toggle('open');
  });

  document.addEventListener('click', (e) => {
    if (
      sidebar.classList.contains('open') &&
      !sidebar.contains(e.target) &&
      !toggleBtn.contains(e.target)
    ) {
      sidebar.classList.remove('open');
    }
  });
}

// ============================================================================
// 2. Navigation & Filter Controls
// ============================================================================
function bindNavigationTabs() {
  document.querySelectorAll('[data-ngo-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.getAttribute('data-ngo-tab') || 'feed';
      document.querySelectorAll('[data-ngo-tab]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });

      document.getElementById('section-live-feed')?.classList.toggle('hidden', activeTab !== 'feed');
      document.getElementById('section-my-claims')?.classList.toggle('hidden', activeTab !== 'claims');
      document.getElementById('dashboard-sidebar')?.classList.remove('open');
    });
  });
}

function bindFilterControls() {
  const ids = ['filter-search', 'filter-category', 'filter-diet', 'filter-sort'];
  ids.forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', renderAvailableGrid);
      el.addEventListener('change', renderAvailableGrid);
    }
  });
}

// ============================================================================
// 3. Real-Time Firestore Listeners
// ============================================================================
function subscribeToAvailableFeed() {
  const grid = document.getElementById('live-feed-grid');
  renderGridSkeletons(grid);

  const q = query(
    collection(db, 'donations'),
    where('status', '==', 'available'),
    limit(50)
  );

  const unsub = onSnapshot(
    q,
    (snapshot) => {
      availableDonations = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      updateKpis();
      renderAvailableGrid();
    },
    (error) => {
      grid.textContent = '';
      const errState = buildEmptyState(
        'Could not load live food feed',
        'Please check your connection or refresh the page.'
      );
      grid.appendChild(errState);
      handleFirestoreError(error, OperationType.LIST, 'donations');
    }
  );

  window.addEventListener('beforeunload', () => unsub());
}

function subscribeToMyClaims() {
  const claimsGrid = document.getElementById('my-claims-grid');
  renderGridSkeletons(claimsGrid);

  const q = query(
    collection(db, 'donations'),
    where('claimedBy', '==', currentUser.uid),
    limit(50)
  );

  const unsub = onSnapshot(
    q,
    (snapshot) => {
      myClaims = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const aMs = a.claimedAt?.toMillis?.() || Date.now();
          const bMs = b.claimedAt?.toMillis?.() || Date.now();
          return bMs - aMs;
        });

      updateKpis();
      renderClaimsGrid();
    },
    (error) => {
      claimsGrid.textContent = '';
      claimsGrid.appendChild(
        buildEmptyState('Could not load your claims', 'Please refresh to try again.')
      );
      handleFirestoreError(error, OperationType.LIST, 'donations');
    }
  );

  window.addEventListener('beforeunload', () => unsub());
}

function updateKpis() {
  const activeFresh = availableDonations.filter((item) => !getExpiryCountdown(item.expiresAt).expired);
  const urgentSoon = activeFresh.filter((item) => getExpiryCountdown(item.expiresAt).urgent);
  const pendingPickup = myClaims.filter((item) => item.status === 'claimed');
  const completedPickups = myClaims.filter((item) => item.status === 'picked_up');

  setText('kpi-available-now', String(activeFresh.length));
  setText('kpi-expiring-soon', String(urgentSoon.length));
  setText('kpi-pending-pickup', String(pendingPickup.length));
  setText('kpi-completed-pickups', String(completedPickups.length));

  setText('nav-count-feed', String(activeFresh.length));
  setText('nav-count-claims', String(myClaims.length));
}

// ============================================================================
// 4. Rendering Live Food Cards & My Claims
// ============================================================================
function renderGridSkeletons(container) {
  if (!container) return;
  container.textContent = '';
  for (let i = 0; i < 3; i += 1) {
    const skel = document.createElement('div');
    skel.className = 'skeleton-card';
    skel.innerHTML = `
      <div class="skeleton" style="aspect-ratio: 4/3; width: 100%;"></div>
      <div class="skeleton" style="height: 20px; width: 70%;"></div>
      <div class="skeleton" style="height: 14px; width: 90%;"></div>
      <div class="skeleton" style="height: 44px; width: 100%; margin-top: 8px;"></div>
    `;
    container.appendChild(skel);
  }
}

function renderAvailableGrid() {
  const grid = document.getElementById('live-feed-grid');
  if (!grid) return;

  const keyword = (document.getElementById('filter-search')?.value || '').trim().toLowerCase();
  const category = document.getElementById('filter-category')?.value || 'all';
  const diet = document.getElementById('filter-diet')?.value || 'all';
  const sortBy = document.getElementById('filter-sort')?.value || 'newest';

  // Filter out expired items and apply user filters
  const filtered = availableDonations.filter((item) => {
    const { expired } = getExpiryCountdown(item.expiresAt);
    if (expired) return false;
    if (category !== 'all' && item.category !== category) return false;
    if (diet !== 'all' && item.dietType !== diet) return false;
    if (keyword) {
      const hay = `${item.title} ${item.donorName} ${item.address} ${item.description || ''}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (sortBy === 'expiring') {
      const aExp = a.expiresAt?.toMillis?.() || Number.MAX_SAFE_INTEGER;
      const bExp = b.expiresAt?.toMillis?.() || Number.MAX_SAFE_INTEGER;
      return aExp - bExp;
    }
    const aCreated = a.createdAt?.toMillis?.() || Date.now();
    const bCreated = b.createdAt?.toMillis?.() || Date.now();
    return bCreated - aCreated;
  });

  grid.textContent = '';

  if (filtered.length === 0) {
    const hasFilter = keyword || category !== 'all' || diet !== 'all';
    grid.appendChild(
      buildEmptyState(
        hasFilter ? 'No matching surplus food found' : 'No live surplus donations right now',
        hasFilter
          ? 'Try clearing your search or category filters to see all available pickups.'
          : 'New postings from local restaurants, hostels, and caterers will appear here automatically.'
      )
    );
    return;
  }

  for (const item of filtered) {
    grid.appendChild(buildFoodCard(item, false));
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function renderClaimsGrid() {
  const grid = document.getElementById('my-claims-grid');
  if (!grid) return;
  grid.textContent = '';

  if (myClaims.length === 0) {
    grid.appendChild(
      buildEmptyState(
        'No claimed pickups yet',
        'Browse the Live Surplus Feed and click "Claim Pickup" to reserve food for your NGO.'
      )
    );
    return;
  }

  for (const item of myClaims) {
    grid.appendChild(buildFoodCard(item, true));
  }

  if (window.lucide) {
    window.lucide.createIcons();
  }
}

function buildFoodCard(item, isClaimView) {
  const countdown = getExpiryCountdown(item.expiresAt);
  const safeImg = sanitizeImageUrl(item.imageUrl) || DEFAULT_CATEGORY_IMAGES[item.category] || '';

  const card = document.createElement('article');
  card.className = `food-card ${!isClaimView && countdown.expired ? 'is-expired' : ''}`.trim();
  card.dataset.donationId = item.id;

  // Media slot with Zero-Broken-Image fallback
  const media = document.createElement('div');
  media.className = 'food-card-media';
  if (safeImg) {
    const img = document.createElement('img');
    img.src = safeImg;
    img.alt = `${item.title} from ${item.donorName}`;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      media.textContent = '';
      media.appendChild(buildMediaFallback(item.category));
    });
    media.appendChild(img);
  } else {
    media.appendChild(buildMediaFallback(item.category));
  }
  card.appendChild(media);

  // Body
  const body = document.createElement('div');
  body.className = 'food-card-body';

  const top = document.createElement('div');
  top.className = 'food-card-top';

  const title = document.createElement('h3');
  title.className = 'food-card-title';
  title.textContent = item.title;

  const statusBadge = document.createElement('span');
  statusBadge.className = `status-badge status-${item.status}`;
  statusBadge.textContent = STATUS_LABELS[item.status] || item.status;

  top.append(title, statusBadge);
  body.appendChild(top);

  // Clean unboxed metadata with typographic separators
  const meta = document.createElement('div');
  meta.className = 'meta-line';
  meta.textContent = `${item.donorName} · ${CATEGORY_LABELS[item.category] || item.category} · ${DIET_LABELS[item.dietType] || item.dietType}`;
  body.appendChild(meta);

  if (item.description) {
    const desc = document.createElement('p');
    desc.className = 'food-card-desc';
    desc.textContent = item.description;
    body.appendChild(desc);
  }

  // Details Table
  const details = document.createElement('div');
  details.className = 'food-card-details';

  const addRow = (label, value, extraClass = '', attrName = null, attrVal = null) => {
    const row = document.createElement('div');
    row.className = 'detail-row';
    const l = document.createElement('span');
    l.className = 'detail-row-label';
    l.textContent = label;
    const v = document.createElement('span');
    v.className = `detail-row-val ${extraClass}`.trim();
    v.textContent = value;
    if (attrName && attrVal) v.setAttribute(attrName, attrVal);
    row.append(l, v);
    details.appendChild(row);
  };

  addRow('Quantity', `${item.quantity} ${item.unit}`, 'tabular');
  addRow('Pickup address', item.address);

  if (!isClaimView) {
    addRow(
      'Best before',
      countdown.label,
      `tabular ${countdown.urgent ? 'countdown-urgent' : ''}`,
      'data-countdown-ms',
      String(item.expiresAt?.toMillis?.() || 0)
    );
    addRow('Posted', formatRelativeTime(item.createdAt));
  } else {
    // Show Donor Contact details clearly in My Claims
    const phoneRow = document.createElement('div');
    phoneRow.className = 'detail-row';
    const pl = document.createElement('span');
    pl.className = 'detail-row-label';
    pl.textContent = 'Donor contact';
    const phoneLink = document.createElement('a');
    phoneLink.className = 'detail-row-val link-btn tabular';
    phoneLink.href = `tel:${item.phone}`;
    phoneLink.textContent = item.phone;
    phoneRow.append(pl, phoneLink);
    details.appendChild(phoneRow);

    addRow(
      item.status === 'picked_up' ? 'Picked up' : 'Claimed',
      formatRelativeTime(item.status === 'picked_up' ? item.pickedUpAt : item.claimedAt)
    );
  }

  body.appendChild(details);

  // Footer CTA
  const footer = document.createElement('div');
  footer.className = 'food-card-footer';

  if (!isClaimView) {
    const claimBtn = document.createElement('button');
    claimBtn.type = 'button';
    claimBtn.className = 'btn btn-primary btn-full';
    claimBtn.textContent = 'Claim Pickup';
    claimBtn.disabled = countdown.expired;
    claimBtn.addEventListener('click', () => handleClaimPickup(item, claimBtn));
    footer.appendChild(claimBtn);
  } else {
    const note = document.createElement('span');
    note.className = 'field-hint';
    note.textContent =
      item.status === 'picked_up'
        ? 'Pickup verified by donor. Thank you for rescuing this food!'
        : 'Coordinate arrival with the donor — they will mark this picked up on handover.';
    footer.appendChild(note);
  }

  body.appendChild(footer);
  card.appendChild(body);
  return card;
}

function buildMediaFallback(category) {
  const wrap = document.createElement('div');
  wrap.className = 'food-card-fallback';

  const icon = document.createElement('i');
  const iconMap = {
    cooked_meal: 'utensils',
    bakery: 'croissant',
    produce: 'sprout',
    packaged: 'package',
    other: 'shopping-basket',
  };
  icon.setAttribute('data-lucide', iconMap[category] || 'utensils');

  const label = document.createElement('span');
  label.style.fontWeight = '600';
  label.style.fontSize = '0.875rem';
  label.textContent = CATEGORY_LABELS[category] || 'Surplus Food';

  wrap.append(icon, label);
  return wrap;
}

function buildEmptyState(heading, copy) {
  const wrap = document.createElement('div');
  wrap.className = 'empty-state';
  wrap.style.gridColumn = '1 / -1';

  const h3 = document.createElement('h3');
  h3.textContent = heading;
  const p = document.createElement('p');
  p.textContent = copy;

  wrap.append(h3, p);
  return wrap;
}

// ============================================================================
// 5. Transactional "Claim Pickup" (Prevents Double-Claim Race Conditions)
// ============================================================================
async function handleClaimPickup(item, btn) {
  const { expired } = getExpiryCountdown(item.expiresAt);
  if (expired) {
    showToast('Item expired', 'This food posting has passed its best-before time.', 'error');
    renderAvailableGrid();
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Claiming...';

  const donationRef = doc(db, 'donations', item.id);
  const ngoName = (currentProfile.orgName || currentProfile.name || 'Partner NGO').slice(0, 120);

  try {
    await runTransaction(db, async (tx) => {
      const freshSnap = await tx.get(donationRef);
      if (!freshSnap.exists()) {
        throw new Error('DONATION_NOT_FOUND');
      }
      const data = freshSnap.data();
      if (data.status !== 'available' || data.claimedBy !== null) {
        throw new Error('ALREADY_CLAIMED');
      }
      if (data.expiresAt && data.expiresAt.toMillis() <= Date.now()) {
        throw new Error('EXPIRED');
      }

      tx.update(donationRef, {
        status: 'claimed',
        claimedBy: currentUser.uid,
        claimedByName: ngoName,
        claimedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    syncClaimToSupabase(item, currentProfile);

    showToast(
      'Pickup claimed!',
      `"${item.title}" is reserved for ${ngoName}. View donor phone & address in My Claims.`,
      'success'
    );
  } catch (error) {
    if (error?.message === 'ALREADY_CLAIMED') {
      showToast(
        'Already claimed',
        'Another NGO claimed this pickup a moment ago.',
        'error'
      );
    } else if (error?.message === 'DONATION_NOT_FOUND') {
      showToast('Unavailable', 'This posting was removed by the donor.', 'error');
    } else if (error?.message === 'EXPIRED') {
      showToast('Expired', 'This posting just passed its best-before window.', 'error');
    } else {
      showToast('Claim failed', 'Could not reserve this pickup. Please try again.', 'error');
      handleFirestoreError(error, OperationType.UPDATE, `donations/${item.id}`);
    }
    btn.disabled = false;
    btn.textContent = 'Claim Pickup';
  }
}

// ============================================================================
// 6. Live 1-Second Expiry Countdown Ticker
// ============================================================================
function startCountdownTicker() {
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = window.setInterval(() => {
    let anyExpiredNow = false;
    document.querySelectorAll('[data-countdown-ms]').forEach((el) => {
      const ms = Number(el.getAttribute('data-countdown-ms'));
      if (!ms) return;
      const { label, expired, urgent } = getExpiryCountdown(new Date(ms));
      el.textContent = label;
      el.classList.toggle('countdown-urgent', urgent);
      if (expired) anyExpiredNow = true;
    });

    if (anyExpiredNow) {
      updateKpis();
      renderAvailableGrid();
    }
  }, 1000);

  window.addEventListener('beforeunload', () => {
    if (countdownInterval) clearInterval(countdownInterval);
  });
}

// Launch
initNgoDashboard();
