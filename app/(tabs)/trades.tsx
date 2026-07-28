import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  RefreshControl,
  ActivityIndicator,
  Animated,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { COLORS } from "@/constants/Colors";
import { apiGet } from "@/utils/api";
import { TrendingUp, TrendingDown, Clock, ChevronRight } from "lucide-react-native";

// ─── Types ───────────────────────────────────────────────────────────────────

interface Trade {
  id: string;
  instrument: string;
  direction: "LONG" | "SHORT";
  entryPrice: number;
  exitPrice?: number;
  currentPrice?: number;
  pl: number;
  plPercent: number;
  status: "open" | "closed" | "cancelled";
  openedAt: string;
  closedAt?: string;
  units: number;
}

interface TradeApiRow {
  id?: string;
  instrument?: string;
  direction?: string;
  entry_price?: number | string;
  current_price?: number | string | null;
  exit_price?: number | string | null;
  pnl?: number | string | null;
  status?: string;
  opened_at?: string;
  closed_at?: string | null;
  units?: number | string;
}

type FilterStatus = "all" | "open" | "closed" | "cancelled";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatPrice(val: number): string {
  const price = Number(val);
  return Number.isFinite(price) ? price.toFixed(5) : "--";
}

function formatPL(val: number): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return "--";
  const prefix = n >= 0 ? "+" : "";
  return `${prefix}${n.toFixed(2)}`;
}

function formatRelativeTime(dateStr: string): string {
  const now = Date.now();
  const then = new Date(dateStr).getTime();
  if (!Number.isFinite(then)) return "--";
  const diff = Math.floor((now - then) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function formatDuration(openedAt: string, closedAt?: string): string {
  const start = new Date(openedAt).getTime();
  const end = closedAt ? new Date(closedAt).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "--";
  const diff = Math.floor((end - start) / 1000);
  if (diff < 60) return `${diff}s`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ${Math.floor((diff % 3600) / 60)}m`;
  return `${Math.floor(diff / 86400)}d`;
}

function normalizeTrade(row: TradeApiRow): Trade | null {
  const id = String(row?.id ?? "");
  const instrument = String(row?.instrument ?? "");
  if (!id || !instrument) return null;

  const entryPrice = Number(row.entry_price ?? 0);
  const units = Number(row.units ?? 0);
  const pl = Number(row.pnl ?? 0);
  const currentPrice = row.current_price == null ? undefined : Number(row.current_price);
  const exitPrice = row.exit_price == null ? undefined : Number(row.exit_price);
  const notional = Math.abs(entryPrice * units);

  return {
    id,
    instrument,
    direction: String(row.direction ?? "").toUpperCase() === "LONG" ? "LONG" : "SHORT",
    entryPrice: Number.isFinite(entryPrice) ? entryPrice : 0,
    currentPrice: Number.isFinite(currentPrice) ? currentPrice : undefined,
    exitPrice: Number.isFinite(exitPrice) ? exitPrice : undefined,
    pl: Number.isFinite(pl) ? pl : 0,
    plPercent: notional > 0 && Number.isFinite(pl) ? (pl / notional) * 100 : 0,
    status: ["open", "closed", "cancelled"].includes(String(row.status))
      ? (row.status as Trade["status"])
      : "open",
    openedAt: row.opened_at ?? "",
    closedAt: row.closed_at ?? undefined,
    units: Number.isFinite(units) ? units : 0,
  };
}

// ─── Skeleton ────────────────────────────────────────────────────────────────

function SkeletonBox({ height, style }: { height: number; style?: any }) {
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
      style={[{ height, borderRadius: 12, backgroundColor: COLORS.surface2, opacity: anim }, style]}
    />
  );
}

// ─── Trade Row ───────────────────────────────────────────────────────────────

function TradeRow({ trade, index }: { trade: Trade; index: number }) {
  const router = useRouter();
  const slideAnim = useRef(new Animated.Value(30)).current;
  const opacityAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 300,
        delay: index * 50,
        useNativeDriver: true,
      }),
      Animated.timing(opacityAnim, {
        toValue: 1,
        duration: 300,
        delay: index * 50,
        useNativeDriver: true,
      }),
    ]).start();
  }, []);

  const isLong = trade.direction === "LONG";
  const plPositive = trade.pl >= 0;
  const plDisplay = formatPL(trade.pl);
  const plPercentDisplay = `${trade.pl >= 0 ? "+" : ""}${trade.plPercent.toFixed(2)}%`;
  const entryDisplay = formatPrice(trade.entryPrice);
  const exitDisplay = trade.exitPrice ? formatPrice(trade.exitPrice) : "LIVE";
  const openedDisplay = formatRelativeTime(trade.openedAt);
  const durationDisplay = formatDuration(trade.openedAt, trade.closedAt);
  const instrumentDisplay = trade.instrument.replace("_", "/");

  return (
    <Animated.View style={{ transform: [{ translateY: slideAnim }], opacity: opacityAnim }}>
      <TouchableOpacity
        style={styles.tradeRow}
        onPress={() => {
          console.log(`[Action] Tapped trade: ${trade.id}`);
          router.push(`/trade/${trade.id}`);
        }}
        activeOpacity={0.75}
      >
        <View style={styles.tradeRowLeft}>
          <Text style={styles.tradeInstrument}>{instrumentDisplay}</Text>
          <View style={[styles.dirBadge, { backgroundColor: isLong ? "rgba(0,212,170,0.12)" : "rgba(255,71,87,0.12)" }]}> 
            <Text style={[styles.dirText, { color: isLong ? COLORS.long : COLORS.short }]}> 
              {trade.direction}
            </Text>
          </View>
          <View style={styles.timeRow}>
            <Clock size={10} color={COLORS.textSecondary} />
            <Text style={styles.timeText}>{openedDisplay}</Text>
            <Text style={styles.durationText}>· {durationDisplay}</Text>
          </View>
        </View>
        <View style={styles.tradeRowCenter}>
          <Text style={styles.priceLabel}>Entry</Text>
          <Text style={styles.priceValue}>{entryDisplay}</Text>
          <Text style={styles.arrowText}>→</Text>
          <Text style={[styles.priceValue, trade.status === "open" && { color: COLORS.primary }]}>
            {exitDisplay}
          </Text>
        </View>
        <View style={styles.tradeRowRight}>
          <Text style={[styles.plValue, { color: plPositive ? COLORS.success : COLORS.danger }]}>
            {plDisplay}
          </Text>
          <Text style={[styles.plPercent, { color: plPositive ? COLORS.success : COLORS.danger }]}>
            {plPercentDisplay}
          </Text>
          <ChevronRight size={14} color={COLORS.textSecondary} />
        </View>
      </TouchableOpacity>
    </Animated.View>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

const FILTERS: { label: string; value: FilterStatus }[] = [
  { label: "ALL", value: "all" },
  { label: "OPEN", value: "open" },
  { label: "CLOSED", value: "closed" },
  { label: "CANCELLED", value: "cancelled" },
];

export default function TradesScreen() {
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState<FilterStatus>("all");
  const [trades, setTrades] = useState<Trade[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const LIMIT = 20;

  const fetchTrades = useCallback(async (reset = false) => {
    const currentOffset = reset ? 0 : offset;
    const statusParam = filter === "all" ? "" : `&status=${filter}`;
    const endpoint = `/api/trades?limit=${LIMIT}&offset=${currentOffset}${statusParam}`;
    console.log(`[API] GET ${endpoint}`);
    try {
      const resp = await apiGet<{ trades: TradeApiRow[]; total: number } | TradeApiRow[]>(endpoint);
      const rawList = Array.isArray(resp) ? resp : (resp?.trades ?? []);
      const list = rawList.map(normalizeTrade).filter((trade): trade is Trade => trade !== null);
      if (reset) {
        setTrades(list);
        setOffset(LIMIT);
      } else {
        setTrades((prev) => [...prev, ...list]);
        setOffset(currentOffset + LIMIT);
      }
      setHasMore(list.length === LIMIT);
    } catch (e) {
      console.error("[API] Failed to fetch trades:", e);
    } finally {
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
    }
  }, [filter, offset]);

  useEffect(() => {
    setLoading(true);
    setOffset(0);
    setHasMore(true);
    fetchTrades(true);
  }, [filter]);

  const handleRefresh = () => {
    console.log("[Action] Pull to refresh trades");
    setRefreshing(true);
    fetchTrades(true);
  };

  const handleLoadMore = () => {
    if (loadingMore || !hasMore) return;
    console.log("[Action] Load more trades");
    setLoadingMore(true);
    fetchTrades(false);
  };

  const handleFilterChange = (f: FilterStatus) => {
    console.log(`[Action] Filter trades: ${f}`);
    setFilter(f);
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Trade History</Text>
      </View>

      {/* Filter Tabs */}
      <View style={styles.filterRow}>
        {FILTERS.map((f) => (
          <TouchableOpacity
            key={f.value}
            style={[styles.filterPill, filter === f.value && styles.filterPillActive]}
            onPress={() => handleFilterChange(f.value)}
            activeOpacity={0.7}
          >
            <Text style={[styles.filterText, filter === f.value && styles.filterTextActive]}>
              {f.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* List */}
      {loading ? (
        <View style={{ gap: 8, padding: 16 }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <SkeletonBox key={i} height={80} />
          ))}
        </View>
      ) : (
        <FlatList
          data={trades}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => <TradeRow trade={item} index={index} />}
          contentContainerStyle={{ padding: 16, gap: 8, paddingBottom: 100 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={COLORS.primary}
              colors={[COLORS.primary]}
            />
          }
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.3}
          ListFooterComponent={
            loadingMore ? (
              <ActivityIndicator color={COLORS.primary} style={{ marginVertical: 16 }} />
            ) : null
          }
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <TrendingUp size={48} color={COLORS.primary} strokeWidth={1.5} />
              <Text style={styles.emptyTitle}>No Trades Found</Text>
              <Text style={styles.emptySubtitle}>
                {filter === "all" ? "Start the engine to begin trading" : `No ${filter} trades yet`}
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerTitle: {
    fontSize: 28,
    fontWeight: "800",
    color: COLORS.text,
    letterSpacing: -0.5,
  },
  filterRow: {
    flexDirection: "row",
    paddingHorizontal: 16,
    gap: 8,
    marginBottom: 8,
  },
  filterPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  filterPillActive: {
    backgroundColor: "rgba(0,212,170,0.15)",
    borderColor: COLORS.primary,
  },
  filterText: {
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.textSecondary,
    letterSpacing: 0.5,
  },
  filterTextActive: {
    color: COLORS.primary,
  },
  tradeRow: {
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 14,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 8,
  },
  tradeRowLeft: {
    flex: 1.2,
    gap: 5,
  },
  tradeInstrument: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.text,
  },
  dirBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
  },
  dirText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  timeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  timeText: {
    fontSize: 10,
    color: COLORS.textSecondary,
  },
  durationText: {
    fontSize: 10,
    color: COLORS.textSecondary,
  },
  tradeRowCenter: {
    flex: 1.2,
    alignItems: "center",
    gap: 2,
  },
  priceLabel: {
    fontSize: 9,
    color: COLORS.textSecondary,
    fontWeight: "600",
    letterSpacing: 0.5,
  },
  priceValue: {
    fontSize: 11,
    fontWeight: "600",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  arrowText: {
    fontSize: 10,
    color: COLORS.textSecondary,
  },
  tradeRowRight: {
    flex: 0.9,
    alignItems: "flex-end",
    gap: 3,
  },
  plValue: {
    fontSize: 15,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  plPercent: {
    fontSize: 11,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  emptyState: {
    alignItems: "center",
    paddingVertical: 60,
    gap: 12,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: COLORS.text,
  },
  emptySubtitle: {
    fontSize: 14,
    color: COLORS.textSecondary,
    textAlign: "center",
  },
});
