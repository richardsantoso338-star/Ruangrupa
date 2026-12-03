import {
  B2bCompany,
  B2bCompanyOrder,
  CUSTOMER_SOURCES,
  CompanyEwsMonitoringSummary,
  CustomerComplaintRecord,
  CustomerSource,
  CustomerSurveyRecord,
  EMPLOYEE_MONTHLY_REVENUE_TARGET_IDR,
  EarlyWarningCaseRecord,
  EarlyWarningHandlingStatus,
  EarlyWarningSeverity,
  EarlyWarningThresholdConfig,
  EmployeeDeclineWarning,
  EmployeeEwsReport,
  EmployeeEwsStatus,
  EmployeeEwsTrend,
  EmployeeMonthlyRevenuePoint,
  JAKARTA_AREAS,
  LoyaltyConfig,
  LoyaltyTier,
  MagnumCrmDatabase,
  isJakartaCity,
  normalizeB2bProspectStatus,
  normalizeJakartaCity,
} from '../types/crm';
import {
  DEFAULT_EARLY_WARNING_THRESHOLDS,
  DEFAULT_LOYALTY_CONFIG,
  formatIdr,
  getB2bLoyaltyTierByCount,
  inferCustomerSourceFromLeadSource,
  inferProvinceFromCity,
} from '../data/seedData';
import { parseCrmDateMs } from './analyticsEngine';

export type KpiPeriodPreset = 'all' | '30d' | '90d' | '1y' | 'custom';

export interface KpiMetricResult {
  key: string;
  label: string;
  category: string;
  value: number | null;
  displayValue: string;
  unit: '%' | 'IDR' | 'skor' | 'pelanggan' | 'transaksi';
  prevValue: number | null;
  prevDisplayValue: string;
  deltaValue: number | null;
  deltaLabel: string;
  trendDirection: 'up' | 'down' | 'neutral';
  higherIsBetter: boolean;
  sampleSize: number;
  formula: string;
  calculationDetail: string;
  dataSource: string;
  periodLabel: string;
  limitationNote?: string;
}

export interface CustomerLoyaltyProfile {
  companyId: number;
  ptName: string;
  brandName: string;
  city: string;
  province: string;
  assignedStaff: string;
  customerSource: CustomerSource;
  isCustomer: boolean;
  prospectStatus: string;
  /** Only paid & completed purchases on official B2B customer accounts */
  ordersCount: number;
  /** Unpaid or canceled transactions excluded from tier progression */
  excludedOrdersCount: number;
  discountPercent: number;
  nextTier: LoyaltyTier | null;
  nextTierMinPurchases: number | null;
  purchasesNeededForNextTier: number;
  totalGrossSpendIdr: number;
  totalDiscountIdr: number;
  totalNetSpendIdr: number;
  realizedRevenueIdr: number;
  avgOrderValueIdr: number | null;
  lastOrderMs: number | null;
  daysSinceLastOrder: number | null;
  tier: LoyaltyTier;
  potentiallyInactive: boolean;
  /** Qualifying completed paid orders */
  orders: B2bCompanyOrder[];
  /** Complete transaction history (including unpaid/canceled) for Admin visibility */
  allOrders: B2bCompanyOrder[];
}

export interface LocationTrendRow {
  locationKey: string;
  province: string;
  city: string;
  customersCount: number;
  uniqueBuyers: number;
  successfulOrdersCount: number;
  prevOrdersCount: number;
  totalRevenueIdr: number;
  prevRevenueIdr: number;
  revenueDeltaPct: number | null;
  purchaseFrequency: number | null;
  repeatPurchaseRatePct: number | null;
  retentionRatePct: number | null;
  averageOrderValueIdr: number | null;
  topProductName: string;
  topProductUnits: number;
  favoriteCategory: string;
}

export interface EvaluatedWarningItem {
  alertKey: string;
  companyId: number;
  companyName: string;
  issueType: string;
  decliningIndicator: string;
  prevValue: string;
  currValue: string;
  pctChange: number | null;
  severity: EarlyWarningSeverity;
  recommendedAction: string;
  alertDate: string;
  alertDateMs: number;
  handlingStatus: EarlyWarningHandlingStatus;
  handlingNotes: string;
  updatedBy?: string;
  activityHistory: Array<{ date: string; summary: string; channel: string }>;
}

export interface B2bDiscountPricingResult {
  eligible: boolean;
  blockedReason?: string;
  grossAmountIdr: number;
  discountPercent: number;
  discountAmountIdr: number;
  netAmountIdr: number;
  loyaltyDiscountApplied: boolean;
}

export const ACTIVE_CUSTOMER_DEFINITION =
  'Customer B2B resmi (isCustomer = true / status Approve) dengan transaksi berstatus dibayar & selesai (bukan Dibatalkan maupun Menunggu Pembayaran).';

/**
 * Ketentuan #1 & #2: Hitung hanya transaksi yang berhasil dibayar dan diselesaikan.
 * Transaksi batal ('Dibatalkan') dan belum dibayar ('Menunggu Pembayaran') tidak dihitung.
 */
export function isCompletedPaidOrder(order?: Pick<B2bCompanyOrder, 'paymentStatus'> | null): boolean {
  if (!order) return false;
  return (
    order.paymentStatus !== 'Dibatalkan' &&
    order.paymentStatus !== 'Menunggu Pembayaran'
  );
}

/**
 * Penentuan tingkatan loyalitas B2B berdasarkan jumlah pembelian selesai & dibayar:
 * - < 3 = Reguler (0%)
 * - 3..6 = Copper (3%)
 * - 7..14 = Silver (7%)
 * - >= 15 = Gold (15%)
 */
export function getB2bLoyaltyTier(
  completedPaidCount: number,
  config?: LoyaltyConfig
): {
  tier: LoyaltyTier;
  discountPercent: number;
  nextTier: LoyaltyTier | null;
  nextTierMinPurchases: number | null;
  purchasesNeededForNextTier: number;
} {
  const count = Math.max(0, Math.floor(completedPaidCount || 0));
  const rules = config?.tierRules?.length ? config.tierRules : DEFAULT_LOYALTY_CONFIG.tierRules;

  // Sort ascending by minPurchases to locate highest achieved tier & next tier
  const asc = [...rules].sort((a, b) => a.minPurchases - b.minPurchases);
  let achieved = asc[0] || { tier: 'Reguler' as LoyaltyTier, minPurchases: 0, maxPurchases: 2, discountPercent: 0, benefitSummary: '' };
  for (const r of asc) {
    if (count >= r.minPurchases) {
      achieved = r;
    }
  }

  // Also cross-check canonical mapping if rules lack exact bounds
  const canonical = getB2bLoyaltyTierByCount(count);
  const tier = achieved?.tier || canonical.tier;
  const discountPercent =
    typeof achieved?.discountPercent === 'number'
      ? achieved.discountPercent
      : canonical.discountPercent;

  const nextRule = asc.find((r) => r.minPurchases > count) || null;
  return {
    tier,
    discountPercent,
    nextTier: nextRule ? nextRule.tier : null,
    nextTierMinPurchases: nextRule ? nextRule.minPurchases : null,
    purchasesNeededForNextTier: nextRule ? Math.max(0, nextRule.minPurchases - count) : 0,
  };
}

/**
 * Rumus diskon loyalitas B2B:
 *   Diskon = Harga Produk * Persentase Diskon
 *   Total Pembayaran = Harga Produk - Diskon
 * Ketentuan #8: Hanya berlaku untuk customer perusahaan B2B (isCustomer === true).
 * Ketentuan #9: Pastikan diskon tidak diterapkan dua kali pada transaksi yang sama.
 */
export function calculateB2bDiscountPricing(params: {
  grossAmountIdr: number;
  isCustomer: boolean;
  discountPercent: number;
  alreadyDiscounted?: boolean;
}): B2bDiscountPricingResult {
  const gross = Math.max(0, Math.round(params.grossAmountIdr || 0));

  if (!params.isCustomer) {
    return {
      eligible: false,
      blockedReason: 'Diskon loyalitas hanya berlaku untuk customer perusahaan B2B resmi.',
      grossAmountIdr: gross,
      discountPercent: 0,
      discountAmountIdr: 0,
      netAmountIdr: gross,
      loyaltyDiscountApplied: false,
    };
  }

  if (params.alreadyDiscounted) {
    return {
      eligible: false,
      blockedReason: 'Diskon loyalitas sudah diterapkan pada transaksi ini dan tidak dapat digandakan.',
      grossAmountIdr: gross,
      discountPercent: 0,
      discountAmountIdr: 0,
      netAmountIdr: gross,
      loyaltyDiscountApplied: true,
    };
  }

  const pct = Math.max(0, Math.min(100, Number(params.discountPercent) || 0));
  const discountAmountIdr = Math.min(gross, Math.round((gross * pct) / 100));
  const netAmountIdr = Math.max(0, gross - discountAmountIdr);

  return {
    eligible: true,
    grossAmountIdr: gross,
    discountPercent: pct,
    discountAmountIdr,
    netAmountIdr,
    loyaltyDiscountApplied: pct > 0,
  };
}

export function resolvePeriodWindow(
  preset: KpiPeriodPreset,
  customStart: string,
  customEnd: string,
  companies: B2bCompany[],
  nowMs: number = Date.now()
): {
  startMs: number;
  endMs: number;
  prevStartMs: number;
  prevEndMs: number;
  periodLabel: string;
} {
  const endObj = new Date(nowMs);
  endObj.setHours(23, 59, 59, 999);
  let endMs = endObj.getTime();
  let startMs: number;
  let periodLabel: string;

  if (preset === '30d') {
    const s = new Date(endMs);
    s.setDate(s.getDate() - 29);
    s.setHours(0, 0, 0, 0);
    startMs = s.getTime();
    periodLabel = '30 Hari Terakhir';
  } else if (preset === '90d') {
    const s = new Date(endMs);
    s.setDate(s.getDate() - 89);
    s.setHours(0, 0, 0, 0);
    startMs = s.getTime();
    periodLabel = '90 Hari Terakhir';
  } else if (preset === '1y') {
    const s = new Date(endMs);
    s.setFullYear(s.getFullYear() - 1);
    s.setHours(0, 0, 0, 0);
    startMs = s.getTime();
    periodLabel = '12 Bulan Terakhir';
  } else if (preset === 'custom' && customStart && customEnd) {
    const sParsed = Date.parse(`${customStart}T00:00:00+07:00`);
    const eParsed = Date.parse(`${customEnd}T23:59:59+07:00`);
    startMs = Number.isFinite(sParsed) ? sParsed : endMs - 89 * 86400000;
    endMs = Number.isFinite(eParsed) ? eParsed : endMs;
    if (startMs > endMs) [startMs, endMs] = [endMs, startMs];
    periodLabel = `${customStart} s/d ${customEnd}`;
  } else {
    let earliest = endMs - 179 * 86400000;
    for (const c of companies) {
      const cMs = parseCrmDateMs(c.createdAt, c.createdAtMs, nowMs);
      if (cMs < earliest) earliest = cMs;
      for (const o of c.orders || []) {
        const oMs = parseCrmDateMs(o.orderDate || o.createdAt, o.orderDateMs, nowMs);
        if (oMs < earliest) earliest = oMs;
      }
    }
    const s = new Date(earliest);
    s.setHours(0, 0, 0, 0);
    startMs = s.getTime();
    periodLabel = 'Semua Periode';
  }

  const durationMs = Math.max(86400000, endMs - startMs);
  const prevEndMs = startMs - 1;
  const prevStartMs = prevEndMs - durationMs;

  return { startMs, endMs, prevStartMs, prevEndMs, periodLabel };
}

export function deduplicateSuccessfulOrders(
  companies: B2bCompany[],
  nowMs: number = Date.now()
): Array<{ company: B2bCompany; order: B2bCompanyOrder; orderMs: number }> {
  const seenKeys = new Set<string>();
  const rows: Array<{ company: B2bCompany; order: B2bCompanyOrder; orderMs: number }> = [];

  for (const company of companies) {
    if (company.isArchived || !company.isCustomer) continue;
    for (const order of company.orders || []) {
      if (!isCompletedPaidOrder(order)) continue;
      const dedupeKey = `${company.id}:${order.orderNumber || order.id}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      const orderMs = parseCrmDateMs(order.orderDate || order.createdAt, order.orderDateMs, nowMs);
      rows.push({ company, order, orderMs });
    }
  }
  return rows;
}

export function computeCustomerLoyaltyProfiles(
  db: MagnumCrmDatabase,
  nowMs: number = Date.now()
): CustomerLoyaltyProfile[] {
  const cfg: LoyaltyConfig = db.loyaltyConfig || DEFAULT_LOYALTY_CONFIG;
  const companies = db.b2bCompanies.filter((c) => !c.isArchived);
  const allValidOrders = deduplicateSuccessfulOrders(companies, nowMs);

  const ordersByComp = new Map<number, Array<{ order: B2bCompanyOrder; orderMs: number }>>();
  for (const row of allValidOrders) {
    const list = ordersByComp.get(row.company.id) || [];
    list.push({ order: row.order, orderMs: row.orderMs });
    ordersByComp.set(row.company.id, list);
  }

  const cycleDays = 180;

  return companies.map((comp) => {
    const rawOrders = (comp.isCustomer ? comp.orders || [] : [])
      .slice()
      .sort(
        (a, b) =>
          parseCrmDateMs(b.orderDate || b.createdAt, b.orderDateMs, nowMs) -
          parseCrmDateMs(a.orderDate || a.createdAt, a.orderDateMs, nowMs)
      );

    const validList = (ordersByComp.get(comp.id) || []).sort((a, b) => b.orderMs - a.orderMs);
    const ordersCount = comp.isCustomer ? validList.length : 0;
    const excludedOrdersCount = comp.isCustomer ? Math.max(0, rawOrders.length - validList.length) : 0;

    const totalGrossSpendIdr = validList.reduce((s, x) => s + (x.order.grossAmountIdr || 0), 0);
    const totalNetSpendIdr = validList.reduce((s, x) => s + (x.order.netAmountIdr || 0), 0);
    const totalDiscountIdr = Math.max(0, totalGrossSpendIdr - totalNetSpendIdr);
    const realizedRevenueIdr = totalNetSpendIdr;

    const lastOrderMs = validList[0]?.orderMs ?? null;
    const daysSinceLastOrder =
      lastOrderMs !== null ? Math.max(0, Math.floor((nowMs - lastOrderMs) / 86400000)) : null;

    // Tier & Discount strictly for official B2B corporate customers (isCustomer === true)
    const tierInfo = comp.isCustomer
      ? getB2bLoyaltyTier(ordersCount, cfg)
      : {
          tier: 'Reguler' as LoyaltyTier,
          discountPercent: 0,
          nextTier: 'Copper' as LoyaltyTier,
          nextTierMinPurchases: 3,
          purchasesNeededForNextTier: 3,
        };

    const potentiallyInactive =
      comp.isCustomer &&
      daysSinceLastOrder !== null &&
      daysSinceLastOrder > Math.round(cycleDays * 0.67);

    const avgOrderValueIdr = ordersCount > 0 ? Math.round(totalNetSpendIdr / ordersCount) : null;

    return {
      companyId: comp.id,
      ptName: comp.ptName,
      brandName: comp.brandName,
      city: comp.city,
      province: comp.province || inferProvinceFromCity(comp.city),
      assignedStaff: comp.assignedStaff,
      customerSource: comp.customerSource || inferCustomerSourceFromLeadSource(comp.leadSource),
      isCustomer: comp.isCustomer,
      prospectStatus: normalizeB2bProspectStatus(comp.prospectStatus),
      ordersCount,
      excludedOrdersCount,
      discountPercent: tierInfo.discountPercent,
      nextTier: tierInfo.nextTier,
      nextTierMinPurchases: tierInfo.nextTierMinPurchases,
      purchasesNeededForNextTier: tierInfo.purchasesNeededForNextTier,
      totalGrossSpendIdr,
      totalDiscountIdr,
      totalNetSpendIdr,
      realizedRevenueIdr,
      avgOrderValueIdr,
      lastOrderMs,
      daysSinceLastOrder,
      tier: tierInfo.tier,
      potentiallyInactive,
      orders: validList.map((x) => x.order),
      allOrders: rawOrders,
    };
  });
}

export function computeLocationTrends(
  db: MagnumCrmDatabase,
  filters: {
    period: KpiPeriodPreset;
    customStart: string;
    customEnd: string;
    province: string;
    city: string;
    category: string;
    productId: string;
  },
  nowMs: number = Date.now()
): {
  rows: LocationTrendRow[];
  periodLabel: string;
  provinces: string[];
  cities: string[];
  categories: string[];
  totalCustomersInScope: number;
  totalOrdersInScope: number;
  totalRevenueInScope: number;
} {
  const { startMs, endMs, prevStartMs, prevEndMs, periodLabel } = resolvePeriodWindow(
    filters.period,
    filters.customStart,
    filters.customEnd,
    db.b2bCompanies,
    nowMs
  );

  const productCatById = new Map<number, string>();
  const productCatByName = new Map<string, string>();
  for (const p of db.products) {
    productCatById.set(p.id, p.category);
    productCatByName.set(p.name.toLowerCase(), p.category);
  }

  // Strictly DKI Jakarta areas only (outside-Jakarta areas excluded)
  const allJakartaCompanies = db.b2bCompanies.filter(
    (c) => !c.isArchived && isJakartaCity(c.city)
  );
  const provinces = ['DKI Jakarta'];
  const cities = [...JAKARTA_AREAS];
  const categories = Array.from(new Set(db.products.map((p) => p.category))).sort();

  const scopedCompanies = allJakartaCompanies.filter((c) => {
    const normalizedCity = normalizeJakartaCity(c.city);
    if (!normalizedCity) return false;
    if (filters.province !== 'ALL' && filters.province !== 'DKI Jakarta') return false;
    if (filters.city !== 'ALL' && normalizedCity !== filters.city) return false;
    return true;
  });

  const validOrders = deduplicateSuccessfulOrders(scopedCompanies, nowMs).filter(({ order }) => {
    if (filters.productId !== 'ALL' && String(order.productId || '') !== filters.productId) {
      return false;
    }
    const cat =
      (order.productId ? productCatById.get(order.productId) : undefined) ||
      productCatByName.get(order.productName.toLowerCase()) ||
      'Lainnya';
    if (filters.category !== 'ALL' && cat !== filters.category) return false;
    return true;
  });

  const byLocMap = new Map<
    string,
    {
      province: string;
      city: string;
      companies: B2bCompany[];
      currOrders: Array<{ buyerKey: string; netAmountIdr: number; items: Array<{ productName: string; qty: number; category: string }> }>;
      prevOrders: Array<{ buyerKey: string; netAmountIdr: number }>;
      storefrontCustomers: Set<string>;
    }
  >();

  // Pre-seed canonical Jakarta regions matching active city filter
  for (const area of JAKARTA_AREAS) {
    if (filters.province !== 'ALL' && filters.province !== 'DKI Jakarta') continue;
    if (filters.city !== 'ALL' && filters.city !== area) continue;
    const key = `DKI Jakarta::${area}`;
    byLocMap.set(key, {
      province: 'DKI Jakarta',
      city: area,
      companies: [],
      currOrders: [],
      prevOrders: [],
      storefrontCustomers: new Set<string>(),
    });
  }

  for (const c of scopedCompanies) {
    const area = normalizeJakartaCity(c.city);
    if (!area) continue;
    const key = `DKI Jakarta::${area}`;
    const entry = byLocMap.get(key);
    if (entry) {
      entry.companies.push(c);
    }
  }

  for (const item of validOrders) {
    const area = normalizeJakartaCity(item.company.city);
    if (!area) continue;
    const key = `DKI Jakarta::${area}`;
    const entry = byLocMap.get(key);
    if (!entry) continue;
    const cat =
      (item.order.productId ? productCatById.get(item.order.productId) : undefined) ||
      productCatByName.get(item.order.productName.toLowerCase()) ||
      'Properti & Furnitur';
    if (item.orderMs >= startMs && item.orderMs <= endMs) {
      entry.currOrders.push({
        buyerKey: `b2b:${item.company.id}`,
        netAmountIdr: item.order.netAmountIdr,
        items: [{ productName: item.order.productName, qty: item.order.qty, category: cat }],
      });
    } else if (item.orderMs >= prevStartMs && item.orderMs <= prevEndMs) {
      entry.prevOrders.push({
        buyerKey: `b2b:${item.company.id}`,
        netAmountIdr: item.order.netAmountIdr,
      });
    }
  }

  // Also include completed paid Jakarta storefront orders
  for (const sOrder of db.orders || []) {
    if (!isCompletedPaidOrder(sOrder)) continue;
    const area = normalizeJakartaCity(sOrder.city);
    if (!area) continue;
    if (filters.province !== 'ALL' && filters.province !== 'DKI Jakarta') continue;
    if (filters.city !== 'ALL' && area !== filters.city) continue;

    const matchingItems = (sOrder.items || []).filter((li) => {
      if (filters.productId !== 'ALL' && String(li.productId) !== filters.productId) return false;
      const cat =
        productCatById.get(li.productId) ||
        productCatByName.get(li.name.toLowerCase()) ||
        'Furnitur';
      if (filters.category !== 'ALL' && cat !== filters.category) return false;
      return true;
    });
    if (matchingItems.length === 0) continue;

    const key = `DKI Jakarta::${area}`;
    const entry = byLocMap.get(key);
    if (!entry) continue;
    const oMs = parseCrmDateMs(sOrder.createdAt, sOrder.createdAtMs, nowMs);
    const buyerKey = `store:${(sOrder.customerUsername || sOrder.customerPhone || sOrder.customerName).toLowerCase()}`;
    entry.storefrontCustomers.add(buyerKey);

    const effectiveNet =
      filters.productId === 'ALL' && filters.category === 'ALL'
        ? sOrder.totalAmount
        : matchingItems.reduce((s, li) => s + li.unitPrice * li.qty, 0);

    if (oMs >= startMs && oMs <= endMs) {
      entry.currOrders.push({
        buyerKey,
        netAmountIdr: effectiveNet,
        items: matchingItems.map((li) => ({
          productName: li.name,
          qty: li.qty,
          category:
            productCatById.get(li.productId) ||
            productCatByName.get(li.name.toLowerCase()) ||
            'Furnitur',
        })),
      });
    } else if (oMs >= prevStartMs && oMs <= prevEndMs) {
      entry.prevOrders.push({
        buyerKey,
        netAmountIdr: effectiveNet,
      });
    }
  }

  const cycleDays = 180;
  const rows: LocationTrendRow[] = [];

  for (const [locationKey, entry] of byLocMap.entries()) {
    const buyersCurr = new Map<string, number>();
    const prodUnits = new Map<string, number>();
    const catUnits = new Map<string, number>();
    let totalRevenueIdr = 0;

    for (const ord of entry.currOrders) {
      buyersCurr.set(ord.buyerKey, (buyersCurr.get(ord.buyerKey) || 0) + 1);
      totalRevenueIdr += ord.netAmountIdr;
      for (const li of ord.items) {
        prodUnits.set(li.productName, (prodUnits.get(li.productName) || 0) + li.qty);
        catUnits.set(li.category, (catUnits.get(li.category) || 0) + li.qty);
      }
    }

    const prevRevenueIdr = entry.prevOrders.reduce((s, x) => s + x.netAmountIdr, 0);
    const uniqueBuyers = buyersCurr.size;
    const successfulOrdersCount = entry.currOrders.length;
    const repeatBuyers = Array.from(buyersCurr.values()).filter((cnt) => cnt > 1).length;

    const initialCustomers = entry.companies.filter((c) => {
      const cMs = parseCrmDateMs(c.createdAt, c.createdAtMs, nowMs);
      return c.isCustomer && cMs < startMs;
    });
    const newCustomers = entry.companies.filter((c) => {
      const cMs = parseCrmDateMs(c.createdAt, c.createdAtMs, nowMs);
      return c.isCustomer && cMs >= startMs && cMs <= endMs;
    }).length;
    const activeEndCustomers = entry.companies.filter((c) => {
      if (!c.isCustomer) return false;
      const compOrders = (c.orders || []).filter((o) => isCompletedPaidOrder(o));
      if (compOrders.length === 0) return true;
      const latestMs = Math.max(
        ...compOrders.map((o) => parseCrmDateMs(o.orderDate || o.createdAt, o.orderDateMs, nowMs))
      );
      return endMs - latestMs <= cycleDays * 86400000;
    }).length;

    const retentionRatePct =
      initialCustomers.length > 0
        ? Math.min(
            100,
            Math.max(
              0,
              Math.round(((activeEndCustomers - newCustomers) / initialCustomers.length) * 1000) / 10
            )
          )
        : null;

    const sortedProds = Array.from(prodUnits.entries()).sort((a, b) => b[1] - a[1]);
    const sortedCats = Array.from(catUnits.entries()).sort((a, b) => b[1] - a[1]);

    const customersCount = entry.companies.length + entry.storefrontCustomers.size;

    rows.push({
      locationKey,
      province: entry.province,
      city: entry.city,
      customersCount,
      uniqueBuyers,
      successfulOrdersCount,
      prevOrdersCount: entry.prevOrders.length,
      totalRevenueIdr,
      prevRevenueIdr,
      revenueDeltaPct:
        prevRevenueIdr > 0
          ? Math.round(((totalRevenueIdr - prevRevenueIdr) / prevRevenueIdr) * 1000) / 10
          : null,
      purchaseFrequency:
        uniqueBuyers > 0 ? Math.round((successfulOrdersCount / uniqueBuyers) * 100) / 100 : null,
      repeatPurchaseRatePct:
        uniqueBuyers > 0 ? Math.round((repeatBuyers / uniqueBuyers) * 1000) / 10 : null,
      retentionRatePct,
      averageOrderValueIdr:
        successfulOrdersCount > 0 ? Math.round(totalRevenueIdr / successfulOrdersCount) : null,
      topProductName: sortedProds[0]?.[0] || 'Belum ada data',
      topProductUnits: sortedProds[0]?.[1] || 0,
      favoriteCategory: sortedCats[0]?.[0] || 'Belum ada data',
    });
  }

  rows.sort((a, b) => b.totalRevenueIdr - a.totalRevenueIdr || b.customersCount - a.customersCount);

  return {
    rows,
    periodLabel,
    provinces,
    cities,
    categories,
    totalCustomersInScope: rows.reduce((s, r) => s + r.customersCount, 0),
    totalOrdersInScope: rows.reduce((s, r) => s + r.successfulOrdersCount, 0),
    totalRevenueInScope: rows.reduce((s, r) => s + r.totalRevenueIdr, 0),
  };
}

export function evaluateEarlyWarnings(
  db: MagnumCrmDatabase,
  nowMs: number = Date.now()
): {
  warnings: EvaluatedWarningItem[];
  countsBySeverity: Record<EarlyWarningSeverity, number>;
} {
  const th: EarlyWarningThresholdConfig =
    db.earlyWarningThresholds || DEFAULT_EARLY_WARNING_THRESHOLDS;
  const profiles = computeCustomerLoyaltyProfiles(db, nowMs);
  const savedCaseByKey = new Map<string, EarlyWarningCaseRecord>(
    (db.earlyWarningCases || []).map((c) => [c.alertKey, c])
  );
  const compById = new Map(db.b2bCompanies.map((c) => [c.id, c]));
  const warnings: EvaluatedWarningItem[] = [];

  const todayStr = new Date(nowMs).toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const makeItem = (
    alertKey: string,
    companyId: number,
    companyName: string,
    issueType: string,
    decliningIndicator: string,
    prevValue: string,
    currValue: string,
    pctChange: number | null,
    severity: EarlyWarningSeverity,
    recommendedAction: string
  ): EvaluatedWarningItem => {
    const saved = savedCaseByKey.get(alertKey);
    const comp = compById.get(companyId);
    const activityHistory = (comp?.activities || []).slice(0, 5).map((a) => ({
      date: a.createdAt,
      summary: a.summary,
      channel: a.channel,
    }));
    return {
      alertKey,
      companyId,
      companyName,
      issueType,
      decliningIndicator,
      prevValue,
      currValue,
      pctChange,
      severity,
      recommendedAction,
      alertDate: saved?.alertDate || todayStr,
      alertDateMs: saved?.alertDateMs || nowMs,
      handlingStatus: saved?.handlingStatus || 'Baru',
      handlingNotes: saved?.handlingNotes || '',
      updatedBy: saved?.updatedBy,
      activityHistory,
    };
  };

  for (const p of profiles) {
    const comp = compById.get(p.companyId);
    if (!comp) continue;

    if (
      (p.tier === 'Gold' || p.tier === 'Silver') &&
      p.daysSinceLastOrder !== null &&
      p.daysSinceLastOrder >= th.loyalInactivityDays
    ) {
      warnings.push(
        makeItem(
          `loyal-inactive:${p.companyId}`,
          p.companyId,
          p.ptName,
          'Pelanggan Loyal Mulai Tidak Aktif',
          `Hari sejak transaksi terakhir (Tier ${p.tier})`,
          `< ${th.loyalInactivityDays} hari`,
          `${p.daysSinceLastOrder} hari`,
          Math.round(((p.daysSinceLastOrder - th.loyalInactivityDays) / th.loyalInactivityDays) * 100),
          p.daysSinceLastOrder >= th.furnitureInactivityDays ? 'Critical' : 'Warning',
          `Jadwalkan follow-up konsultan senior & informasikan diskon loyalitas ${p.tier} (${p.discountPercent}%).`
        )
      );
    } else if (
      p.isCustomer &&
      p.daysSinceLastOrder !== null &&
      p.daysSinceLastOrder >= th.furnitureInactivityDays
    ) {
      warnings.push(
        makeItem(
          `cycle-inactivity:${p.companyId}`,
          p.companyId,
          p.ptName,
          'Melewati Siklus Pembelian Tanpa Repeat Order',
          'Siklus tidak aktif pembelian',
          `< ${th.furnitureInactivityDays} hari`,
          `${p.daysSinceLastOrder} hari`,
          Math.round(((p.daysSinceLastOrder - th.furnitureInactivityDays) / th.furnitureInactivityDays) * 100),
          'Warning',
          'Kirim penawaran properti baru atau jadwalkan konsultasi ulang.'
        )
      );
    }

    const currStart = nowMs - 90 * 86400000;
    const prevStart = currStart - 90 * 86400000;
    const validOrders = (comp.isCustomer ? comp.orders || [] : []).filter((o) =>
      isCompletedPaidOrder(o)
    );
    const currCount = validOrders.filter((o) => o.orderDateMs >= currStart).length;
    const prevCount = validOrders.filter(
      (o) => o.orderDateMs >= prevStart && o.orderDateMs < currStart
    ).length;
    if (prevCount >= 2 && currCount < prevCount) {
      const dropPct = Math.round(((prevCount - currCount) / prevCount) * 100);
      if (dropPct >= th.frequencyDropPct) {
        warnings.push(
          makeItem(
            `freq-drop:${p.companyId}`,
            p.companyId,
            p.ptName,
            'Penurunan Frekuensi Pembelian (90 Hari)',
            'Jumlah transaksi per 90 hari',
            `${prevCount} transaksi`,
            `${currCount} transaksi`,
            -dropPct,
            dropPct >= 50 ? 'Critical' : 'Warning',
            'Hubungi PIC pembelian untuk meninjau kebutuhan proyek kuartal berjalan.'
          )
        );
      }
    }

    if (p.isCustomer) {
      const latestActMs =
        comp.activities.length > 0
          ? Math.max(...comp.activities.map((a) => parseCrmDateMs(a.createdAt, undefined, nowMs)))
          : comp.createdAtMs || 0;
      const daysNoAct = Math.floor((nowMs - latestActMs) / 86400000);
      if (daysNoAct >= 60 && comp.activities.length > 0) {
        warnings.push(
          makeItem(
            `activity-drop:${p.companyId}`,
            p.companyId,
            p.ptName,
            'Penurunan Aktivitas Komunikasi Pelanggan',
            'Jarak komunikasi terakhir tim',
            '< 60 hari',
            `${daysNoAct} hari`,
            null,
            'Informasi',
            'Jadwalkan follow-up rutin atau kirim pembaruan portofolio properti.'
          )
        );
      }
    }
  }

  const campaigns = db.emailCampaigns || [];
  if (campaigns.length >= 2) {
    const sortedCamps = [...campaigns].sort((a, b) => b.sentAtMs - a.sentAtMs);
    const latest = sortedCamps[0];
    const prev = sortedCamps[1];
    if (
      latest.trackingSupported &&
      prev.trackingSupported &&
      latest.sentCount > 0 &&
      prev.sentCount > 0
    ) {
      const prevOpen = (prev.openedCount / prev.sentCount) * 100;
      const currOpen = (latest.openedCount / latest.sentCount) * 100;
      if (prevOpen > 0 && prevOpen - currOpen >= th.emailOpenDropPct) {
        warnings.push(
          makeItem(
            `email-open-drop:${latest.id}`,
            0,
            'Seluruh Segmen Email',
            'Penurunan Engagement Email Kampanye',
            'Email Open Rate',
            `${prevOpen.toFixed(1)}%`,
            `${currOpen.toFixed(1)}%`,
            Math.round(((currOpen - prevOpen) / prevOpen) * 100),
            'Warning',
            'Evaluasi subjek email, segmentasi tier, dan waktu pengiriman kampanye berikutnya.'
          )
        );
      }
    }
  }

  const openComplaints = (db.customerComplaints || []).filter((c) => c.status !== 'Selesai');
  if (openComplaints.length > 0) {
    const compGrouped = new Map<number, CustomerComplaintRecord[]>();
    for (const c of openComplaints) {
      const arr = compGrouped.get(c.companyId) || [];
      arr.push(c);
      compGrouped.set(c.companyId, arr);
    }
    for (const [companyId, tickets] of compGrouped.entries()) {
      warnings.push(
        makeItem(
          `complaint-open:${companyId}`,
          companyId,
          tickets[0].ptName,
          'Keluhan Pelanggan Membutuhkan Penyelesaian',
          'Tiket keluhan aktif',
          '0 tiket terbuka',
          `${tickets.length} tiket (${tickets[0].category})`,
          null,
          tickets.length >= 2 ? 'Critical' : 'Warning',
          'Prioritaskan eskalasi penyelesaian keluhan agar tidak memicu churn.'
        )
      );
    }
  }

  const severityRank: Record<EarlyWarningSeverity, number> = {
    Critical: 0,
    Warning: 1,
    Informasi: 2,
  };
  warnings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  const countsBySeverity: Record<EarlyWarningSeverity, number> = {
    Informasi: warnings.filter((w) => w.severity === 'Informasi').length,
    Warning: warnings.filter((w) => w.severity === 'Warning').length,
    Critical: warnings.filter((w) => w.severity === 'Critical').length,
  };

  return { warnings, countsBySeverity };
}

export interface KpiTablesCollection {
  newCustomersRows: Array<{
    companyId: number;
    ptName: string;
    city: string;
    customerSource: CustomerSource;
    approvedDate: string;
    assignedStaff: string;
    estimatedValueIdr: number;
  }>;
  successfulOrdersRows: Array<{
    companyId: number;
    orderNumber: string;
    ptName: string;
    productName: string;
    qty: number;
    orderDate: string;
    paymentStatus: string;
  }>;
  netRevenueRows: Array<{
    companyId: number;
    orderNumber: string;
    ptName: string;
    grossAmountIdr: number;
    discountPercent: number;
    discountAmountIdr: number;
    netAmountIdr: number;
    createdBy: string;
  }>;
  repeatOrderRows: Array<{
    companyId: number;
    ptName: string;
    tier: LoyaltyTier;
    ordersCount: number;
    statusLabel: 'Repeat Order (>1x)' | '1x Transaksi';
    lastOrderDate: string;
    totalNetIdr: number;
  }>;
  aovRows: Array<{
    companyId: number;
    orderNumber: string;
    ptName: string;
    netAmountIdr: number;
    benchmarkAovIdr: number;
    varianceIdr: number;
    categoryLabel: 'Di Atas AOV' | 'Di Bawah / Sama AOV';
  }>;
  csatRows: Array<{
    id: number;
    ptName: string;
    surveyDate: string;
    csatScore: number;
    npsScore: number;
    cesScore: number;
    comment: string;
  }>;
}

export interface FullCrmKpiSuite {
  periodLabel: string;
  segmentLabel: string;
  startMs: number;
  endMs: number;
  activeCustomersCount: number;
  realizedRevenueIdr: number;
  /** Strictly 6 main CRM KPIs with simple transparent formulas */
  mainKpis: KpiMetricResult[];
  /** Distinct table datasets for each of the 6 CRM KPIs */
  kpiTables: KpiTablesCollection;
  tierDistribution: Array<{ tier: LoyaltyTier; discountPercent: number; count: number; pct: number }>;
  sourceDistribution: Array<{ source: CustomerSource; count: number; revenueIdr: number }>;
  trendSeries: Array<{
    label: string;
    newCustomers: number;
    ordersCount: number;
    revenueIdr: number;
  }>;
  loyaltyProfiles: CustomerLoyaltyProfile[];
}

function fmtPct(v: number | null): string {
  return v === null ? 'Belum ada data' : `${v.toFixed(1)}%`;
}

function fmtCount(v: number | null, suffix = ''): string {
  return v === null ? 'Belum ada data' : `${v.toLocaleString('id-ID')}${suffix ? ` ${suffix}` : ''}`;
}

/**
 * Sistem KPI CRM Sederhana — hanya menggunakan 6 KPI utama dengan rumus sederhana & data riil CRM.
 */
export function computeFullCrmKpiSuite(
  db: MagnumCrmDatabase,
  options: {
    period: KpiPeriodPreset;
    customStart: string;
    customEnd: string;
    segment: 'ALL' | LoyaltyTier | CustomerSource;
  },
  nowMs: number = Date.now()
): FullCrmKpiSuite {
  const profiles = computeCustomerLoyaltyProfiles(db, nowMs);
  const profileById = new Map(profiles.map((p) => [p.companyId, p]));

  const tierList: LoyaltyTier[] = ['Gold', 'Silver', 'Copper', 'Reguler'];

  const filteredCompanies = db.b2bCompanies.filter((c) => {
    if (c.isArchived) return false;
    if (options.segment === 'ALL') return true;
    if (tierList.includes(options.segment as LoyaltyTier)) {
      return profileById.get(c.id)?.tier === options.segment;
    }
    const src = c.customerSource || inferCustomerSourceFromLeadSource(c.leadSource);
    return src === options.segment;
  });

  const { startMs, endMs, prevStartMs, prevEndMs, periodLabel } = resolvePeriodWindow(
    options.period,
    options.customStart,
    options.customEnd,
    filteredCompanies,
    nowMs
  );

  const scopedIds = new Set(filteredCompanies.map((c) => c.id));
  const validOrders = deduplicateSuccessfulOrders(filteredCompanies, nowMs);

  const currOrders = validOrders.filter((o) => o.orderMs >= startMs && o.orderMs <= endMs);
  const prevOrders = validOrders.filter((o) => o.orderMs >= prevStartMs && o.orderMs <= prevEndMs);

  const calcSixMetrics = (wStart: number, wEnd: number, ordersInWin: typeof currOrders) => {
    // 1. Pelanggan Baru B2B
    const newCusts = filteredCompanies.filter((c) => {
      if (!c.isCustomer) return false;
      const cMs = parseCrmDateMs(c.approvedAt || c.createdAt, c.approvedAtMs || c.createdAtMs, nowMs);
      return cMs >= wStart && cMs <= wEnd;
    });

    // 2. Transaksi Berhasil & 3. Total Pendapatan Bersih & 4. Repeat Order Rate & 5. AOV
    const ordersByBuyer = new Map<number, number>();
    let totalNet = 0;
    for (const row of ordersInWin) {
      totalNet += row.order.netAmountIdr;
      ordersByBuyer.set(row.company.id, (ordersByBuyer.get(row.company.id) || 0) + 1);
    }

    const ordersCount = ordersInWin.length;
    const uniqueBuyers = ordersByBuyer.size;
    const repeatBuyers = Array.from(ordersByBuyer.values()).filter((cnt) => cnt > 1).length;
    const repeatRatePct = uniqueBuyers > 0 ? (repeatBuyers / uniqueBuyers) * 100 : null;
    const aovIdr = ordersCount > 0 ? totalNet / ordersCount : null;

    // 6. Skor Kepuasan (CSAT)
    const surveysInWin = (db.customerSurveys || []).filter(
      (s: CustomerSurveyRecord) =>
        (scopedIds.has(s.companyId) || (options.segment === 'ALL' && s.companyId === 0)) &&
        s.surveyDateMs >= wStart &&
        s.surveyDateMs <= wEnd
    );
    const csatSum = surveysInWin.reduce((s, x) => s + x.csatScore, 0);
    const csatAvg = surveysInWin.length > 0 ? csatSum / surveysInWin.length : null;

    return {
      newCusts,
      newCustsCount: newCusts.length,
      ordersCount,
      totalNet,
      uniqueBuyers,
      repeatBuyers,
      repeatRatePct,
      aovIdr,
      surveysInWin,
      surveysCount: surveysInWin.length,
      csatSum,
      csatAvg,
    };
  };

  const currWin = calcSixMetrics(startMs, endMs, currOrders);
  const prevWin = calcSixMetrics(prevStartMs, prevEndMs, prevOrders);

  const makeMetric = (
    partial: Omit<
      KpiMetricResult,
      | 'displayValue'
      | 'prevDisplayValue'
      | 'deltaValue'
      | 'deltaLabel'
      | 'trendDirection'
      | 'periodLabel'
    > & { formatFn: (v: number | null) => string }
  ): KpiMetricResult => {
    const delta =
      partial.value !== null && partial.prevValue !== null ? partial.value - partial.prevValue : null;
    let trendDirection: 'up' | 'down' | 'neutral' = 'neutral';
    let deltaLabel = 'Belum ada pembanding';
    if (delta !== null) {
      if (Math.abs(delta) < 0.01) {
        trendDirection = 'neutral';
        deltaLabel = 'Stabil (0)';
      } else {
        trendDirection = delta > 0 ? 'up' : 'down';
        const sign = delta > 0 ? '+' : '';
        if (partial.unit === 'IDR') {
          deltaLabel = `${sign}${formatIdr(Math.round(delta))}`;
        } else if (partial.unit === '%') {
          deltaLabel = `${sign}${delta.toFixed(1)} pp`;
        } else if (partial.unit === 'skor') {
          deltaLabel = `${sign}${delta.toFixed(2)} skor`;
        } else {
          deltaLabel = `${sign}${Math.round(delta)} ${partial.unit}`;
        }
      }
    }
    return {
      key: partial.key,
      label: partial.label,
      category: partial.category,
      value: partial.value,
      displayValue: partial.formatFn(partial.value),
      unit: partial.unit,
      prevValue: partial.prevValue,
      prevDisplayValue: partial.formatFn(partial.prevValue),
      deltaValue: delta,
      deltaLabel,
      trendDirection,
      higherIsBetter: partial.higherIsBetter,
      sampleSize: partial.sampleSize,
      formula: partial.formula,
      calculationDetail: partial.calculationDetail,
      dataSource: partial.dataSource,
      periodLabel,
      limitationNote: partial.limitationNote,
    };
  };

  const m1NewCustomers = makeMetric({
    key: 'new_customers',
    label: '1. Pelanggan Baru B2B',
    category: 'Pertumbuhan Klien',
    value: currWin.newCustsCount,
    prevValue: prevWin.newCustsCount,
    unit: 'pelanggan',
    higherIsBetter: true,
    sampleSize: filteredCompanies.filter((c) => c.isCustomer).length,
    formula: 'Jumlah perusahaan B2B resmi (isCustomer) yang disetujui dalam periode',
    calculationDetail: `${currWin.newCustsCount} perusahaan disetujui pada periode aktif`,
    dataSource: 'b2bCompanies (isCustomer = true)',
    formatFn: (v) => fmtCount(v, 'PT'),
  });

  const m2SuccessfulOrders = makeMetric({
    key: 'successful_orders',
    label: '2. Transaksi Berhasil',
    category: 'Volume Penjualan',
    value: currWin.ordersCount,
    prevValue: prevWin.ordersCount,
    unit: 'transaksi',
    higherIsBetter: true,
    sampleSize: currWin.ordersCount,
    formula: 'Jumlah transaksi dibayar & selesai (bukan Dibatalkan / Menunggu Pembayaran)',
    calculationDetail: `${currWin.ordersCount} transaksi sah tercatat`,
    dataSource: 'b2bCompanies[].orders',
    formatFn: (v) => fmtCount(v, 'transaksi'),
  });

  const m3TotalRevenue = makeMetric({
    key: 'total_net_revenue',
    label: '3. Total Pendapatan Bersih',
    category: 'Pendapatan',
    value: currWin.totalNet,
    prevValue: prevWin.totalNet,
    unit: 'IDR',
    higherIsBetter: true,
    sampleSize: currWin.ordersCount,
    formula: 'Total (Harga Produk − Diskon) dari seluruh transaksi berhasil',
    calculationDetail: `Akumulasi ${currWin.ordersCount} transaksi = ${formatIdr(currWin.totalNet)}`,
    dataSource: 'b2bCompanies[].orders.netAmountIdr',
    formatFn: (v) => (v === null ? 'Belum ada data' : formatIdr(Math.round(v))),
  });

  const m4RepeatOrderRate = makeMetric({
    key: 'repeat_order_rate',
    label: '4. Repeat Order Rate',
    category: 'Loyalitas B2B',
    value: currWin.repeatRatePct,
    prevValue: prevWin.repeatRatePct,
    unit: '%',
    higherIsBetter: true,
    sampleSize: currWin.uniqueBuyers,
    formula: '(Jumlah pelanggan beli > 1x ÷ Total pelanggan pembeli) × 100%',
    calculationDetail:
      currWin.uniqueBuyers > 0
        ? `(${currWin.repeatBuyers} ÷ ${currWin.uniqueBuyers}) × 100% = ${currWin.repeatRatePct?.toFixed(1)}%`
        : 'Belum ada pelanggan pembeli pada periode ini',
    dataSource: 'b2bCompanies[].orders',
    formatFn: fmtPct,
  });

  const m5AverageOrderValue = makeMetric({
    key: 'average_order_value',
    label: '5. Rata-rata Nilai Transaksi',
    category: 'Nilai Pesanan',
    value: currWin.aovIdr,
    prevValue: prevWin.aovIdr,
    unit: 'IDR',
    higherIsBetter: true,
    sampleSize: currWin.ordersCount,
    formula: 'Total Pendapatan Bersih ÷ Jumlah Transaksi Berhasil',
    calculationDetail:
      currWin.ordersCount > 0
        ? `${formatIdr(currWin.totalNet)} ÷ ${currWin.ordersCount} = ${formatIdr(Math.round(currWin.aovIdr || 0))}`
        : 'Belum ada transaksi berhasil pada periode ini',
    dataSource: 'b2bCompanies[].orders',
    formatFn: (v) => (v === null ? 'Belum ada data' : formatIdr(Math.round(v))),
  });

  const m6Csat = makeMetric({
    key: 'csat',
    label: '6. Skor Kepuasan (CSAT)',
    category: 'Kepuasan Pelanggan',
    value: currWin.csatAvg,
    prevValue: prevWin.csatAvg,
    unit: 'skor',
    higherIsBetter: true,
    sampleSize: currWin.surveysCount,
    formula: 'Total skor survei (1–5) ÷ Jumlah respons survei',
    calculationDetail:
      currWin.surveysCount > 0
        ? `${currWin.csatSum} ÷ ${currWin.surveysCount} = ${currWin.csatAvg?.toFixed(2)} / 5`
        : 'Belum ada respons survei pada periode ini',
    dataSource: 'customerSurveys',
    limitationNote: currWin.surveysCount === 0 ? 'Belum ada survei pelanggan pada periode terpilih.' : undefined,
    formatFn: (v) => (v === null ? 'Belum ada data' : `${v.toFixed(2)} / 5`),
  });

  // Build 6 distinct KPI tables from current filtered window data
  const sortedCurrOrders = currOrders.slice().sort((a, b) => b.orderMs - a.orderMs);
  const benchmarkAovIdr = Math.round(currWin.aovIdr || 0);

  const buyerStatsMap = new Map<
    number,
    {
      company: B2bCompany;
      ordersCount: number;
      lastOrderMs: number;
      lastOrderDate: string;
      totalNetIdr: number;
    }
  >();
  for (const row of sortedCurrOrders) {
    const prev = buyerStatsMap.get(row.company.id);
    if (!prev) {
      buyerStatsMap.set(row.company.id, {
        company: row.company,
        ordersCount: 1,
        lastOrderMs: row.orderMs,
        lastOrderDate: row.order.orderDate || row.order.createdAt,
        totalNetIdr: row.order.netAmountIdr,
      });
    } else {
      prev.ordersCount += 1;
      prev.totalNetIdr += row.order.netAmountIdr;
      if (row.orderMs > prev.lastOrderMs) {
        prev.lastOrderMs = row.orderMs;
        prev.lastOrderDate = row.order.orderDate || row.order.createdAt;
      }
    }
  }

  const kpiTables: KpiTablesCollection = {
    newCustomersRows: currWin.newCusts
      .slice()
      .sort(
        (a, b) =>
          parseCrmDateMs(b.approvedAt || b.createdAt, b.approvedAtMs || b.createdAtMs, nowMs) -
          parseCrmDateMs(a.approvedAt || a.createdAt, a.approvedAtMs || a.createdAtMs, nowMs)
      )
      .map((c) => ({
        companyId: c.id,
        ptName: c.ptName,
        city: c.city,
        customerSource: c.customerSource || inferCustomerSourceFromLeadSource(c.leadSource),
        approvedDate: c.approvedAt || c.convertedAt || c.createdAt,
        assignedStaff: c.assignedStaff,
        estimatedValueIdr: c.discountedValueIdr ?? c.estimatedValueIdr ?? 0,
      })),
    successfulOrdersRows: sortedCurrOrders.map(({ company, order }) => ({
      companyId: company.id,
      orderNumber: order.orderNumber,
      ptName: company.ptName,
      productName: order.productName,
      qty: order.qty,
      orderDate: order.orderDate || order.createdAt,
      paymentStatus: order.paymentStatus,
    })),
    netRevenueRows: sortedCurrOrders.map(({ company, order }) => ({
      companyId: company.id,
      orderNumber: order.orderNumber,
      ptName: company.ptName,
      grossAmountIdr: order.grossAmountIdr,
      discountPercent: order.discountPercent || 0,
      discountAmountIdr: Math.max(0, (order.grossAmountIdr || 0) - (order.netAmountIdr || 0)),
      netAmountIdr: order.netAmountIdr,
      createdBy: order.createdBy || company.assignedStaff,
    })),
    repeatOrderRows: Array.from(buyerStatsMap.values())
      .sort((a, b) => b.ordersCount - a.ordersCount || b.totalNetIdr - a.totalNetIdr)
      .map((entry) => ({
        companyId: entry.company.id,
        ptName: entry.company.ptName,
        tier: profileById.get(entry.company.id)?.tier || 'Reguler',
        ordersCount: entry.ordersCount,
        statusLabel: entry.ordersCount > 1 ? 'Repeat Order (>1x)' : '1x Transaksi',
        lastOrderDate: entry.lastOrderDate,
        totalNetIdr: entry.totalNetIdr,
      })),
    aovRows: sortedCurrOrders
      .slice()
      .sort((a, b) => b.order.netAmountIdr - a.order.netAmountIdr)
      .map(({ company, order }) => {
        const varianceIdr = order.netAmountIdr - benchmarkAovIdr;
        return {
          companyId: company.id,
          orderNumber: order.orderNumber,
          ptName: company.ptName,
          netAmountIdr: order.netAmountIdr,
          benchmarkAovIdr,
          varianceIdr,
          categoryLabel: order.netAmountIdr > benchmarkAovIdr ? 'Di Atas AOV' : 'Di Bawah / Sama AOV',
        };
      }),
    csatRows: currWin.surveysInWin
      .slice()
      .sort((a, b) => b.surveyDateMs - a.surveyDateMs)
      .map((s) => ({
        id: s.id,
        ptName: s.ptName,
        surveyDate: s.surveyDate,
        csatScore: s.csatScore,
        npsScore: s.npsScore,
        cesScore: s.cesScore,
        comment: s.comment || '-',
      })),
  };

  const scopedProfiles = profiles.filter((p) => scopedIds.has(p.companyId));
  const cfgRules = db.loyaltyConfig?.tierRules || DEFAULT_LOYALTY_CONFIG.tierRules;
  const discountMap = new Map<LoyaltyTier, number>(
    cfgRules.map((r) => [r.tier, r.discountPercent])
  );

  const tierDistribution = tierList.map((tier) => {
    const officialProfiles = scopedProfiles.filter((p) => p.isCustomer);
    const count = officialProfiles.filter((p) => p.tier === tier).length;
    return {
      tier,
      discountPercent: discountMap.get(tier) ?? getB2bLoyaltyTier(tier === 'Gold' ? 15 : tier === 'Silver' ? 7 : tier === 'Copper' ? 3 : 0).discountPercent,
      count,
      pct: officialProfiles.length > 0 ? Math.round((count / officialProfiles.length) * 1000) / 10 : 0,
    };
  });

  const sourceDistribution = CUSTOMER_SOURCES.map((source) => {
    const matched = filteredCompanies.filter(
      (c) => (c.customerSource || inferCustomerSourceFromLeadSource(c.leadSource)) === source
    );
    const revenueIdr = matched.reduce(
      (sum, c) =>
        sum +
        (c.isCustomer ? c.orders || [] : [])
          .filter((o) => isCompletedPaidOrder(o))
          .reduce((os, o) => os + o.netAmountIdr, 0),
      0
    );
    return { source, count: matched.length, revenueIdr };
  }).filter((s) => s.count > 0 || s.source === 'Belum Diketahui');

  const bucketsCount = 6;
  const bucketSpan = Math.max(86400000, Math.floor((endMs - startMs) / bucketsCount));
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const trendSeries = Array.from({ length: bucketsCount }, (_, idx) => {
    const bStart = startMs + idx * bucketSpan;
    const bEnd = idx === bucketsCount - 1 ? endMs : bStart + bucketSpan - 1;
    const d = new Date(bEnd);
    const label = `${d.getDate()} ${months[d.getMonth()]}`;
    const bOrders = currOrders.filter((o) => o.orderMs >= bStart && o.orderMs <= bEnd);
    const bCusts = filteredCompanies.filter((c) => {
      if (!c.isCustomer) return false;
      const cMs = parseCrmDateMs(c.approvedAt || c.createdAt, c.approvedAtMs || c.createdAtMs, nowMs);
      return cMs >= bStart && cMs <= bEnd;
    }).length;
    const rev = bOrders.reduce((s, o) => s + o.order.netAmountIdr, 0);
    return {
      label,
      newCustomers: bCusts,
      ordersCount: bOrders.length,
      revenueIdr: rev,
    };
  });

  return {
    periodLabel,
    segmentLabel: options.segment === 'ALL' ? 'Semua Segmen Pelanggan' : options.segment,
    startMs,
    endMs,
    activeCustomersCount: filteredCompanies.filter((c) => c.isCustomer).length,
    realizedRevenueIdr: currWin.totalNet,
    mainKpis: [
      m1NewCustomers,
      m2SuccessfulOrders,
      m3TotalRevenue,
      m4RepeatOrderRate,
      m5AverageOrderValue,
      m6Csat,
    ],
    kpiTables,
    tierDistribution,
    sourceDistribution,
    trendSeries,
    loyaltyProfiles: scopedProfiles,
  };
}

// =============================================================================
// EMPLOYEE MONTHLY REVENUE EARLY WARNING SYSTEM (12-MONTH ANALYSIS & DECLINE)
// =============================================================================

const MONTH_SHORT_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function getJakartaMonthParts(ms: number): { year: number; month: number; monthKey: string; label: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date(ms));
  const y = Number(parts.find((p) => p.type === 'year')?.value || new Date(ms).getFullYear());
  const m = Number(parts.find((p) => p.type === 'month')?.value || new Date(ms).getMonth() + 1);
  const monthKey = `${y}-${String(m).padStart(2, '0')}`;
  const label = `${MONTH_SHORT_ID[Math.max(0, Math.min(11, m - 1))]} ${String(y).slice(-2)}`;
  return { year: y, month: m, monthKey, label };
}

function resolveEmployeeStatus(achievementPct: number): EmployeeEwsStatus {
  if (achievementPct >= 100) return 'Achieved';
  if (achievementPct >= 75) return 'Warning';
  return 'Critical';
}

export function evaluateEmployeeRevenueWarnings(
  db: MagnumCrmDatabase,
  nowMs: number = Date.now()
): CompanyEwsMonitoringSummary {
  const target = EMPLOYEE_MONTHLY_REVENUE_TARGET_IDR;
  const currentRef = getJakartaMonthParts(nowMs);

  // Build chronological 12-month buckets ending on currentRef month
  const buckets: Array<{ monthKey: string; label: string }> = [];
  for (let offset = 11; offset >= 0; offset--) {
    let m = currentRef.month - offset;
    let y = currentRef.year;
    while (m <= 0) {
      m += 12;
      y -= 1;
    }
    const monthKey = `${y}-${String(m).padStart(2, '0')}`;
    const label = `${MONTH_SHORT_ID[m - 1]} ${String(y).slice(-2)}`;
    buckets.push({ monthKey, label });
  }
  const bucketIndexByKey = new Map(buckets.map((b, i) => [b.monthKey, i]));

  const staffUsers = (db.users || []).filter((u) => u.role === 'staff');
  const staffKeySet = new Set(staffUsers.map((u) => u.identifier.toLowerCase()));
  const staffIdentifierByLower = new Map(
    staffUsers.map((u) => [u.identifier.toLowerCase(), u.identifier])
  );

  // Per-employee monthly aggregators strictly from actual stored paid transactions
  const revByStaffMonth = new Map<string, number[]>();
  const ordersByStaffMonth = new Map<string, number[]>();
  const companyRevByMonth = new Array<number>(12).fill(0);
  const companyOrdersByMonth = new Array<number>(12).fill(0);

  for (const u of staffUsers) {
    revByStaffMonth.set(u.identifier, new Array<number>(12).fill(0));
    ordersByStaffMonth.set(u.identifier, new Array<number>(12).fill(0));
  }

  const seenOrders = new Set<string>();
  for (const comp of db.b2bCompanies || []) {
    if (comp.isArchived || !comp.isCustomer) continue;
    for (const ord of comp.orders || []) {
      if (!isCompletedPaidOrder(ord)) continue;
      const dedupeKey = `${comp.id}:${ord.orderNumber || ord.id}`;
      if (seenOrders.has(dedupeKey)) continue;
      seenOrders.add(dedupeKey);

      const oMs = parseCrmDateMs(ord.orderDate || ord.createdAt, ord.orderDateMs, nowMs);
      const { monthKey } = getJakartaMonthParts(oMs);
      const bIdx = bucketIndexByKey.get(monthKey);
      if (bIdx === undefined) continue;

      const net = Math.max(0, Number(ord.netAmountIdr) || 0);
      companyRevByMonth[bIdx] += net;
      companyOrdersByMonth[bIdx] += 1;

      const creatorLower = (ord.createdBy || '').trim().toLowerCase();
      const assignedLower = (comp.assignedStaff || '').trim().toLowerCase();
      const ownerIdentifier = staffKeySet.has(creatorLower)
        ? staffIdentifierByLower.get(creatorLower)
        : staffKeySet.has(assignedLower)
        ? staffIdentifierByLower.get(assignedLower)
        : undefined;

      if (ownerIdentifier) {
        const revArr = revByStaffMonth.get(ownerIdentifier);
        const ordArr = ordersByStaffMonth.get(ownerIdentifier);
        if (revArr && ordArr) {
          revArr[bIdx] += net;
          ordArr[bIdx] += 1;
        }
      }
    }
  }

  const currentMonthLabel = buckets[11]?.label || currentRef.label;
  const prevMonthLabel = buckets[10]?.label || '';

  const employees: EmployeeEwsReport[] = staffUsers.map((u) => {
    const revArr = revByStaffMonth.get(u.identifier) || new Array<number>(12).fill(0);
    const ordArr = ordersByStaffMonth.get(u.identifier) || new Array<number>(12).fill(0);

    const monthlyHistory: EmployeeMonthlyRevenuePoint[] = buckets.map((b, idx) => {
      const rev = revArr[idx];
      const pct = Math.round((rev / target) * 1000) / 10;
      let momDeltaPct: number | null = null;
      if (idx > 0) {
        const prevRev = revArr[idx - 1];
        if (prevRev > 0) {
          momDeltaPct = Math.round(((rev - prevRev) / prevRev) * 1000) / 10;
        } else if (rev > 0) {
          momDeltaPct = 100;
        } else {
          momDeltaPct = 0;
        }
      }
      return {
        monthKey: b.monthKey,
        label: b.label,
        revenueIdr: rev,
        ordersCount: ordArr[idx],
        targetPct: pct,
        status: resolveEmployeeStatus(pct),
        momDeltaPct,
      };
    });

    const curr = monthlyHistory[11];
    const prev = monthlyHistory[10];
    const totalRevenue12mIdr = revArr.reduce((s, v) => s + v, 0);
    const avgRevenue12mIdr = Math.round(totalRevenue12mIdr / 12);

    let highestPoint = monthlyHistory[0];
    let lowestPoint = monthlyHistory[0];
    for (const pt of monthlyHistory) {
      if (pt.revenueIdr >= highestPoint.revenueIdr) highestPoint = pt;
      if (pt.revenueIdr <= lowestPoint.revenueIdr) lowestPoint = pt;
    }

    const momDiffIdr = curr.revenueIdr - prev.revenueIdr;
    const momChangePct = curr.momDeltaPct;

    // Count trailing consecutive MoM drops ending at current month
    let consecutiveDeclineMonths = 0;
    for (let i = 11; i >= 1; i--) {
      if (revArr[i] < revArr[i - 1]) {
        consecutiveDeclineMonths += 1;
      } else {
        break;
      }
    }

    const isDecliningMom = curr.revenueIdr < prev.revenueIdr;
    const isAchievementDropping = curr.targetPct < prev.targetPct;
    const isFarBelow12mAvg = avgRevenue12mIdr > 0 && curr.revenueIdr < avgRevenue12mIdr * 0.75;

    let trendDirection: EmployeeEwsTrend = 'Stable';
    if (consecutiveDeclineMonths >= 2 || (momChangePct !== null && momChangePct <= -5)) {
      trendDirection = 'Trending Down';
    } else if (
      (momChangePct !== null && momChangePct >= 5) ||
      (avgRevenue12mIdr > 0 && curr.revenueIdr >= avgRevenue12mIdr * 1.05 && curr.revenueIdr >= prev.revenueIdr)
    ) {
      trendDirection = 'Trending Up';
    }

    const activeWarnings: EmployeeDeclineWarning[] = [];
    if (curr.status === 'Critical') {
      activeWarnings.push({
        id: `target-crit:${u.identifier}:${curr.monthKey}`,
        employeeIdentifier: u.identifier,
        employeeName: u.fullName,
        triggerType: 'TARGET_CRITICAL',
        severity: 'Critical',
        title: `Pencapaian Critical (${curr.targetPct.toFixed(1)}% dari Target)`,
        detail: `Pendapatan ${curr.label} sebesar ${formatIdr(curr.revenueIdr)} masih di bawah 75% target minimum Rp30.000.000.`,
        monthLabel: curr.label,
      });
    } else if (curr.status === 'Warning') {
      activeWarnings.push({
        id: `target-warn:${u.identifier}:${curr.monthKey}`,
        employeeIdentifier: u.identifier,
        employeeName: u.fullName,
        triggerType: 'TARGET_WARNING',
        severity: 'Warning',
        title: `Pencapaian Warning (${curr.targetPct.toFixed(1)}% dari Target)`,
        detail: `Pendapatan ${curr.label} sebesar ${formatIdr(curr.revenueIdr)} belum mencapai target Rp30.000.000.`,
        monthLabel: curr.label,
      });
    }

    if (consecutiveDeclineMonths >= 2) {
      activeWarnings.push({
        id: `consec-drop:${u.identifier}:${curr.monthKey}`,
        employeeIdentifier: u.identifier,
        employeeName: u.fullName,
        triggerType: 'CONSECUTIVE_DROP',
        severity: 'Critical',
        title: `Penurunan Pendapatan ${consecutiveDeclineMonths + 1} Bulan Berturut-turut`,
        detail: `Pendapatan terus turun selama ${consecutiveDeclineMonths} periode MoM berturut-turut hingga ${curr.label} (${formatIdr(curr.revenueIdr)}).`,
        monthLabel: curr.label,
      });
    } else if (isDecliningMom) {
      activeWarnings.push({
        id: `mom-drop:${u.identifier}:${curr.monthKey}`,
        employeeIdentifier: u.identifier,
        employeeName: u.fullName,
        triggerType: 'MOM_DROP',
        severity: 'Warning',
        title: `Pendapatan Menurun Dibanding Bulan Sebelumnya (${prev.label})`,
        detail: `Turun ${formatIdr(Math.abs(momDiffIdr))} (${momChangePct !== null ? `${momChangePct.toFixed(1)}%` : '0%'}) dari ${formatIdr(prev.revenueIdr)} menjadi ${formatIdr(curr.revenueIdr)}.`,
        monthLabel: curr.label,
      });
    }

    if (isAchievementDropping && !isDecliningMom) {
      activeWarnings.push({
        id: `pct-drop:${u.identifier}:${curr.monthKey}`,
        employeeIdentifier: u.identifier,
        employeeName: u.fullName,
        triggerType: 'TARGET_PCT_DROP',
        severity: 'Warning',
        title: 'Penurunan Persentase Pencapaian Target',
        detail: `Pencapaian target turun dari ${prev.targetPct.toFixed(1)}% (${prev.label}) menjadi ${curr.targetPct.toFixed(1)}% (${curr.label}).`,
        monthLabel: curr.label,
      });
    }

    if (isFarBelow12mAvg) {
      activeWarnings.push({
        id: `below-avg:${u.identifier}:${curr.monthKey}`,
        employeeIdentifier: u.identifier,
        employeeName: u.fullName,
        triggerType: 'BELOW_AVG_12M',
        severity: 'Critical',
        title: 'Pendapatan Jauh di Bawah Rata-rata 12 Bulan',
        detail: `Pendapatan bulan ini (${formatIdr(curr.revenueIdr)}) berada di bawah 75% rata-rata 12 bulan terakhir (${formatIdr(avgRevenue12mIdr)}).`,
        monthLabel: curr.label,
      });
    }

    // Build chronological 12-month warning history from historical data
    const warningHistory: EmployeeDeclineWarning[] = [];
    for (let i = 11; i >= 0; i--) {
      const pt = monthlyHistory[i];
      if (pt.status === 'Critical') {
        warningHistory.push({
          id: `hist-crit:${u.identifier}:${pt.monthKey}`,
          employeeIdentifier: u.identifier,
          employeeName: u.fullName,
          triggerType: 'TARGET_CRITICAL',
          severity: 'Critical',
          title: `Target Critical — ${pt.label} (${pt.targetPct.toFixed(1)}%)`,
          detail: `Realisasi ${formatIdr(pt.revenueIdr)} dari target ${formatIdr(target)} (${pt.ordersCount} transaksi).`,
          monthLabel: pt.label,
        });
      } else if (pt.status === 'Warning') {
        warningHistory.push({
          id: `hist-warn:${u.identifier}:${pt.monthKey}`,
          employeeIdentifier: u.identifier,
          employeeName: u.fullName,
          triggerType: 'TARGET_WARNING',
          severity: 'Warning',
          title: `Target Warning — ${pt.label} (${pt.targetPct.toFixed(1)}%)`,
          detail: `Realisasi ${formatIdr(pt.revenueIdr)} dari target ${formatIdr(target)} (${pt.ordersCount} transaksi).`,
          monthLabel: pt.label,
        });
      }
      if (i > 0 && revArr[i] < revArr[i - 1]) {
        const dropAmt = revArr[i - 1] - revArr[i];
        warningHistory.push({
          id: `hist-mom:${u.identifier}:${pt.monthKey}`,
          employeeIdentifier: u.identifier,
          employeeName: u.fullName,
          triggerType: 'MOM_DROP',
          severity: i >= 2 && revArr[i - 1] < revArr[i - 2] ? 'Critical' : 'Warning',
          title: `Penurunan MoM — ${pt.label}`,
          detail: `Turun ${formatIdr(dropAmt)} dibandingkan ${monthlyHistory[i - 1].label} (${formatIdr(revArr[i - 1])}).`,
          monthLabel: pt.label,
        });
      }
    }

    // Automated tailored recommendations
    const recommendations: string[] = [];
    if (curr.status === 'Critical') {
      recommendations.push('Evaluasi performa penjualan dan audit pipeline prospek yang sedang berjalan.');
      recommendations.push('Berikan pendampingan atau pelatihan intensif teknik closing B2B bersama manajer.');
      recommendations.push('Periksa jumlah prospek pelanggan aktif dan tambah sumber lead baru setiap minggu.');
    } else if (curr.status === 'Warning') {
      recommendations.push('Tingkatkan aktivitas follow-up pelanggan untuk prospek tahap Negosiasi & Follow Up.');
      recommendations.push('Evaluasi strategi penjualan dan tawarkan paket furnitur atau insentif termin B2B.');
    }
    if (consecutiveDeclineMonths >= 2 || isDecliningMom) {
      recommendations.push('Evaluasi strategi penjualan untuk membalikkan tren penurunan pendapatan bulanan.');
    }
    if (isFarBelow12mAvg) {
      recommendations.push('Lakukan review mingguan konversi pelanggan lama (repeat order) dan prospek tertunda.');
    }
    if (recommendations.length === 0) {
      recommendations.push('Pertahankan konsistensi follow-up dan maksimalkan upsell ke klien Repeat Order.');
      recommendations.push('Jaga tingkat konversi prospek di atas target Rp30.000.000 per bulan.');
    }

    return {
      userId: u.id,
      employeeCode: u.employeeCode || `EMP-${u.identifier}`,
      identifier: u.identifier,
      fullName: u.fullName,
      department: u.department || 'Konsultansi & Penjualan B2B',
      position: u.position || 'Konsultan Internal',
      statusAccount: u.status,
      targetRevenueIdr: target,
      actualRevenueIdr: curr.revenueIdr,
      prevMonthRevenueIdr: prev.revenueIdr,
      achievementPct: curr.targetPct,
      prevAchievementPct: prev.targetPct,
      ewsStatus: curr.status,
      monthlyHistory,
      totalRevenue12mIdr,
      avgRevenue12mIdr,
      highestMonth: {
        monthKey: highestPoint.monthKey,
        label: highestPoint.label,
        revenueIdr: highestPoint.revenueIdr,
      },
      lowestMonth: {
        monthKey: lowestPoint.monthKey,
        label: lowestPoint.label,
        revenueIdr: lowestPoint.revenueIdr,
      },
      momDiffIdr,
      momChangePct,
      trendDirection,
      isDecliningMom,
      consecutiveDeclineMonths,
      isAchievementDropping,
      isFarBelow12mAvg,
      activeWarnings,
      warningHistory,
      recommendations: Array.from(new Set(recommendations)),
    };
  });

  // Sort Critical -> Warning -> Achieved, then lower achievement first so high-risk employees are visible immediately
  const statusOrder: Record<EmployeeEwsStatus, number> = { Critical: 0, Warning: 1, Achieved: 2 };
  employees.sort(
    (a, b) =>
      statusOrder[a.ewsStatus] - statusOrder[b.ewsStatus] ||
      a.achievementPct - b.achievementPct ||
      a.fullName.localeCompare(b.fullName)
  );

  const achievedCount = employees.filter((e) => e.ewsStatus === 'Achieved').length;
  const warningCount = employees.filter((e) => e.ewsStatus === 'Warning').length;
  const criticalCount = employees.filter((e) => e.ewsStatus === 'Critical').length;
  const belowTargetCount = warningCount + criticalCount;
  const totalCurrentMonthRevenueIdr = employees.reduce((s, e) => s + e.actualRevenueIdr, 0);
  const avgEmployeeRevenueIdr =
    employees.length > 0 ? Math.round(totalCurrentMonthRevenueIdr / employees.length) : 0;

  const dashboardAlerts: EmployeeDeclineWarning[] = [];
  for (const emp of employees) {
    for (const w of emp.activeWarnings) {
      dashboardAlerts.push(w);
    }
  }
  dashboardAlerts.sort((a, b) => (a.severity === 'Critical' ? -1 : 1) - (b.severity === 'Critical' ? -1 : 1));

  const company12MonthTrend = buckets.map((b, idx) => ({
    monthKey: b.monthKey,
    label: b.label,
    revenueIdr: companyRevByMonth[idx],
    targetTotalIdr: target * Math.max(1, employees.length),
    ordersCount: companyOrdersByMonth[idx],
  }));

  return {
    currentMonthKey: currentRef.monthKey,
    currentMonthLabel,
    prevMonthLabel,
    targetPerEmployeeIdr: target,
    totalEmployees: employees.length,
    achievedCount,
    belowTargetCount,
    warningCount,
    criticalCount,
    avgEmployeeRevenueIdr,
    totalCurrentMonthRevenueIdr,
    company12MonthTrend,
    dashboardAlerts,
    employees,
  };
}
