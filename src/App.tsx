/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, lazy, Suspense } from 'react';
import { BrandLogo } from './components/BrandLogo';
import {
  Navbar,
  PortalMode,
  CustomerPage,
  ShopkeeperTab,
} from './components/Navbar';
import { HeroHeader } from './components/HeroHeader';
import { OrderReviewModal } from './components/OrderReviewModal';
import { ReceiptModal } from './components/ReceiptModal';
import { PickupAlertModal } from './components/PickupAlertModal';
import { PICKUP_PARAM } from './utils/pickupQr';
import { InstallAppPage, INSTALL_PARAM } from './components/InstallAppPage';
import { AuthModal } from './components/AuthModal';
import { ShopkeeperAccessModal } from './components/ShopkeeperAccessModal';
import { ShopStatusControlModal } from './components/ShopStatusControlModal';
import { NotificationDrawer } from './components/NotificationDrawer';
import { AuthScreen, AuthMode } from './components/AuthScreen';
import { markAppLoggedIn } from './utils/appInstallSession';
import { syncPushAfterLogin, disablePushForThisDevice } from './utils/push';
import { PushPrompt } from './components/PushPrompt';
import { LogoIntro, introNotPlayedThisSession } from './components/LogoIntro';
import { BrandedLoader } from './components/BrandedLoader';
import {
  LEGAL_PAGE_PATHS,
  getLegalPageFromPath,
  type LegalPageId,
} from './config/legalRoutes';

// Lazy-loaded heavy screens & PDF/payment modules to keep initial JS bundle lean
const UploadAndConfigure = lazy(() =>
  import('./components/UploadAndConfigure').then((m) => ({ default: m.UploadAndConfigure }))
);
const OrderTrackingView = lazy(() =>
  import('./components/OrderTrackingView').then((m) => ({ default: m.OrderTrackingView }))
);
const CustomerOrdersView = lazy(() =>
  import('./components/CustomerOrdersView').then((m) => ({ default: m.CustomerOrdersView }))
);
const MyWalletView = lazy(() =>
  import('./components/MyWalletView').then((m) => ({ default: m.MyWalletView }))
);
const PaymentModal = lazy(() =>
  import('./components/PaymentModal').then((m) => ({ default: m.PaymentModal }))
);
const PaymentSuccessModal = lazy(() =>
  import('./components/PaymentSuccessModal').then((m) => ({ default: m.PaymentSuccessModal }))
);
const OwnerDashboard = lazy(() =>
  import('./components/OwnerDashboard').then((m) => ({ default: m.OwnerDashboard }))
);
const PickupKioskView = lazy(() =>
  import('./components/PickupKioskView').then((m) => ({ default: m.PickupKioskView }))
);
const SecurityCommandCenter = lazy(() =>
  import('./components/SecurityCommandCenter').then((m) => ({ default: m.SecurityCommandCenter }))
);
const AnalyticsDashboardView = lazy(() =>
  import('./components/AnalyticsDashboardView').then((m) => ({ default: m.AnalyticsDashboardView }))
);
const OwnerPaymentSettings = lazy(() =>
  import('./components/OwnerPaymentSettings').then((m) => ({ default: m.OwnerPaymentSettings }))
);
const TransactionHistoryView = lazy(() =>
  import('./components/TransactionHistoryView').then((m) => ({ default: m.TransactionHistoryView }))
);
const OwnerProfileModal = lazy(() =>
  import('./components/OwnerProfileModal').then((m) => ({ default: m.OwnerProfileModal }))
);
const PriceCalculatorView = lazy(() =>
  import('./components/PriceCalculatorView').then((m) => ({ default: m.PriceCalculatorView }))
);
const PRICE_CALCULATOR_PATH = '/price-calculator';
const isPriceCalculatorPath = (pathname: string) =>
  pathname.replace(/\/+$/, '').toLowerCase() === PRICE_CALCULATOR_PATH;

const LegalPageView = lazy(() =>
  import('./components/LegalPageView').then((m) => ({ default: m.LegalPageView }))
);
import {
  Order,
  PricingSettings,
  User,
  NotificationItem,
  ShopStatusInfo,
  Wallet,
  WalletTransaction,
} from './types/printease';
import {
  getClientStoredShopStatus,
  saveClientStoredShopStatus,
  getClientStoredWallet,
  saveClientStoredWallet,
  getClientStoredWalletTxs,
  saveClientStoredWalletTxs,
  getClientCurrentUser,
  saveClientCurrentUser,
  DEFAULT_PRICING,
  DEFAULT_WALLET,
} from './data/mockData';
import { playOrderAlertSound } from './utils/audio';
import {
  User as UserIcon,
  Printer,
  Phone,
  MapPin,
} from 'lucide-react';
import { apiFetch } from './config/api';
import { SHOP_INFO } from './config/shop';
import { isOrderPaid, pruneExpiredOrders } from './utils/orderUtils';

const STORAGE_DELETED_ORDERS_KEY = 'printease_deleted_order_ids';

const getLocallyDeletedOrderIds = (): Set<string> => {
  try {
    const raw = localStorage.getItem(STORAGE_DELETED_ORDERS_KEY);
    return new Set<string>(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set<string>();
  }
};

const recordLocallyDeletedOrderIds = (ids: string[]) => {
  try {
    const set = getLocallyDeletedOrderIds();
    ids.filter(Boolean).forEach((id) => set.add(id));
    localStorage.setItem(STORAGE_DELETED_ORDERS_KEY, JSON.stringify(Array.from(set).slice(-300)));
  } catch {}
};

// Helper: Local storage for acknowledged pickup alerts so they NEVER repeat
const getStoredAcknowledgedPickups = (): Set<string> => {
  try {
    const raw = localStorage.getItem('printease_acknowledged_pickups');
    const list = raw ? JSON.parse(raw) : [];
    return new Set<string>(Array.isArray(list) ? list : []);
  } catch {
    return new Set<string>();
  }
};

const saveStoredAcknowledgedPickup = (orderId: string) => {
  try {
    const set = getStoredAcknowledgedPickups();
    set.add(orderId);
    localStorage.setItem('printease_acknowledged_pickups', JSON.stringify(Array.from(set)));
  } catch {}
};

// Helper: Local storage for orders created by THIS customer account on this browser
const getOrderOwnerKey = (user?: User | null): string => {
  if (!user) return '';
  return user.id || user.email?.toLowerCase() || '';
};

const getMyPlacedOrderIds = (ownerKey?: string): Set<string> => {
  if (!ownerKey) return new Set<string>();
  try {
    const raw = localStorage.getItem(`printease_my_order_ids_${ownerKey}`);
    return new Set<string>(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set<string>();
  }
};

const registerMyPlacedOrder = (orderId: string, ownerKey?: string) => {
  if (!ownerKey) return;
  try {
    const set = getMyPlacedOrderIds(ownerKey);
    set.add(orderId);
    localStorage.setItem(`printease_my_order_ids_${ownerKey}`, JSON.stringify(Array.from(set)));
  } catch {}
};

const filterOrdersForCustomer = (list: Order[], user: User | null): Order[] => {
  if (!user) return [];
  const ownerKey = getOrderOwnerKey(user);
  const myIds = getMyPlacedOrderIds(ownerKey);
  const userId = user.id;
  const userEmail = user.email?.toLowerCase();

  return list.filter((ord) => {
    if (userId && ord.user_id && ord.user_id === userId) return true;
    if (userEmail && ord.customer_email && ord.customer_email.toLowerCase() === userEmail) return true;
    if (!ord.user_id && !ord.customer_email && myIds.has(ord.order_id)) return true;
    return false;
  });
};

function getTrackOrderIdFromPath(pathname: string): string {
  const match = pathname.match(/^\/track\/([A-Za-z0-9_-]+)/i);
  return match ? decodeURIComponent(match[1]).toUpperCase() : '';
}

export default function App() {
  // Public legal & contact pages (accessible without logging in via /privacy, /terms, /refund-policy, /contact)
  const [legalPage, setLegalPage] = useState<LegalPageId | null>(() => {
    if (typeof window === 'undefined') return null;
    return getLegalPageFromPath(window.location.pathname);
  });

  // "Download app" QR link (?install=1): show the install page first, before login
  const [showInstallPage, setShowInstallPage] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && new URL(window.location.href).searchParams.has(INSTALL_PARAM);
    } catch {
      return false;
    }
  });
  const handleCloseInstallPage = () => {
    setShowInstallPage(false);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete(INSTALL_PARAM);
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    } catch {
      // ignore
    }
  };

  // Public price calculator (/price-calculator), usable without logging in
  const [showPriceCalculator, setShowPriceCalculator] = useState<boolean>(() =>
    typeof window !== 'undefined' ? isPriceCalculatorPath(window.location.pathname) : false
  );
  const handleOpenPriceCalculator = () => {
    setShowPriceCalculator(true);
    if (typeof window !== 'undefined' && !isPriceCalculatorPath(window.location.pathname)) {
      window.history.pushState({ priceCalculator: true }, '', PRICE_CALCULATOR_PATH);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const handleClosePriceCalculator = () => {
    setShowPriceCalculator(false);
    if (typeof window !== 'undefined' && isPriceCalculatorPath(window.location.pathname)) {
      window.history.pushState({}, '', '/');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenLegalPage = (page: LegalPageId) => {
    setLegalPage(page);
    if (typeof window !== 'undefined') {
      const targetPath = LEGAL_PAGE_PATHS[page];
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ legalPage: page }, '', targetPath);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleCloseLegalPage = () => {
    setLegalPage(null);
    if (typeof window !== 'undefined') {
      if (getLegalPageFromPath(window.location.pathname)) {
        window.history.pushState({}, '', '/');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Main Portal: 'customer' (Student) vs 'shopkeeper' (Owner)
  const [portal, setPortal] = useState<PortalMode>(() => {
    const saved = localStorage.getItem('printease_portal_mode');
    return saved === 'shopkeeper' ? 'shopkeeper' : 'customer';
  });

  // Customer sub-screens (supports deep-linking /track/PE12345)
  const [customerPage, setCustomerPage] = useState<CustomerPage>(() => {
    if (typeof window !== 'undefined' && getTrackOrderIdFromPath(window.location.pathname)) {
      return 'track';
    }
    return 'upload';
  });
  const [customerOrdersTab, setCustomerOrdersTab] = useState<'orders' | 'files'>('orders');
  const [navigationKey, setNavigationKey] = useState<number>(0);
  const [trackingOrderId, setTrackingOrderId] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return getTrackOrderIdFromPath(window.location.pathname);
    }
    return '';
  });

  // Keep browser back/forward navigation synced for legal pages and /track/:orderId
  useEffect(() => {
    const handlePopState = () => {
      setShowPriceCalculator(isPriceCalculatorPath(window.location.pathname));
      const nextLegal = getLegalPageFromPath(window.location.pathname);
      setLegalPage(nextLegal);
      if (!nextLegal) {
        const trackId = getTrackOrderIdFromPath(window.location.pathname);
        if (trackId) {
          setTrackingOrderId(trackId);
          setCustomerPage('track');
        }
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Smooth universal transition & translation for ALL navigation buttons
  const handleSelectCustomerPage = (page: CustomerPage, subTab?: 'orders' | 'files') => {
    setNavigationKey((prev) => prev + 1);

    if (page === 'files') {
      setCustomerOrdersTab('files');
      setCustomerPage('orders');
      requestAnimationFrame(() => {
        setTimeout(() => {
          const el = document.getElementById('orders-section');
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else {
            window.scrollTo({ top: 320, behavior: 'smooth' });
          }
        }, 60);
      });
      return;
    }

    if (page === 'orders') {
      setCustomerOrdersTab(subTab || 'orders');
    }

    setCustomerPage(page);

    requestAnimationFrame(() => {
      setTimeout(() => {
        const targetId = `${page}-section`;
        const el = document.getElementById(targetId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          window.scrollTo({ top: page === 'upload' ? 380 : 0, behavior: 'smooth' });
        }
      }, 60);
    });
  };

  // Shopkeeper sub-tabs
  const [shopkeeperTab, setShopkeeperTab] = useState<ShopkeeperTab>('queue');

  // Pickup QR link opened with the phone camera (?pickup=ORDER-PIN). Read once, then removed from the address bar.
  const [pendingPickupScan, setPendingPickupScan] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const url = new URL(window.location.href);
      const value = url.searchParams.get(PICKUP_PARAM);
      if (!value) return null;
      url.searchParams.delete(PICKUP_PARAM);
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      return value;
    } catch {
      return null;
    }
  });
  // When orders were last loaded from the server, and the error if loading failed
  const [ordersSync, setOrdersSync] = useState<{ loadedAt: string | null; error: string | null }>({
    loadedAt: null,
    error: null,
  });

  // Shop Open / Closed Status with client storage fallback
  const [shopStatus, setShopStatus] = useState<ShopStatusInfo>(getClientStoredShopStatus);

  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const token = localStorage.getItem('printease_token');
    if (!token) return null;
    const stored = getClientCurrentUser();
    return stored || null;
  });

  // Logo intro: after login, and whenever the app is opened while already logged in
  const [showIntro, setShowIntro] = useState<boolean>(() => {
    if (!localStorage.getItem('printease_token') || !getClientCurrentUser()) return false;
    return introNotPlayedThisSession();
  });

  // User Wallet & Transactions scoped per authenticated user (always starts at ₹0 until deposited)
  const [wallet, setWallet] = useState<Wallet>(() => {
    const token = localStorage.getItem('printease_token');
    const stored = token ? getClientCurrentUser() : null;
    return getClientStoredWallet(stored?.id);
  });
  const [walletTransactions, setWalletTransactions] = useState<WalletTransaction[]>(() => {
    const token = localStorage.getItem('printease_token');
    const stored = token ? getClientCurrentUser() : null;
    return getClientStoredWalletTxs(stored?.id);
  });

  const [authInitialMode, setAuthInitialMode] = useState<AuthMode>('user-login');

  const [pricing, setPricing] = useState<PricingSettings>(DEFAULT_PRICING);
  const [orders, setOrders] = useState<Order[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);

  // Modals
  const [reviewOrder, setReviewOrder] = useState<Order | null>(null);
  const [paymentOrder, setPaymentOrder] = useState<Order | null>(null);
  const [successOrder, setSuccessOrder] = useState<Order | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [pickupAlertOrder, setPickupAlertOrder] = useState<Order | null>(null);
  const [showAuth, setShowAuth] = useState(false);
  const [showShopkeeperModal, setShowShopkeeperModal] = useState(false);
  const [showShopStatusModal, setShowShopStatusModal] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showOwnerProfileModal, setShowOwnerProfileModal] = useState(false);

  // Security Guard: Prevent normal customer accounts from ever viewing shopkeeper console
  useEffect(() => {
    if (currentUser && currentUser.role === 'customer' && portal === 'shopkeeper') {
      setPortal('customer');
      localStorage.setItem('printease_portal_mode', 'customer');
    }
  }, [currentUser, portal]);

  // 1. Fetch Shop Status (always fresh, never browser-cached)
  const fetchShopStatus = async () => {
    try {
      const res = await apiFetch(`/api/shop-status?_t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.status) {
          setShopStatus(data);
          saveClientStoredShopStatus(data);
        }
      }
    } catch (e) {
      console.warn('Shop status sync warning:', e);
    }
  };

  // 2. Fetch Wallet (strictly per user; ₹0 until deposited)
  const fetchWallet = async () => {
    if (!currentUser?.id) {
      setWallet({ ...DEFAULT_WALLET, user_id: 'guest', balance: 0 });
      setWalletTransactions([]);
      return;
    }

    // Load per-user cached wallet immediately while fetching
    setWallet(getClientStoredWallet(currentUser.id));
    setWalletTransactions(getClientStoredWalletTxs(currentUser.id));

    try {
      const token = localStorage.getItem('printease_token');
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await apiFetch('/api/wallet', { headers });
      if (res.ok) {
        const data = await res.json();
        if (data.wallet) {
          const txs = Array.isArray(data.transactions) ? data.transactions : [];
          const normalizedBalance = Number(data.wallet.balance) === 250 && txs.length === 0
            ? 0
            : Number(data.wallet.balance);
          const cleanWallet: Wallet = {
            ...data.wallet,
            user_id: currentUser.id,
            balance: normalizedBalance,
          };
          setWallet(cleanWallet);
          saveClientStoredWallet(cleanWallet, currentUser.id);
          setWalletTransactions(txs);
          saveClientStoredWalletTxs(txs, currentUser.id);
        }
      }
    } catch (e) {
      console.warn('Wallet offline mode active:', e);
    }
  };

  // Listen for shop status change events across tabs and components
  useEffect(() => {
    const handleStatusEvent = (e: any) => {
      if (e.detail && e.detail.status) {
        setShopStatus(e.detail);
      }
    };
    const handleStorageEvent = (e: StorageEvent) => {
      if (e.key === 'printease_shop_status' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          if (parsed && parsed.status) {
            setShopStatus(parsed);
          }
        } catch {}
      }
    };
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        fetchShopStatus();
      }
    };
    window.addEventListener('printease_shop_status_changed', handleStatusEvent);
    window.addEventListener('storage', handleStorageEvent);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.removeEventListener('printease_shop_status_changed', handleStatusEvent);
      window.removeEventListener('storage', handleStorageEvent);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, []);

  // Sync wallet whenever authenticated user changes
  useEffect(() => {
    fetchWallet();
  }, [currentUser?.id, currentUser?.email]);

  // 3. Initial Load: Pricing, Current User, Shop Status & Wallet
  useEffect(() => {
    // Load pricing
    apiFetch('/api/pricing')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.pricing) setPricing(d.pricing);
      })
      .catch((e) => console.warn('Pricing fetch error:', e));

    fetchShopStatus();
    fetchWallet();

    const token = localStorage.getItem('printease_token');
    if (token) {
      const storedUser = getClientCurrentUser();
      if (storedUser) {
        setCurrentUser(storedUser);
      }
      apiFetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => {
          if (r.status === 401) {
            localStorage.removeItem('printease_token');
            saveClientCurrentUser(null);
            setCurrentUser(null);
            setOrders([]);
            return null;
          }
          const contentType = r.headers.get('content-type') || '';
          if (r.ok && contentType.includes('application/json')) {
            return r.json();
          }
          return null;
        })
        .then((d) => {
          if (d?.user) {
            setCurrentUser(d.user);
            saveClientCurrentUser(d.user);
          }
        })
        .catch(() => {
          // Keep current state on temporary network error
        });
    } else {
      setCurrentUser(null);
    }
  }, []);

  // Save portal preference and sync role-appropriate user session
  const handleSwitchPortal = (newPortal: PortalMode) => {
    if (newPortal === 'shopkeeper' && currentUser?.role !== 'admin' && currentUser?.role !== 'staff') {
      setAuthInitialMode('user-login');
      setCurrentUser(null);
      return;
    }
    setPortal(newPortal);
    localStorage.setItem('printease_portal_mode', newPortal);
    fetchShopStatus();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Owner opened a pickup QR link: go straight to the pickup counter screen. Students: ignore it.
  useEffect(() => {
    if (!pendingPickupScan || !currentUser) return;
    const isOwner = currentUser.role === 'admin' || currentUser.role === 'staff';
    if (!isOwner) {
      setPendingPickupScan(null);
      return;
    }
    if (portal !== 'shopkeeper') {
      setPortal('shopkeeper');
      localStorage.setItem('printease_portal_mode', 'shopkeeper');
    }
    setShopkeeperTab('kiosk');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPickupScan, currentUser]);

  // 4. Fetch Orders & Notifications with strict per-customer isolation & 7-day retention
  const fetchOrdersAndNotifications = async (
    overrideUser?: User | null,
    overridePortal?: PortalMode
  ) => {
    const activeUser = overrideUser !== undefined ? overrideUser : currentUser;
    const activePortal = overridePortal !== undefined ? overridePortal : portal;

    if (!activeUser) {
      setOrders([]);
      setNotifications([]);
      return;
    }

    // No login token = not really logged in; don't call login-only endpoints
    if (!localStorage.getItem('printease_token')) {
      return;
    }

    const deletedIds = getLocallyDeletedOrderIds();

    try {
      const token = localStorage.getItem('printease_token');
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const isPrivileged =
        activePortal === 'shopkeeper' &&
        (activeUser.role === 'admin' || activeUser.role === 'staff');

      // Identity and role come strictly from the verified Bearer token on the server
      const [ordersRes, notifsRes] = await Promise.all([
        apiFetch('/api/orders', { headers }).catch(() => null),
        apiFetch('/api/notifications', { headers }).catch(() => null),
      ]);

      const normalizeServerOrders = (serverList: Order[]): Order[] => {
        return pruneExpiredOrders(serverList)
          .filter((ord) => !deletedIds.has(ord.id) && !deletedIds.has(ord.order_id))
          .map((ord) => {
            if (isOrderPaid(ord)) {
              const nextStatus =
                ord.order_status && ord.order_status !== 'PENDING_PAYMENT'
                  ? ord.order_status
                  : 'PAID';
              return {
                ...ord,
                payment_status: 'PAID',
                order_status: nextStatus,
              };
            }
            return ord;
          });
      };

      if (ordersRes && ordersRes.status === 401) {
        // Login expired: clear the stale session instead of showing empty data
        localStorage.removeItem('printease_token');
        saveClientCurrentUser(null);
        setCurrentUser(null);
        setOrders([]);
        setNotifications([]);
        setOrdersSync({ loadedAt: null, error: null });
        return;
      }

      if (!ordersRes) {
        setOrdersSync((prev) => ({ ...prev, error: 'Could not reach the server. Check your internet connection.' }));
      } else if (!ordersRes.ok) {
        const errBody = await ordersRes.json().catch(() => ({} as any));
        setOrdersSync((prev) => ({
          ...prev,
          error: errBody?.error || 'Could not load orders from the server.',
        }));
      }

      if (ordersRes && ordersRes.ok) {
        const ordersData = await ordersRes.json();
        setOrdersSync({ loadedAt: new Date().toISOString(), error: null });
        if (Array.isArray(ordersData.orders)) {
          if (isPrivileged) {
            const serverOwnerOrders = normalizeServerOrders(ordersData.orders);
            setOrders(serverOwnerOrders);
          } else {
            const ownerKey = getOrderOwnerKey(activeUser);
            const customerOnlyOrders = normalizeServerOrders(
              filterOrdersForCustomer(ordersData.orders, activeUser)
            );
            setOrders(customerOnlyOrders);

            // SMART NON-INTRUSIVE PICKUP ALERT:
            const acknowledged = getStoredAcknowledgedPickups();
            const myPlaced = getMyPlacedOrderIds(ownerKey);

            for (const ord of customerOnlyOrders) {
              if (
                ord.order_status === 'READY_FOR_PICKUP' &&
                myPlaced.has(ord.order_id) &&
                !acknowledged.has(ord.order_id)
              ) {
                setPickupAlertOrder(ord);
                saveStoredAcknowledgedPickup(ord.order_id);
                playOrderAlertSound();
                break;
              }
            }
          }
        }
      }

      if (notifsRes && notifsRes.ok) {
        const notifsData = await notifsRes.json();
        if (notifsData.notifications) {
          setNotifications(notifsData.notifications);
        }
      }
    } catch (err) {
      console.warn('Poll error (offline mode active):', err);
    }
  };

  // Manual order deletion for Owner (within 7-day retention window)
  const handleDeleteOrder = async (order: Order): Promise<void> => {
    const targetId = order.id || order.order_id;
    const idsToRemove = [order.id, order.order_id].filter(Boolean);

    const token = localStorage.getItem('printease_token');
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const res = await apiFetch(`/api/orders/${encodeURIComponent(targetId)}`, {
      method: 'DELETE',
      headers,
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to delete order.');
    }

    recordLocallyDeletedOrderIds(idsToRemove);
    setOrders((prev) =>
      prev.filter((o) => o.id !== order.id && o.order_id !== order.order_id)
    );
  };

  // Regular Polling: orders, notifications, shop status, wallet
  useEffect(() => {
    fetchOrdersAndNotifications();
    fetchShopStatus();

    const timer = setInterval(() => {
      fetchOrdersAndNotifications();
      fetchShopStatus();
    }, 10000);
    return () => clearInterval(timer);
  }, [portal, currentUser?.id, currentUser?.email]);

  // Phone notifications: link this device to whoever is logged in (only if already allowed; no popup)
  useEffect(() => {
    if (currentUser?.id) syncPushAfterLogin();
  }, [currentUser?.id]);

  // Auth handlers
  const handleAuthSuccess = (user: User, token: string, targetPortal?: PortalMode) => {
    localStorage.setItem('printease_token', token);
    markAppLoggedIn();
    saveClientCurrentUser(user);
    setShowIntro(true);
    try {
      localStorage.setItem('printease_last_logged_in_user', JSON.stringify({
        name: user.name,
        identifier: user.email || user.phone || user.name,
        role: user.role,
      }));
    } catch {}
    setCurrentUser(user);

    const destPortal = targetPortal || ((user.role === 'admin' || user.role === 'staff') ? 'shopkeeper' : 'customer');
    setPortal(destPortal);
    localStorage.setItem('printease_portal_mode', destPortal);

    setOrders([]);
    setWallet(getClientStoredWallet(user.id));
    setWalletTransactions(getClientStoredWalletTxs(user.id));

    // Fetch fresh orders directly from the server for the newly authenticated user
    fetchOrdersAndNotifications(user, destPortal);
    fetchWallet();
  };

  const handleLogout = async () => {
    await disablePushForThisDevice();
    const token = localStorage.getItem('printease_token');
    if (token) {
      try {
        await apiFetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {}
    }
    localStorage.removeItem('printease_token');
    localStorage.removeItem('printease_refresh_token');
    localStorage.removeItem('printease_order_draft');
    saveClientCurrentUser(null);
    setCurrentUser(null);
    setOrders([]);
    setWallet({ ...DEFAULT_WALLET, user_id: 'guest', balance: 0 });
    setWalletTransactions([]);
    setNotifications([]);
    setAuthInitialMode('user-login');
    setPortal('customer');
    localStorage.setItem('printease_portal_mode', 'customer');
  };

  // Update Shop Status Handler (single source of truth synced with server)
  const handleUpdateShopStatus = async (updated: Partial<ShopStatusInfo>) => {
    const nextMode =
      updated.mode ||
      (updated.status === 'CLOSED'
        ? 'FORCE_CLOSED'
        : updated.status === 'OPEN'
        ? 'FORCE_OPEN'
        : shopStatus.mode);

    const payload: Partial<ShopStatusInfo> = {
      mode: nextMode,
      opening_time: updated.opening_time || shopStatus.opening_time || '09:00',
      closing_time: updated.closing_time || shopStatus.closing_time || '20:00',
      ...(nextMode === 'FORCE_CLOSED'
        ? { status: 'CLOSED', accepting_orders: false }
        : nextMode === 'FORCE_OPEN'
        ? { status: 'OPEN', accepting_orders: true }
        : {}),
      ...(updated.message ? { message: updated.message } : {}),
    };

    const token = localStorage.getItem('printease_token');
    const res = await apiFetch('/api/shop-status', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData?.error || 'Could not save shop status. Please log in as owner and try again.');
    }

    const data = await res.json();
    const serverStatus: ShopStatusInfo = data?.shop_status || {
      ...shopStatus,
      ...payload,
      updated_at: new Date().toISOString(),
    };

    setShopStatus(serverStatus);
    saveClientStoredShopStatus(serverStatus);
    window.dispatchEvent(new CustomEvent('printease_shop_status_changed', { detail: serverStatus }));
  };

  // Pricing update handler for owner
  const handleUpdatePricing = async (newPricing: Partial<PricingSettings>) => {
    try {
      const token = localStorage.getItem('printease_token');
      const res = await apiFetch('/api/pricing', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(newPricing),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.pricing) {
          setPricing(data.pricing);
          return;
        }
      }
    } catch {}

    setPricing((prev) => ({ ...prev, ...newPricing }));
  };

  // Mark notification read
  const handleMarkNotificationRead = async (id: string) => {
    try {
      await apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, read: true } : n))
      );
    } catch {}
  };

  const unreadCount = notifications.filter((n) => !n.read).length;

  // Install-app page from the download QR code (no login needed)
  if (showInstallPage) {
    return <InstallAppPage onContinue={handleCloseInstallPage} />;
  }

  // Public price calculator (no login needed)
  if (showPriceCalculator) {
    return (
      <Suspense fallback={<BrandedLoader fullScreen message="Loading price calculator..." />}>
        <PriceCalculatorView onBack={handleClosePriceCalculator} />
      </Suspense>
    );
  }

  // Public Legal & Contact Pages (always reachable WITHOUT logging in)
  if (legalPage) {
    return (
      <Suspense fallback={<BrandedLoader fullScreen message="Loading page..." />}>
        <LegalPageView
          page={legalPage}
          onSelectPage={handleOpenLegalPage}
          onBack={handleCloseLegalPage}
          isLoggedIn={Boolean(currentUser)}
        />
      </Suspense>
    );
  }

  // Professional Full-Page Authentication Gate when user is not logged in
  if (!currentUser) {
    return (
      <AuthScreen
        initialMode={authInitialMode}
        onAuthSuccess={handleAuthSuccess}
        onOpenLegalPage={handleOpenLegalPage}
        onOpenPriceCalculator={handleOpenPriceCalculator}
      />
    );
  }

  return (
    <div className="min-h-dvh overflow-x-clip bg-[#FFF5E1] text-[#5A3C0B] flex flex-col antialiased selection:bg-[#5A3C0B] selection:text-[#FFF5E1]">
      {showIntro && <LogoIntro onDone={() => setShowIntro(false)} />}

      {/* Dynamic Navbar: Strict separation between Customer & Shopkeeper */}
      <Navbar
        portal={portal}
        customerPage={customerPage}
        shopkeeperTab={shopkeeperTab}
        onSelectCustomerPage={(p) => handleSelectCustomerPage(p)}
        onSelectShopkeeperTab={(t) => {
          setShopkeeperTab(t);
          if (t === 'queue' || t === 'analytics' || t === 'kiosk' || t === 'transactions') {
            fetchOrdersAndNotifications();
          }
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onOpenShopkeeperLogin={() => setShowShopkeeperModal(true)}
        onExitToCustomer={() => handleSwitchPortal('customer')}
        onSwitchPortal={handleSwitchPortal}
        currentUser={currentUser}
        onOpenAuth={() => setShowAuth(true)}
        onLogout={handleLogout}
        onOpenOwnerProfile={() => setShowOwnerProfileModal(true)}
        unreadCount={unreadCount}
        onOpenNotifications={() => setShowNotifications(true)}
        notifications={notifications}
        shopStatus={shopStatus}
        walletBalance={wallet ? Number(wallet.balance) : 0}
        onOpenShopStatusControl={() => setShowShopStatusModal(true)}
        onUpdateShopStatus={handleUpdateShopStatus}
        onRefreshShopStatus={fetchShopStatus}
      />

      {/* Main Content Area */}
      <main
        className={`flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 ${
          portal === 'shopkeeper'
            ? 'pb-10 lg:pb-12'
            : 'pb-10 md:pb-12'
        }`}
      >
        <PushPrompt isOwner={currentUser.role === 'admin' || currentUser.role === 'staff'} />

        {/* ============================================================== */}
        {/* 1. CUSTOMER PORTAL (Student Flow - Zero Admin Clutter)          */}
        {/* ============================================================== */}
        {portal === 'customer' && (
          <>
            {/* Brand Hero Header */}
            <HeroHeader
              shopStatus={shopStatus}
              onStartUpload={() => handleSelectCustomerPage('upload')}
            />

            <Suspense fallback={<BrandedLoader message="Loading print studio..." />}>
              {/* Page 1: Upload & Configure with Auto-Price Freeze */}
              {customerPage === 'upload' && (
                <div id="upload-section" key={`upload-${navigationKey}`} className="animate-section-slide transition-all">
                  <UploadAndConfigure
                    pricing={pricing}
                    currentUser={currentUser}
                    shopStatus={shopStatus}
                    onOrderCreated={(lockedOrder) => {
                      registerMyPlacedOrder(lockedOrder.order_id, getOrderOwnerKey(currentUser));
                      setReviewOrder(lockedOrder);
                    }}
                    onOpenAuth={() => setShowAuth(true)}
                  />
                </div>
              )}

              {/* Page 2: Track Order with Atomic Order ID */}
              {customerPage === 'track' && (
                <div id="track-section" key={`track-${navigationKey}`} className="animate-section-slide transition-all">
                  <OrderTrackingView
                    initialOrderId={trackingOrderId}
                    orders={orders}
                    onViewReceipt={(ord) => setReceiptOrder(ord)}
                    onBackToHome={() => handleSelectCustomerPage('upload')}
                  />
                </div>
              )}

              {/* Page 3: Digital Wallet (Customer Module) */}
              {customerPage === 'wallet' && (
                <div id="wallet-section" key={`wallet-${navigationKey}`} className="animate-wallet-slide animate-section-slide transition-all">
                  <MyWalletView
                    wallet={wallet}
                    transactions={walletTransactions}
                    shopStatus={shopStatus}
                    onRefreshWallet={fetchWallet}
                    onStartPrintJob={() => handleSelectCustomerPage('upload')}
                  />
                </div>
              )}

              {/* Page 4: My Orders History & Stored Documents (Unified Interface) */}
              {(customerPage === 'orders' || customerPage === 'files') && (
                <div id="orders-section" key={`orders-${navigationKey}`} className="animate-section-slide transition-all">
                  <CustomerOrdersView
                    initialTab={customerOrdersTab}
                    orders={orders}
                    currentUser={currentUser}
                    onSelectOrder={(ordId) => {
                      setTrackingOrderId(ordId);
                      handleSelectCustomerPage('track');
                    }}
                    onViewReceipt={(ord) => setReceiptOrder(ord)}
                    onNewPrint={() => handleSelectCustomerPage('upload')}
                    onPrintExistingFile={(_fileName, _pageCount, _fileId) => handleSelectCustomerPage('upload')}
                    onPayOrder={(ord) => setPaymentOrder(ord)}
                    onRefreshOrders={fetchOrdersAndNotifications}
                  />
                </div>
              )}
            </Suspense>
          </>
        )}

        {/* ============================================================== */}
        {/* 2. SHOPKEEPER & OWNER PORTAL (Student Studio is strictly REMOVED) */}
        {/* ============================================================== */}
        {portal === 'shopkeeper' && (
          <Suspense fallback={<BrandedLoader message="Loading Owner Console..." />}>
            <div className="space-y-6">
              {ordersSync.error && (
                <div
                  role="alert"
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
                >
                  <span className="font-semibold">
                    {ordersSync.error} The numbers below may be out of date.
                  </span>
                  <button
                    type="button"
                    onClick={() => fetchOrdersAndNotifications()}
                    className="shrink-0 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700"
                  >
                    Try again
                  </button>
                </div>
              )}
              {/* Tab 1: Live Print Queue, Shop Status Control & Order Handover */}
              {shopkeeperTab === 'queue' && (
                <OwnerDashboard
                  orders={orders}
                  pricing={pricing}
                  onUpdatePricing={handleUpdatePricing}
                  onRefreshOrders={fetchOrdersAndNotifications}
                  onDeleteOrder={handleDeleteOrder}
                  onViewReceipt={(ord) => setReceiptOrder(ord)}
                  shopStatus={shopStatus}
                  onUpdateShopStatus={handleUpdateShopStatus}
                  onLogout={handleLogout}
                  currentUser={currentUser}
                  onOpenOwnerProfile={() => setShowOwnerProfileModal(true)}
                  onNavigateToPayments={() => setShopkeeperTab('payments')}
                />
              )}

              {/* Tab 2: Express Counter Pickup Kiosk */}
              {shopkeeperTab === 'kiosk' && (
                <PickupKioskView
                  orders={orders}
                  onRefreshOrders={fetchOrdersAndNotifications}
                  onViewReceipt={(ord) => setReceiptOrder(ord)}
                  initialScan={pendingPickupScan}
                  onInitialScanHandled={() => setPendingPickupScan(null)}
                />
              )}

              {/* Tab 2.5: PhonePe-Style Transaction History & UTR Verification */}
              {shopkeeperTab === 'transactions' && (
                <TransactionHistoryView
                  orders={orders}
                  onViewReceipt={(ord) => setReceiptOrder(ord)}
                />
              )}

              {/* Tab 3: Financial Analytics & Rate Manager */}
              {shopkeeperTab === 'analytics' && (
                <AnalyticsDashboardView
                  orders={orders}
                  pricing={pricing}
                  onUpdatePricing={handleUpdatePricing}
                  onViewReceipt={(ord) => setReceiptOrder(ord)}
                  lastUpdatedAt={ordersSync.loadedAt}
                  onRefresh={() => fetchOrdersAndNotifications()}
                />
              )}

              {/* Tab 4: Payment Modes (Separate Page via Owner Dropdown) */}
              {shopkeeperTab === 'payments' && (
                <OwnerPaymentSettings
                  currentUser={currentUser}
                  onLogout={handleLogout}
                />
              )}

              {/* Tab 5: Cyber Defense Shield & Penetration Test */}
              {shopkeeperTab === 'security' && <SecurityCommandCenter />}
            </div>
          </Suspense>
        )}
      </main>

      {/* FOOTER */}
      <footer
        className={`bg-[#5A3C0B] text-[#FFF5E1]/80 pt-10 border-t border-[#452D07] no-print ${
          portal === 'shopkeeper'
            ? 'pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-10'
            : 'pb-[calc(6rem+env(safe-area-inset-bottom,0px))] md:pb-10'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col md:flex-row items-center justify-between gap-6 pb-8 border-b border-[#734E11]/40 text-xs text-center md:text-left">
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <BrandLogo className="w-9 h-9 rounded-xl shadow-md shrink-0 ring-1 ring-[#C48B28]/50" />
              <div>
                <span className="text-base font-black text-[#FFF5E1]">
                  Print<span className="text-[#FFF5E1]/90 underline decoration-[#FFF5E1]/40">Ease</span>
                </span>
                <p className="text-[11px] text-[#FFF5E1]/70">
                  "Your Documents. Our Priority." — Upload • Pay • Print • Done!
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-center md:justify-end gap-x-5 gap-y-2.5 text-[#FFF5E1]/80">
              <span className="flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#FFF5E1] shrink-0" />
                <span>{SHOP_INFO.address}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-[#FFF5E1] shrink-0" />
                <span>{SHOP_INFO.phone}</span>
              </span>

              <button
                onClick={() => {
                  setCurrentUser(null);
                  setAuthInitialMode('user-login');
                }}
                className="text-[#FFF5E1] hover:underline font-semibold transition-colors cursor-pointer flex items-center gap-1"
                title={`${SHOP_INFO.name} Portal`}
              >
                <UserIcon className="w-3.5 h-3.5 text-[#FFF5E1] shrink-0" />
                <span>Student &amp; Customer Portal</span>
              </button>
            </div>
          </div>

          <div className="pt-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-[11px] text-[#FFF5E1]/70 text-center sm:text-left">
            <span>
              © {new Date().getFullYear()} {SHOP_INFO.name} Document Management System.
            </span>

            <nav aria-label="Legal and support links" className="flex flex-wrap items-center justify-center sm:justify-end gap-x-4 gap-y-1.5">
              {(
                [
                  { id: 'privacy', label: 'Privacy Policy' },
                  { id: 'terms', label: 'Terms & Conditions' },
                  { id: 'refund', label: 'Refund & Cancellation' },
                  { id: 'contact', label: 'Contact Us' },
                ] as { id: LegalPageId; label: string }[]
              ).map((item) => (
                <a
                  key={item.id}
                  href={LEGAL_PAGE_PATHS[item.id]}
                  onClick={(e) => {
                    e.preventDefault();
                    handleOpenLegalPage(item.id);
                  }}
                  className="text-[#FFF5E1]/80 hover:text-[#FFF5E1] hover:underline font-medium transition-colors"
                >
                  {item.label}
                </a>
              ))}
            </nav>
          </div>
        </div>
      </footer>

      {/* ============================================================== */}
      {/* MODALS & OVERLAYS                                              */}
      {/* ============================================================== */}

      {/* 1. Price Freeze & Order Review Modal */}
      {reviewOrder && (
        <OrderReviewModal
          order={reviewOrder}
          shopStatus={shopStatus}
          onClose={() => setReviewOrder(null)}
          onProceedToPayment={(lockedOrder) => {
            setReviewOrder(null);
            setPaymentOrder(lockedOrder);
          }}
        />
      )}

      {/* 2. Payment Modal (Online Gateway + PrintEase Wallet + Shop Closed Protection) */}
      {paymentOrder && (
        <Suspense fallback={<BrandedLoader fullScreen message="Opening payment gateway..." />}>
          <PaymentModal
            order={paymentOrder}
            currentUser={currentUser}
            shopStatus={shopStatus}
            onClose={() => setPaymentOrder(null)}
            onOpenWalletTopup={() => {
              setPaymentOrder(null);
              handleSelectCustomerPage('wallet');
            }}
            onSuccess={(paidOrder, paymentTx) => {
              setPaymentOrder(null);
              const ownerKey = getOrderOwnerKey(currentUser);
              const scopedPaidOrder: Order = {
                ...paidOrder,
                user_id: paidOrder.user_id || currentUser?.id,
                customer_email: paidOrder.customer_email || currentUser?.email,
                payment_status: 'PAID',
                order_status:
                  paidOrder.order_status && paidOrder.order_status !== 'PENDING_PAYMENT'
                    ? paidOrder.order_status
                    : 'PAID',
                payment_id: paidOrder.payment_id || paymentTx?.gateway_payment_id,
                transaction_reference:
                  paidOrder.transaction_reference || paymentTx?.transaction_reference,
                payment_method: paidOrder.payment_method || paymentTx?.payment_method,
              };
              registerMyPlacedOrder(scopedPaidOrder.order_id, ownerKey);
              setSuccessOrder(scopedPaidOrder);

              // Instant upload cleanup: remove active draft and reset upload card
              try {
                localStorage.removeItem('printease_order_draft');
                window.dispatchEvent(new CustomEvent('printease_order_paid_cleanup'));
              } catch {}

              setOrders((prev) => [
                scopedPaidOrder,
                ...prev.filter(
                  (o) =>
                    o.order_id !== scopedPaidOrder.order_id &&
                    o.order_id !== paymentOrder.order_id &&
                    o.id !== scopedPaidOrder.id
                ),
              ]);
              fetchOrdersAndNotifications();
              fetchWallet();
            }}
          />
        </Suspense>
      )}

      {/* 3. Payment Success Modal */}
      {successOrder && (
        <Suspense fallback={null}>
          <PaymentSuccessModal
            order={successOrder}
            onClose={() => setSuccessOrder(null)}
            onTrackOrder={(ordId: string) => {
              setSuccessOrder(null);
              setTrackingOrderId(ordId);
              handleSelectCustomerPage('track');
            }}
            onViewReceipt={() => {
              const ord = successOrder;
              setSuccessOrder(null);
              setReceiptOrder(ord);
            }}
          />
        </Suspense>
      )}

      {/* 4. Digital Receipt & Tax Invoice Modal */}
      {receiptOrder && (
        <ReceiptModal
          order={receiptOrder}
          onClose={() => setReceiptOrder(null)}
        />
      )}

      {/* 5. Pickup Alert Popup (Only for orders the customer actually placed!) */}
      {pickupAlertOrder && (
        <PickupAlertModal
          order={pickupAlertOrder}
          onClose={() => setPickupAlertOrder(null)}
          onPermanentlyDismiss={(ordId) => {
            saveStoredAcknowledgedPickup(ordId);
            setPickupAlertOrder(null);
          }}
          onViewOrder={(ordId: string) => {
            saveStoredAcknowledgedPickup(ordId);
            setPickupAlertOrder(null);
            setTrackingOrderId(ordId);
            setCustomerPage('track');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        />
      )}

      {/* 6. Customer Sign In / Register Modal */}
      {showAuth && (
        <AuthModal
          onClose={() => setShowAuth(false)}
          onAuthSuccess={handleAuthSuccess}
        />
      )}

      {/* 7. Shopkeeper Dedicated Access Modal */}
      {showShopkeeperModal && (
        <ShopkeeperAccessModal
          onClose={() => setShowShopkeeperModal(false)}
          onQuickEnter={() => {
            setShowShopkeeperModal(false);
            handleSwitchPortal('shopkeeper');
          }}
          onSuccess={(user, token) => {
            setShowShopkeeperModal(false);
            handleAuthSuccess(user, token, 'shopkeeper');
          }}
        />
      )}

      {/* 8. Shop Status Control Modal for Owner */}
      {showShopStatusModal && shopStatus && (
        <ShopStatusControlModal
          currentStatus={shopStatus}
          onClose={() => setShowShopStatusModal(false)}
          onUpdateStatus={handleUpdateShopStatus}
        />
      )}


      {/* 10. Notification Center Drawer */}
      {showNotifications && (
        <NotificationDrawer
          notifications={notifications}
          onClose={() => setShowNotifications(false)}
          onMarkRead={handleMarkNotificationRead}
          onSelectOrder={(ordId) => {
            setShowNotifications(false);
            setTrackingOrderId(ordId);
            if (portal === 'customer') {
              setCustomerPage('track');
            } else {
              setShopkeeperTab('queue');
            }
          }}
        />
      )}

      {/* 11. Dedicated Owner Profile Modal */}
      {showOwnerProfileModal && (
        <Suspense fallback={null}>
          <OwnerProfileModal
            isOpen={showOwnerProfileModal}
            onClose={() => setShowOwnerProfileModal(false)}
            currentUser={currentUser}
            onLogout={handleLogout}
            onSwitchPortal={(p) => {
              setShowOwnerProfileModal(false);
              handleSwitchPortal(p);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
