import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Info,
  Smile,
  Table2,
} from 'lucide-react';
import {
  CUSTOMER_SOURCES,
  CustomerSource,
  LoyaltyTier,
  MagnumCrmDatabase,
  ThemeTokens,
} from '../types/crm';
import { formatIdr } from '../data/seedData';
import { apiClient } from '../utils/apiClient';
import {
  computeFullCrmKpiSuite,
  KpiPeriodPreset,
} from '../utils/crmKpiEngine';
import { GlinCard } from './GlinUiPrimitives';
import { BreakdownProgressBars, TremorBarChart, TremorLineChart } from './TremorCharts';

interface CrmKpiDashboardModuleProps {
  t: ThemeTokens;
  db: MagnumCrmDatabase;
  isAdmin: boolean;
  onDbUpdated: (nextDb: MagnumCrmDatabase) => void;
  onShowToast: (msg: string) => void;
}

export default function CrmKpiDashboardModule({
  t,
  db,
  onDbUpdated,
  onShowToast,
}: CrmKpiDashboardModuleProps) {
  const [period, setPeriod] = useState<KpiPeriodPreset>('all');
  const [customStart, setCustomStart] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 89);
    return d.toISOString().slice(0, 10);
  });
  const [customEnd, setCustomEnd] = useState(() => new Date().toISOString().slice(0, 10));
  const [segment, setSegment] = useState<'ALL' | LoyaltyTier | CustomerSource>('ALL');
  const [selectedMetricKey, setSelectedMetricKey] = useState<string>('new_customers');
  const [showAllSixTables, setShowAllSixTables] = useState<boolean>(false);
  const [selectedChartIdx, setSelectedChartIdx] = useState<number | null>(null);

  // Input Survei CSAT riil untuk KPI #6
  const [showSurveyDrawer, setShowSurveyDrawer] = useState(false);
  const activeCompanies = useMemo(
    () => db.b2bCompanies.filter((c) => !c.isArchived),
    [db.b2bCompanies]
  );
  const [survCompanyId, setSurvCompanyId] = useState<number>(activeCompanies[0]?.id || 0);
  const [survCsat, setSurvCsat] = useState(5);
  const [survComment, setSurvComment] = useState('');

  const suite = useMemo(
    () =>
      computeFullCrmKpiSuite(db, {
        period,
        customStart,
        customEnd,
        segment,
      }),
    [db, period, customStart, customEnd, segment]
  );

  const inspectedMetric = useMemo(() => {
    return (
      suite.mainKpis.find((m) => m.key === selectedMetricKey) ||
      suite.mainKpis[0] ||
      null
    );
  }, [suite, selectedMetricKey]);

  const trendLineData = useMemo(
    () =>
      suite.trendSeries.map((pt) => ({
        label: pt.label,
        value: pt.ordersCount,
        secondaryValue: pt.newCustomers,
      })),
    [suite.trendSeries]
  );

  const revenueBarData = useMemo(
    () =>
      suite.trendSeries.map((pt) => ({
        label: pt.label,
        value: pt.revenueIdr,
      })),
    [suite.trendSeries]
  );

  const sourceBars = useMemo(
    () =>
      suite.sourceDistribution.map((s, idx) => ({
        key: s.source,
        label: s.source,
        sublabel: s.revenueIdr > 0 ? formatIdr(s.revenueIdr) : 'Belum ada transaksi berhasil',
        value: s.count,
        formattedValue: `${s.count} PT`,
        color: idx === 0 ? '#9A6B3F' : idx === 1 ? '#C59B6D' : '#6E685F',
      })),
    [suite.sourceDistribution]
  );

  const tierBars = useMemo(
    () =>
      suite.tierDistribution.map((item) => ({
        key: item.tier,
        label: `${item.tier} (${item.discountPercent}%)`,
        sublabel: `${item.pct.toFixed(1)}% dari pelanggan B2B resmi`,
        value: item.count,
        formattedValue: `${item.count} PT`,
        color:
          item.tier === 'Gold'
            ? '#B58432'
            : item.tier === 'Silver'
            ? '#7D8490'
            : item.tier === 'Copper'
            ? '#B86E43'
            : '#8E887E',
      })),
    [suite.tierDistribution]
  );

  const handleSubmitSurvey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!survCompanyId) {
      onShowToast('Pilih perusahaan pelanggan terlebih dahulu.');
      return;
    }
    try {
      const res = await apiClient.recordCustomerSurvey({
        companyId: survCompanyId,
        csatScore: survCsat,
        npsScore: survCsat >= 4 ? 9 : survCsat === 3 ? 7 : 4,
        cesScore: survCsat,
        comment: survComment.trim(),
      });
      onDbUpdated(res.db);
      setSurvComment('');
      setShowSurveyDrawer(false);
      onShowToast('Skor survei kepuasan (CSAT) berhasil disimpan.');
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : 'Gagal menyimpan survei.');
    }
  };

  const renderDistinctKpiTable = (kpiKey: string) => {
    switch (kpiKey) {
      case 'new_customers': {
        const rows = suite.kpiTables.newCustomersRows;
        return (
          <GlinCard key="tbl-new_customers" variant="matte" t={t} className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold flex items-center gap-1.5">
                  <Table2 className={`w-3.5 h-3.5 ${t.primary}`} />
                  Tabel KPI 1: Daftar Pelanggan Baru B2B
                </h4>
                <p className={`text-[10.5px] ${t.textSec}`}>
                  Perusahaan B2B resmi yang disetujui dalam periode {suite.periodLabel}
                </p>
              </div>
              <span className={`text-[11px] font-mono tabular-nums ${t.textSec}`}>
                {rows.length} PT baru
              </span>
            </div>
            {rows.length === 0 ? (
              <p className={`text-xs py-4 text-center ${t.textSec}`}>
                Belum ada pelanggan baru B2B pada periode ini.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`border-b ${t.border} text-[10.5px] ${t.textSec}`}>
                      <th className="py-2 pr-3 font-bold">Nama PT / Perusahaan</th>
                      <th className="py-2 px-2 font-bold">Wilayah</th>
                      <th className="py-2 px-2 font-bold">Sumber Customer</th>
                      <th className="py-2 px-2 font-bold">Tanggal Disetujui</th>
                      <th className="py-2 px-2 font-bold">PIC Tim</th>
                      <th className="py-2 pl-2 font-bold text-right">Estimasi Kontrak</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5 dark:divide-white/5">
                    {rows.map((r) => (
                      <tr key={r.companyId} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                        <td className="py-2 pr-3 font-bold">{r.ptName}</td>
                        <td className="py-2 px-2">{r.city}</td>
                        <td className="py-2 px-2">{r.customerSource}</td>
                        <td className="py-2 px-2 font-mono tabular-nums">{r.approvedDate}</td>
                        <td className="py-2 px-2 font-mono font-bold">{r.assignedStaff}</td>
                        <td className="py-2 pl-2 text-right font-mono tabular-nums font-semibold">
                          {formatIdr(r.estimatedValueIdr)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlinCard>
        );
      }

      case 'successful_orders': {
        const rows = suite.kpiTables.successfulOrdersRows;
        return (
          <GlinCard key="tbl-successful_orders" variant="matte" t={t} className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold flex items-center gap-1.5">
                  <Table2 className={`w-3.5 h-3.5 ${t.primary}`} />
                  Tabel KPI 2: Log Transaksi Berhasil (Volume Penjualan)
                </h4>
                <p className={`text-[10.5px] ${t.textSec}`}>
                  Transaksi berstatus Lunas, Termin, atau Termin B2B pada periode {suite.periodLabel}
                </p>
              </div>
              <span className={`text-[11px] font-mono tabular-nums ${t.textSec}`}>
                {rows.length} transaksi
              </span>
            </div>
            {rows.length === 0 ? (
              <p className={`text-xs py-4 text-center ${t.textSec}`}>
                Belum ada transaksi berhasil pada periode ini.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`border-b ${t.border} text-[10.5px] ${t.textSec}`}>
                      <th className="py-2 pr-3 font-bold">No. Transaksi</th>
                      <th className="py-2 px-2 font-bold">Perusahaan PT</th>
                      <th className="py-2 px-2 font-bold">Produk / Layanan</th>
                      <th className="py-2 px-2 font-bold text-right">Qty</th>
                      <th className="py-2 px-2 font-bold">Tanggal Order</th>
                      <th className="py-2 pl-2 font-bold text-right">Status Pembayaran</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5 dark:divide-white/5">
                    {rows.map((r, i) => (
                      <tr key={`${r.orderNumber}-${i}`} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                        <td className="py-2 pr-3 font-mono font-bold">{r.orderNumber}</td>
                        <td className="py-2 px-2 font-semibold">{r.ptName}</td>
                        <td className="py-2 px-2 max-w-[220px] truncate" title={r.productName}>
                          {r.productName}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">{r.qty}</td>
                        <td className="py-2 px-2 font-mono tabular-nums">{r.orderDate}</td>
                        <td className="py-2 pl-2 text-right font-semibold text-emerald-700 dark:text-emerald-400">
                          {r.paymentStatus}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlinCard>
        );
      }

      case 'total_net_revenue': {
        const rows = suite.kpiTables.netRevenueRows;
        return (
          <GlinCard key="tbl-total_net_revenue" variant="matte" t={t} className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold flex items-center gap-1.5">
                  <Table2 className={`w-3.5 h-3.5 ${t.primary}`} />
                  Tabel KPI 3: Rincian Pendapatan Bersih (Bruto, Diskon &amp; Neto)
                </h4>
                <p className={`text-[10.5px] ${t.textSec}`}>
                  Perhitungan Harga Produk − Diskon per transaksi pada periode {suite.periodLabel}
                </p>
              </div>
              <span className={`text-[11px] font-mono tabular-nums font-bold ${t.primary}`}>
                Total: {formatIdr(rows.reduce((s, r) => s + r.netAmountIdr, 0))}
              </span>
            </div>
            {rows.length === 0 ? (
              <p className={`text-xs py-4 text-center ${t.textSec}`}>
                Belum ada pendapatan bersih tercatat pada periode ini.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`border-b ${t.border} text-[10.5px] ${t.textSec}`}>
                      <th className="py-2 pr-3 font-bold">No. Transaksi</th>
                      <th className="py-2 px-2 font-bold">Perusahaan PT</th>
                      <th className="py-2 px-2 font-bold text-right">Nilai Bruto</th>
                      <th className="py-2 px-2 font-bold text-right">Diskon</th>
                      <th className="py-2 px-2 font-bold text-right">Potongan</th>
                      <th className="py-2 px-2 font-bold text-right">Pendapatan Bersih</th>
                      <th className="py-2 pl-2 font-bold text-right">PIC</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5 dark:divide-white/5">
                    {rows.map((r, i) => (
                      <tr key={`${r.orderNumber}-rev-${i}`} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                        <td className="py-2 pr-3 font-mono font-bold">{r.orderNumber}</td>
                        <td className="py-2 px-2 font-semibold">{r.ptName}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          {formatIdr(r.grossAmountIdr)}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          {r.discountPercent}%
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums text-amber-800 dark:text-amber-300">
                          -{formatIdr(r.discountAmountIdr)}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums font-extrabold">
                          {formatIdr(r.netAmountIdr)}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono font-bold">{r.createdBy}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlinCard>
        );
      }

      case 'repeat_order_rate': {
        const rows = suite.kpiTables.repeatOrderRows;
        return (
          <GlinCard key="tbl-repeat_order_rate" variant="matte" t={t} className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold flex items-center gap-1.5">
                  <Table2 className={`w-3.5 h-3.5 ${t.primary}`} />
                  Tabel KPI 4: Frekuensi Pembelian &amp; Repeat Order per Perusahaan
                </h4>
                <p className={`text-[10.5px] ${t.textSec}`}>
                  Klasifikasi pembeli berulang (&gt;1 transaksi) dibandingkan pembeli tunggal
                </p>
              </div>
              <span className={`text-[11px] font-mono tabular-nums ${t.textSec}`}>
                {rows.filter((r) => r.ordersCount > 1).length} / {rows.length} repeat buyer
              </span>
            </div>
            {rows.length === 0 ? (
              <p className={`text-xs py-4 text-center ${t.textSec}`}>
                Belum ada pelanggan pembeli pada periode ini.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`border-b ${t.border} text-[10.5px] ${t.textSec}`}>
                      <th className="py-2 pr-3 font-bold">Perusahaan PT</th>
                      <th className="py-2 px-2 font-bold">Tier Loyalitas</th>
                      <th className="py-2 px-2 font-bold text-right">Jumlah Transaksi</th>
                      <th className="py-2 px-2 font-bold">Kategori Order</th>
                      <th className="py-2 px-2 font-bold">Transaksi Terakhir</th>
                      <th className="py-2 pl-2 font-bold text-right">Total Belanja Bersih</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5 dark:divide-white/5">
                    {rows.map((r) => (
                      <tr key={r.companyId} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                        <td className="py-2 pr-3 font-bold">{r.ptName}</td>
                        <td className="py-2 px-2 font-semibold">{r.tier}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums font-bold">
                          {r.ordersCount}x
                        </td>
                        <td className="py-2 px-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              r.ordersCount > 1
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                : `${t.surfaceVar} ${t.textSec}`
                            }`}
                          >
                            {r.statusLabel}
                          </span>
                        </td>
                        <td className="py-2 px-2 font-mono tabular-nums">{r.lastOrderDate}</td>
                        <td className="py-2 pl-2 text-right font-mono tabular-nums font-semibold">
                          {formatIdr(r.totalNetIdr)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlinCard>
        );
      }

      case 'average_order_value': {
        const rows = suite.kpiTables.aovRows;
        return (
          <GlinCard key="tbl-average_order_value" variant="matte" t={t} className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold flex items-center gap-1.5">
                  <Table2 className={`w-3.5 h-3.5 ${t.primary}`} />
                  Tabel KPI 5: Distribusi Nilai Transaksi vs Rata-rata (AOV)
                </h4>
                <p className={`text-[10.5px] ${t.textSec}`}>
                  Benchmark AOV periode aktif: {formatIdr(rows[0]?.benchmarkAovIdr || 0)}
                </p>
              </div>
              <span className={`text-[11px] font-mono tabular-nums ${t.textSec}`}>
                {rows.length} transaksi
              </span>
            </div>
            {rows.length === 0 ? (
              <p className={`text-xs py-4 text-center ${t.textSec}`}>
                Belum ada transaksi untuk dihitung nilai rata-ratanya.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`border-b ${t.border} text-[10.5px] ${t.textSec}`}>
                      <th className="py-2 pr-3 font-bold">No. Transaksi</th>
                      <th className="py-2 px-2 font-bold">Perusahaan PT</th>
                      <th className="py-2 px-2 font-bold text-right">Nilai Bersih</th>
                      <th className="py-2 px-2 font-bold text-right">Benchmark AOV</th>
                      <th className="py-2 px-2 font-bold text-right">Selisih vs AOV</th>
                      <th className="py-2 pl-2 font-bold text-right">Klasifikasi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5 dark:divide-white/5">
                    {rows.map((r, i) => (
                      <tr key={`${r.orderNumber}-aov-${i}`} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                        <td className="py-2 pr-3 font-mono font-bold">{r.orderNumber}</td>
                        <td className="py-2 px-2 font-semibold">{r.ptName}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums font-bold">
                          {formatIdr(r.netAmountIdr)}
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">
                          {formatIdr(r.benchmarkAovIdr)}
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-mono tabular-nums font-semibold ${
                            r.varianceIdr >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-amber-800 dark:text-amber-300'
                          }`}
                        >
                          {r.varianceIdr >= 0 ? '+' : ''}
                          {formatIdr(r.varianceIdr)}
                        </td>
                        <td className="py-2 pl-2 text-right">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              r.varianceIdr > 0
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                : `${t.surfaceVar} ${t.textSec}`
                            }`}
                          >
                            {r.categoryLabel}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlinCard>
        );
      }

      case 'csat':
      default: {
        const rows = suite.kpiTables.csatRows;
        return (
          <GlinCard key="tbl-csat" variant="matte" t={t} className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-extrabold flex items-center gap-1.5">
                  <Table2 className={`w-3.5 h-3.5 ${t.primary}`} />
                  Tabel KPI 6: Rekap Survei Kepuasan Pelanggan (CSAT / NPS / CES)
                </h4>
                <p className={`text-[10.5px] ${t.textSec}`}>
                  Respons survei pelanggan dalam periode {suite.periodLabel}
                </p>
              </div>
              <span className={`text-[11px] font-mono tabular-nums ${t.textSec}`}>
                {rows.length} respons
              </span>
            </div>
            {rows.length === 0 ? (
              <p className={`text-xs py-4 text-center ${t.textSec}`}>
                Belum ada respons survei kepuasan pada periode ini.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className={`border-b ${t.border} text-[10.5px] ${t.textSec}`}>
                      <th className="py-2 pr-3 font-bold">Responden / Perusahaan</th>
                      <th className="py-2 px-2 font-bold">Tanggal Survei</th>
                      <th className="py-2 px-2 font-bold text-right">CSAT (1–5)</th>
                      <th className="py-2 px-2 font-bold text-right">NPS (0–10)</th>
                      <th className="py-2 px-2 font-bold text-right">CES (1–5)</th>
                      <th className="py-2 pl-2 font-bold">Ulasan Pelanggan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/5 dark:divide-white/5">
                    {rows.map((r) => (
                      <tr key={r.id} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                        <td className="py-2 pr-3 font-bold">{r.ptName}</td>
                        <td className="py-2 px-2 font-mono tabular-nums">{r.surveyDate}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums font-extrabold">
                          {r.csatScore} / 5
                        </td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">{r.npsScore}</td>
                        <td className="py-2 px-2 text-right font-mono tabular-nums">{r.cesScore} / 5</td>
                        <td className="py-2 pl-2 max-w-[260px] truncate" title={r.comment}>
                          {r.comment}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </GlinCard>
        );
      }
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Filters */}
      <GlinCard variant="matte" t={t} className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-extrabold">Dashboard 6 KPI Utama CRM</h2>
            <p className={`text-[11px] ${t.textSec}`}>
              Periode: <strong>{suite.periodLabel}</strong> · Segmen:{' '}
              <strong>{suite.segmentLabel}</strong> · Pelanggan B2B Resmi:{' '}
              <strong className="font-mono">{suite.activeCustomersCount} PT</strong> · Pendapatan Bersih:{' '}
              <strong className="font-mono">{formatIdr(suite.realizedRevenueIdr)}</strong>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { k: 'all', l: 'Semua Periode' },
                { k: '30d', l: '30 Hari' },
                { k: '90d', l: '90 Hari' },
                { k: '1y', l: '1 Tahun' },
                { k: 'custom', l: 'Kustom' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.k}
                type="button"
                onClick={() => setPeriod(opt.k)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border whitespace-nowrap ${
                  period === opt.k
                    ? 'bg-[#9A6B3F] text-[#FAF8F4] border-[#9A6B3F]'
                    : `${t.border} ${t.surfaceVar}`
                }`}
              >
                {opt.l}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={segment}
              onChange={(e) =>
                setSegment(e.target.value as 'ALL' | LoyaltyTier | CustomerSource)
              }
              aria-label="Filter Segmen KPI"
              className={`px-3 py-1.5 rounded-xl border ${t.border} ${t.inputBg}`}
            >
              <option value="ALL">Semua Segmen &amp; Sumber</option>
              <optgroup label="Tingkat Loyalitas B2B">
                <option value="Gold">Tier Gold (Diskon 15%)</option>
                <option value="Silver">Tier Silver (Diskon 7%)</option>
                <option value="Copper">Tier Copper (Diskon 3%)</option>
                <option value="Reguler">Tier Reguler (Diskon 0%)</option>
              </optgroup>
              <optgroup label="Sumber Customer">
                {CUSTOMER_SOURCES.map((src) => (
                  <option key={src} value={src}>
                    Sumber: {src}
                  </option>
                ))}
              </optgroup>
            </select>

            {period === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className={`px-2.5 py-1.5 rounded-lg border ${t.border} ${t.inputBg} font-mono`}
                />
                <span className={t.textSec}>s/d</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className={`px-2.5 py-1.5 rounded-lg border ${t.border} ${t.inputBg} font-mono`}
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAllSixTables((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 ${
                showAllSixTables
                  ? 'bg-[#9A6B3F] text-[#FAF8F4] border-[#9A6B3F]'
                  : `${t.border} ${t.surfaceVar}`
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              {showAllSixTables ? 'Tampilkan 1 Tabel Aktif' : 'Tampilkan Semua 6 Tabel KPI'}
            </button>
            <button
              type="button"
              onClick={() => setShowSurveyDrawer((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold inline-flex items-center gap-1 ${
                showSurveyDrawer
                  ? 'bg-[#9A6B3F] text-[#FAF8F4] border-[#9A6B3F]'
                  : `${t.border} ${t.surfaceVar}`
              }`}
            >
              <Smile className="w-3.5 h-3.5" />
              Input Survei CSAT
            </button>
          </div>
        </div>

        {showSurveyDrawer && (
          <form onSubmit={handleSubmitSurvey} className={`p-3 rounded-xl border ${t.border} ${t.surfaceVar} space-y-2.5 text-xs`}>
            <p className="font-extrabold">Input Survei Kepuasan Pelanggan (CSAT 1–5)</p>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <select
                value={survCompanyId}
                onChange={(e) => setSurvCompanyId(Number(e.target.value))}
                className={`sm:col-span-2 px-2.5 py-1.5 rounded-lg border ${t.border} ${t.inputBg}`}
              >
                {activeCompanies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.ptName}
                  </option>
                ))}
              </select>
              <label className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg border border-black/10 dark:border-white/10">
                <span>Skor CSAT (1-5)</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={survCsat}
                  onChange={(e) => setSurvCsat(Math.min(5, Math.max(1, Number(e.target.value) || 1)))}
                  className={`w-14 px-2 py-1 rounded border ${t.border} ${t.inputBg} font-mono text-center`}
                />
              </label>
              <button type="submit" className="py-1.5 px-3 rounded-lg bg-[#9A6B3F] text-[#FAF8F4] font-bold">
                Simpan CSAT
              </button>
            </div>
            <input
              value={survComment}
              onChange={(e) => setSurvComment(e.target.value)}
              placeholder="Catatan komentar pelanggan (opsional)"
              className={`w-full px-2.5 py-1.5 rounded-lg border ${t.border} ${t.inputBg}`}
            />
          </form>
        )}
      </GlinCard>

      {/* Strictly 6 Main CRM KPIs */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-extrabold uppercase tracking-wider">
            6 KPI Utama CRM (Rumus Sederhana &amp; Tabel Berbeda per KPI)
          </h3>
          <span className={`text-[10.5px] ${t.textSec}`}>
            Klik kartu KPI untuk melihat rumus &amp; tabel datanya
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {suite.mainKpis.map((kpi) => {
            const isSel = inspectedMetric?.key === kpi.key;
            return (
              <button
                key={kpi.key}
                type="button"
                onClick={() => setSelectedMetricKey(kpi.key)}
                className={`text-left p-4 rounded-2xl border transition-all space-y-1.5 ${
                  isSel
                    ? 'border-[#9A6B3F] bg-[#9A6B3F]/10 shadow-sm'
                    : `${t.border} ${t.surface} hover:border-[#9A6B3F]/60`
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className={`text-[11px] font-bold ${t.primary}`}>{kpi.label}</span>
                  <Info className={`w-3.5 h-3.5 shrink-0 ${t.textSec}`} />
                </div>
                <p className="text-lg font-extrabold font-mono tabular-nums">
                  {kpi.displayValue}
                </p>
                <p className={`text-[10.5px] leading-snug ${t.textSec}`}>
                  {kpi.formula}
                </p>
                <div className="flex items-center justify-between gap-1 pt-1 border-t border-black/5 dark:border-white/5 text-[10px]">
                  <span className={t.textSec}>Sampel: n = {kpi.sampleSize}</span>
                  <span className="font-mono truncate">{kpi.deltaLabel}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Formula & Calculation Detail Card */}
      {inspectedMetric && (
        <GlinCard variant="matte" t={t} className="p-4 space-y-1.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-extrabold">
              Detail Perhitungan: {inspectedMetric.label} ({inspectedMetric.displayValue})
            </span>
            <span className={`font-mono text-[10.5px] ${t.primary}`}>
              {inspectedMetric.category} · n = {inspectedMetric.sampleSize}
            </span>
          </div>
          <p className={`text-[11px] ${t.textSec}`}>
            <strong>Rumus Sederhana:</strong> {inspectedMetric.formula}
          </p>
          <p className={`text-[11px] ${t.textSec}`}>
            <strong>Perhitungan Aktual:</strong> {inspectedMetric.calculationDetail}
          </p>
          <p className={`text-[11px] ${t.textSec}`}>
            <strong>Sumber Data &amp; Periode:</strong> {inspectedMetric.dataSource} ·{' '}
            {inspectedMetric.periodLabel}
          </p>
          {inspectedMetric.limitationNote && (
            <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
              Catatan: {inspectedMetric.limitationNote}
            </p>
          )}
        </GlinCard>
      )}

      {/* Distinct KPI Table(s) */}
      {showAllSixTables ? (
        <div className="space-y-4">
          {suite.mainKpis.map((kpi) => renderDistinctKpiTable(kpi.key))}
        </div>
      ) : (
        inspectedMetric && renderDistinctKpiTable(inspectedMetric.key)
      )}

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <GlinCard variant="matte" t={t} className="lg:col-span-6 p-4 space-y-3">
          <h3 className="text-xs font-extrabold flex items-center gap-1.5">
            <BarChart3 className={`w-4 h-4 ${t.primary}`} />
            Tren Transaksi Berhasil &amp; Pelanggan Baru B2B
          </h3>
          <TremorLineChart
            t={t}
            data={trendLineData}
            selectedIndex={selectedChartIdx}
            onSelectPoint={(idx) => setSelectedChartIdx((prev) => (prev === idx ? null : idx))}
            primaryLabel="Transaksi Berhasil"
            secondaryLabel="Pelanggan Baru B2B"
            secondaryDashed
          />
        </GlinCard>

        <GlinCard variant="matte" t={t} className="lg:col-span-6 p-4 space-y-3">
          <h3 className="text-xs font-extrabold">Total Pendapatan Bersih per Sub-Periode</h3>
          <TremorBarChart
            t={t}
            data={revenueBarData}
            selectedIndex={selectedChartIdx}
            onSelectBar={(idx) => setSelectedChartIdx((prev) => (prev === idx ? null : idx))}
            primaryLabel="Pendapatan Bersih (IDR)"
          />
        </GlinCard>
      </div>

      {/* Tier Distribution + Source Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <GlinCard variant="matte" t={t} className="lg:col-span-6 p-4 space-y-3">
          <h3 className="text-xs font-extrabold">Sebaran Tingkatan Loyalitas B2B</h3>
          <BreakdownProgressBars
            t={t}
            items={tierBars}
            emptyMessage="Belum ada pelanggan B2B resmi."
          />
        </GlinCard>

        <GlinCard variant="matte" t={t} className="lg:col-span-6 p-4 space-y-3">
          <h3 className="text-xs font-extrabold">Pelanggan &amp; Pendapatan per Sumber</h3>
          <BreakdownProgressBars
            t={t}
            items={sourceBars}
            emptyMessage="Belum ada sumber customer yang tercatat."
          />
        </GlinCard>
      </div>
    </div>
  );
}
