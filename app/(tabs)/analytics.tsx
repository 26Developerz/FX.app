import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  Animated,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { COLORS } from "@/constants/Colors";
import { apiGet } from "@/utils/api";
import { BarChart2, TrendingUp, Award, Activity } from "lucide-react-native";

// ─── Types ───────────────────────────────────────────────────────────────────

interface AnalyticsSummary {
  totalPL: number;
  winRate: number;
  totalTrades: number;
  bestTrade: number;
}

interface InstrumentStat {
  instrument: string;
  tradeCount: number;
  winRate: number;
  totalPL: number;
}

interface RecentTrade {
  id: string;
  pl: number;
  instrument: string;
}

interface TradeApiRow {
  id?: string;
  instrument?: string;
  status?: string;
  pnl?: number | string | null;
}

interface TradeListResponse {
  trades?: TradeApiRow[];
  total?: number;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatPL(val: number): string {
  const n = Number(val);
  const prefix = n >= 0 ? "+" : "";
  return `${prefix}${n.toFixed(2)}`;
}

function getTradePL(trade: TradeApiRow): number {
  const pnl = Number(trade.pnl ?? 0);
  return Number.isFinite(pnl) ? pnl : 0;
}

// ─── Skeleton ────────────────────────────────────────────────────────────────

function SkeletonBox({ width, height, style }: { width?: number | string; height: number; style?: any }) {
  const anim = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: 800, useNativeDriver: true }),
        Animated.timing(anim, { toValue: 0.4, duration: 800, useNativeDriver: true }),
      ])
    ).start();
  }, []);
  return (
    <Animated.View
      style={[{ width: width ?? "100%", height, borderRadius: 10, backgroundColor: COLORS.surface2, opacity: anim }, style]}
    />
  );
}

// ─── Stat Card ───────────────────────────────────────────────────────────────

function StatCard({ label, value, color, icon }: { label: string; value: string; color?: string; icon: React.ReactNode }) {
  return (
    <View style={styles.statCard}>
      <View style={styles.statCardIcon}>{icon}</View>
      <Text style={styles.statCardLabel}>{label}</Text>
      <Text style={[styles.statCardValue, color ? { color } : {}]}>{value}</Text>
    </View>
  );
}

// ─── P&L Bar ─────────────────────────────────────────────────────────────────

function PLBar({ pl, maxAbs }: { pl: number; maxAbs: number }) {
  const isPositive = pl >= 0;
  const widthPct = maxAbs > 0 ? Math.abs(pl) / maxAbs : 0;
  const barWidth = Math.max(widthPct * 100, 4);
  return (
    <View style={styles.plBarContainer}>
      <View
        style={[
          styles.plBar,
          {
            width: `${barWidth}%`,
            backgroundColor: isPositive ? COLORS.success : COLORS.danger,
            opacity: 0.8,
          },
        ]}
      />
    </View>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

export default function AnalyticsScreen() {
  const insets = useSafeAreaInsets();
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [instruments, setInstruments] = useState<InstrumentStat[]>([]);
  const [recentTrades, setRecentTrades] = useState<RecentTrade[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const fetchData = useCallback(async () => {
    console.log("[API] GET /api/trades (analytics)");
    try {
      const response = await apiGet<TradeListResponse>("/api/trades?limit=50");
      const tradesData = Array.isArray(response?.trades) ? response.trades : [];

      // Compute summary from trades
      const closed = tradesData.filter((trade) => trade.status === "closed");
      const wins = closed.filter((trade) => getTradePL(trade) > 0);
      const totalPL = closed.reduce((sum, trade) => sum + getTradePL(trade), 0);
      const winRate = closed.length > 0 ? (wins.length / closed.length) * 100 : 0;
      const bestTrade = closed.length > 0
        ? Math.max(...closed.map(getTradePL))
        : 0;

      setSummary({
        totalPL,
        winRate,
        totalTrades: Number.isFinite(Number(response.total))
          ? Number(response.total)
          : tradesData.length,
        bestTrade,
      });

      // Instrument breakdown
      const instrMap: Record<string, { count: number; wins: number; pl: number }> = {};
      closed.forEach((trade) => {
        const key = String(trade.instrument ?? "Unknown");
        if (!instrMap[key]) instrMap[key] = { count: 0, wins: 0, pl: 0 };
        instrMap[key].count++;
        instrMap[key].pl += getTradePL(trade);
        if (getTradePL(trade) > 0) instrMap[key].wins++;
      });
      const instrStats: InstrumentStat[] = Object.entries(instrMap).map(([instr, s]) => ({
        instrument: instr,
        tradeCount: s.count,
        winRate: s.count > 0 ? (s.wins / s.count) * 100 : 0,
        totalPL: s.pl,
      }));
      setInstruments(instrStats);

      // Recent 20 trades
      setRecentTrades(
        tradesData.slice(0, 20).map((trade) => ({
          id: String(trade.id ?? ""),
          pl: getTradePL(trade),
          instrument: String(trade.instrument ?? "Unknown"),
        }))
      );
    } catch (e) {
      console.error("[API] Failed to fetch analytics:", e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, []);

  const handleRefresh = () => {
    console.log("[Action] Pull to refresh analytics");
    setRefreshing(true);
    fetchData();
  };

  const totalPLDisplay = summary ? formatPL(summary.totalPL) : "+0.00";
  const totalPLPositive = summary ? summary.totalPL >= 0 : true;
  const winRateDisplay = summary ? `${Number(summary.winRate).toFixed(1)}%` : "0.0%";
  const totalTradesDisplay = summary ? String(summary.totalTrades) : "0";
  const bestTradeDisplay = summary ? formatPL(summary.bestTrade) : "+0.00";

  const maxAbsPL = recentTrades.length > 0 ? Math.max(...recentTrades.map((t) => Math.abs(t.pl))) : 1;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 16, paddingBottom: 100 }]}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={handleRefresh}
          tintColor={COLORS.primary}
          colors={[COLORS.primary]}
        />
      }
    >
      <Text style={styles.headerTitle}>Analytics</Text>

      {/* Stats Grid */}
      {loading ? (
        <View style={styles.statsGrid}>
          <SkeletonBox height={100} width="48%" />
          <SkeletonBox height={100} width="48%" />
          <SkeletonBox height={100} width="48%" />
          <SkeletonBox height={100} width="48%" />
        </View>
      ) : (
        <View style={styles.statsGrid}>
          <StatCard
            label="Total P&L"
            value={totalPLDisplay}
            color={totalPLPositive ? COLORS.success : COLORS.danger}
            icon={<TrendingUp size={18} color={COLORS.primary} />}
          />
          <StatCard
            label="Win Rate"
            value={winRateDisplay}
            color={COLORS.success}
            icon={<Activity size={18} color={COLORS.primary} />}
          />
          <StatCard
            label="Total Trades"
            value={totalTradesDisplay}
            icon={<BarChart2 size={18} color={COLORS.primary} />}
          />
          <StatCard
            label="Best Trade"
            value={bestTradeDisplay}
            color={COLORS.success}
            icon={<Award size={18} color={COLORS.primary} />}
          />
        </View>
      )}

      {/* Instrument Breakdown */}
      <View style={styles.sectionHeader}>
        <BarChart2 size={16} color={COLORS.primary} />
        <Text style={styles.sectionTitle}>Instrument Breakdown</Text>
      </View>
      <View style={styles.card}>
        {loading ? (
          <View style={{ gap: 12 }}>
            {[0, 1, 2, 3, 4].map((i) => <SkeletonBox key={i} height={48} />)}
          </View>
        ) : instruments.length === 0 ? (
          <Text style={styles.emptyText}>No instrument data yet</Text>
        ) : (
          instruments.map((instr) => {
            const plPositive = instr.totalPL >= 0;
            const instrDisplay = instr.instrument.replace("_", "/");
            const plDisplay = formatPL(instr.totalPL);
            const winRateDisplay2 = `${Number(instr.winRate).toFixed(1)}%`;
            const barWidth = Math.max((Math.abs(instr.totalPL) / (Math.max(...instruments.map((i) => Math.abs(i.totalPL))) || 1)) * 100, 4);
            return (
              <View key={instr.instrument} style={styles.instrRow}>
                <View style={styles.instrLeft}>
                  <Text style={styles.instrName}>{instrDisplay}</Text>
                  <Text style={styles.instrMeta}>{instr.tradeCount} trades · {winRateDisplay2} win</Text>
                </View>
                <View style={styles.instrRight}>
                  <Text style={[styles.instrPL, { color: plPositive ? COLORS.success : COLORS.danger }]}>
                    {plDisplay}
                  </Text>
                  <View style={styles.instrBarBg}>
                    <View
                      style={[
                        styles.instrBar,
                        {
                          width: `${barWidth}%`,
                          backgroundColor: plPositive ? COLORS.success : COLORS.danger,
                        },
                      ]}
                    />
                  </View>
                </View>
              </View>
            );
          })
        )}
      </View>

      {/* Recent Performance */}
      <View style={styles.sectionHeader}>
        <Activity size={16} color={COLORS.primary} />
        <Text style={styles.sectionTitle}>Recent Performance</Text>
        <Text style={styles.sectionSubtitle}>Last 20 trades</Text>
      </View>
      <View style={styles.card}>
        {loading ? (
          <SkeletonBox height={80} />
        ) : recentTrades.length === 0 ? (
          <View style={styles.emptyStateInCard}>
            <BarChart2 size={36} color={COLORS.primary} strokeWidth={1.5} />
            <Text style={styles.emptyTitle}>No trading data yet</Text>
            <Text style={styles.emptySubtitle}>Start the engine to begin</Text>
          </View>
        ) : (
          <View style={styles.plBarsContainer}>
            {recentTrades.map((t) => (
              <PLBar key={t.id} pl={t.pl} maxAbs={maxAbsPL} />
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    gap: 16,
    paddingHorizontal: 16,
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: "800",
    color: COLORS.text,
    letterSpacing: -0.5,
  },
  statsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  statCard: {
    flex: 1,
    minWidth: "45%",
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    gap: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  statCardIcon: {
    marginBottom: 2,
  },
  statCardLabel: {
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  statCardValue: {
    fontSize: 22,
    fontWeight: "800",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.text,
    flex: 1,
  },
  sectionSubtitle: {
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
  },
  instrRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  instrLeft: {
    flex: 1,
    gap: 3,
  },
  instrName: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.text,
  },
  instrMeta: {
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  instrRight: {
    flex: 1,
    alignItems: "flex-end",
    gap: 4,
  },
  instrPL: {
    fontSize: 14,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  instrBarBg: {
    width: "100%",
    height: 4,
    backgroundColor: COLORS.surface2,
    borderRadius: 2,
  },
  instrBar: {
    height: 4,
    borderRadius: 2,
  },
  plBarsContainer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 3,
    height: 80,
  },
  plBarContainer: {
    flex: 1,
    height: "100%",
    justifyContent: "flex-end",
  },
  plBar: {
    borderRadius: 3,
    minHeight: 4,
  },
  emptyText: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: "center",
    paddingVertical: 16,
  },
  emptyStateInCard: {
    alignItems: "center",
    paddingVertical: 24,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: COLORS.text,
  },
  emptySubtitle: {
    fontSize: 13,
    color: COLORS.textSecondary,
  },
});
