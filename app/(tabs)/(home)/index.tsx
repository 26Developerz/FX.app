import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Animated,
  RefreshControl,
  ActivityIndicator,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import { COLORS } from "@/constants/Colors";
import { apiGet, apiPost } from "@/utils/api";
import { useAuth } from "@/contexts/AuthContext";
import {
  Activity,
  TrendingUp,
  BarChart3,
  Zap,
  ZapOff,
  DollarSign,
  BarChart2,
  AlertCircle,
  RefreshCw,
  ChevronDown,
  ChevronRight,
} from "lucide-react-native";

// ─── Types ───────────────────────────────────────────────────────────────────

interface AccountData {
  balance: number;
  unrealizedPL: number;
  realizedPL: number;
  openTradeCount: number;
  marginUsed: number;
  marginAvailable: number;
}

interface PriceData {
  instrument: string;
  bid: number;
  ask: number;
  spread: number;
}

interface TradeData {
  id: string;
  instrument: string;
  direction: "LONG" | "SHORT";
  entryPrice: number;
  currentPL: number;
  trailingStop: number;
  units: number;
}

interface EngineStatus {
  running: boolean;
  totalTrades: number;
  winRate: number;
  totalPL: number;
}

interface PairInfo {
  instrument: string;
  display_name: string;
  asset_class?: "forex" | "cryptocurrency" | "unsupported";
  activity_score: number;
  spread_pips: number;
  combined_score: number;
  rank: number;
}

interface InstrumentsData {
  top_pairs: PairInfo[];
  scanned_count: number;
  selected_at: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

interface MarketStatus {
  open: boolean;
  label: string;
}

function getMarketStatus(): MarketStatus {
  return { open: true, label: "GLOBAL TRADING MODE" };
}

function formatBalance(val: number): string {
  return Number(val).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatPL(val: number): string {
  const n = Number(val);
  const prefix = n >= 0 ? "+" : "";
  return `${prefix}${n.toFixed(2)}`;
}

function formatPrice(val: number): string {
  return Number(val).toFixed(5);
}

function formatPips(val: number): string {
  return Number(val).toFixed(1);
}

function relativeTime(isoString: string): string {
  const diff = Math.floor((Date.now() - new Date(isoString).getTime()) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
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
      style={[
        { width: width ?? "100%", height, borderRadius: 8, backgroundColor: COLORS.surface2, opacity: anim },
        style,
      ]}
    />
  );
}

// ─── Pulsing Dot ─────────────────────────────────────────────────────────────

function PulsingDot({ active }: { active: boolean }) {
  const scale = useRef(new Animated.Value(1)).current;
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!active) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.parallel([
          Animated.timing(scale, { toValue: 1.6, duration: 700, useNativeDriver: true }),
          Animated.timing(opacity, { toValue: 0, duration: 700, useNativeDriver: true }),
        ]),
        Animated.parallel([
          Animated.timing(scale, { toValue: 1, duration: 0, useNativeDriver: true }),
          Animated.timing(opacity, { toValue: 1, duration: 0, useNativeDriver: true }),
        ]),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [active]);

  const color = active ? COLORS.success : COLORS.textSecondary;
  return (
    <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
      {active && (
        <Animated.View
          style={{
            position: "absolute",
            width: 14,
            height: 14,
            borderRadius: 7,
            backgroundColor: color,
            opacity,
            transform: [{ scale }],
          }}
        />
      )}
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
    </View>
  );
}

// ─── Price Card ──────────────────────────────────────────────────────────────

function PriceCard({ price, prevPrice }: { price: PriceData; prevPrice?: PriceData }) {
  const flashAnim = useRef(new Animated.Value(0)).current;
  const isUp = prevPrice ? price.bid > prevPrice.bid : false;
  const isDown = prevPrice ? price.bid < prevPrice.bid : false;

  useEffect(() => {
    if (!prevPrice) return;
    if (price.bid !== prevPrice.bid) {
      Animated.sequence([
        Animated.timing(flashAnim, { toValue: 1, duration: 150, useNativeDriver: false }),
        Animated.timing(flashAnim, { toValue: 0, duration: 400, useNativeDriver: false }),
      ]).start();
    }
  }, [price.bid]);

  const flashColor = flashAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["transparent", isUp ? "rgba(0,212,170,0.15)" : "rgba(255,71,87,0.15)"],
  });

  const bidDisplay = formatPrice(price.bid);
  const askDisplay = formatPrice(price.ask);
  const spreadDisplay = formatPips(price.spread);

  return (
    <Animated.View style={[styles.priceCard, { backgroundColor: flashColor }]}>
      <Text style={styles.priceInstrument}>{price.instrument.replace("_", "/")}</Text>
      <View style={styles.priceRow}>
        <View>
          <Text style={styles.priceLabel}>BID</Text>
          <Text style={[styles.priceValue, isDown && { color: COLORS.danger }]}>{bidDisplay}</Text>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Text style={styles.priceLabel}>ASK</Text>
          <Text style={[styles.priceValue, isUp && { color: COLORS.success }]}>{askDisplay}</Text>
        </View>
      </View>
      <Text style={styles.spreadText}>Spread: {spreadDisplay} pips</Text>
    </Animated.View>
  );
}

// ─── Trade Card ──────────────────────────────────────────────────────────────

function TradeCard({ trade }: { trade: TradeData }) {
  const isLong = trade.direction === "LONG";
  const plPositive = trade.currentPL >= 0;
  const plDisplay = formatPL(trade.currentPL);
  const entryDisplay = formatPrice(trade.entryPrice);

  return (
    <View style={styles.tradeCard}>
      <View style={styles.tradeLeft}>
        <Text style={styles.tradeInstrument}>{trade.instrument.replace("_", "/")}</Text>
        <View style={[styles.directionBadge, { backgroundColor: isLong ? "rgba(0,212,170,0.15)" : "rgba(255,71,87,0.15)" }]}> 
          <Text style={[styles.directionText, { color: isLong ? COLORS.long : COLORS.short }]}> 
            {trade.direction}
          </Text>
        </View>
      </View>
      <View style={styles.tradeCenter}>
        <Text style={styles.tradeEntryLabel}>Entry</Text>
        <Text style={styles.tradeEntry}>{entryDisplay}</Text>
      </View>
      <View style={styles.tradeRight}>
        <Text style={[styles.tradePL, { color: plPositive ? COLORS.success : COLORS.danger }]}>
          {plDisplay}
        </Text>
        <Text style={styles.tradeStop}>SL: {formatPips(trade.trailingStop)} pips</Text>
      </View>
    </View>
  );
}

// ─── Active Pairs Card ───────────────────────────────────────────────────────

function ActivePairsCard({
  instruments,
  loading,
  error,
  onRescan,
  onConnect,
}: {
  instruments: InstrumentsData | null;
  loading: boolean;
  error: string | null;
  onRescan: () => void;
  onConnect: () => void;
}) {
  const [isExpanded, setIsExpanded] = useState(false);
  const isNotConnected = error && (error.toLowerCase().includes("connect") || error.toLowerCase().includes("credential") || error.toLowerCase().includes("unauthorized") || error.toLowerCase().includes("401") || error.toLowerCase().includes("403"));

  const maxScore = instruments
    ? Math.max(...instruments.top_pairs.map((p) => p.activity_score), 1)
    : 1;

  const scanSubtitle = instruments
    ? `Scanned ${instruments.scanned_count} pairs · Last scan ${relativeTime(instruments.selected_at)}`
    : "";
  const instrumentCategories = instruments
    ? [
        {
          key: "forex",
          label: "Forex",
          pairs: instruments.top_pairs.filter(
            (pair) => !pair.asset_class || pair.asset_class === "forex"
          ),
        },
        {
          key: "cryptocurrency",
          label: "Cryptocurrency",
          pairs: instruments.top_pairs.filter(
            (pair) => pair.asset_class === "cryptocurrency"
          ),
        },
      ]
    : [];

  return (
    <View style={styles.card}>
      <View style={styles.cardHeaderRow}>
        <TouchableOpacity
          style={styles.activePairsToggle}
          onPress={() => setIsExpanded((expanded) => !expanded)}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={`${isExpanded ? "Collapse" : "Expand"} Active Pairs`}
          accessibilityState={{ expanded: isExpanded }}
        >
          <View style={styles.cardHeader}>
            <BarChart3 size={16} color={COLORS.primary} />
            <Text style={styles.cardTitle}>Active Pairs</Text>
          </View>
          {instruments && (
            <Text style={styles.activePairsCount}>{instruments.top_pairs.length}</Text>
          )}
          {isExpanded ? (
            <ChevronDown size={17} color={COLORS.textSecondary} />
          ) : (
            <ChevronRight size={17} color={COLORS.textSecondary} />
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.rescanBtn}
          onPress={() => {
            console.log("[Action] Rescan pairs pressed");
            onRescan();
          }}
          activeOpacity={0.7}
          disabled={loading}
          accessibilityRole="button"
          accessibilityLabel="Rescan OANDA instruments"
        >
          {loading ? (
            <ActivityIndicator size="small" color={COLORS.primary} style={{ width: 16, height: 16 }} />
          ) : (
            <RefreshCw size={15} color={COLORS.primary} />
          )}
        </TouchableOpacity>
      </View>

      {isExpanded && (
        <>
          {instruments && !loading && (
            <Text style={styles.scanSubtitle}>{scanSubtitle}</Text>
          )}

          {loading ? (
            <View style={{ gap: 10 }}>
              {[0, 1, 2, 3, 4].map((i) => (
                <View key={i} style={styles.pairSkeletonRow}>
                  <SkeletonBox width={22} height={22} style={{ borderRadius: 11 }} />
                  <SkeletonBox width={70} height={14} />
                  <SkeletonBox height={4} style={{ flex: 1, borderRadius: 2 }} />
                  <SkeletonBox width={40} height={14} />
                </View>
              ))}
            </View>
          ) : isNotConnected ? (
        <View style={styles.pairsEmptyState}>
          <AlertCircle size={28} color={COLORS.textSecondary} strokeWidth={1.5} />
          <Text style={styles.pairsEmptyTitle}>OANDA Not Connected</Text>
          <Text style={styles.pairsEmptySubtitle}>Connect OANDA to enable pair scanning</Text>
          <TouchableOpacity
            style={styles.connectBtn}
            onPress={() => {
              console.log("[Action] Connect OANDA from Active Pairs card");
              onConnect();
            }}
            activeOpacity={0.8}
          >
            <Text style={styles.connectBtnText}>Connect OANDA</Text>
          </TouchableOpacity>
        </View>
      ) : error ? (
        <View style={styles.pairsEmptyState}>
          <AlertCircle size={28} color={COLORS.danger} strokeWidth={1.5} />
          <Text style={[styles.pairsEmptyTitle, { color: COLORS.danger }]}>Scan Failed</Text>
          <Text style={styles.pairsEmptySubtitle}>{error}</Text>
          <TouchableOpacity
            style={[styles.connectBtn, { backgroundColor: "rgba(255,71,87,0.15)" }]}
            onPress={() => {
              console.log("[Action] Retry pair scan");
              onRescan();
            }}
            activeOpacity={0.8}
          >
            <Text style={[styles.connectBtnText, { color: COLORS.danger }]}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : instruments ? (
        <View style={styles.instrumentCategories}>
          {instrumentCategories.map((category) => (
            <View key={category.key} style={styles.instrumentCategory}>
              <View style={styles.instrumentCategoryHeader}>
                <Text style={styles.instrumentCategoryTitle}>{category.label}</Text>
                <Text style={styles.instrumentCategoryCount}>{category.pairs.length}</Text>
              </View>
              {category.pairs.length > 0 ? (
                <View style={styles.instrumentCategoryRows}>
                  {category.pairs.map((pair) => {
                    const barWidth = maxScore > 0 ? (pair.activity_score / maxScore) * 100 : 0;
                    const pairName = pair.display_name || pair.instrument.replace("_", "/");
                    const spreadText = `${Number(pair.spread_pips).toFixed(1)}p`;
                    const scoreText = Number(pair.combined_score).toFixed(1);
                    const rankLabel = `#${pair.rank}`;
                    return (
                      <View key={pair.instrument} style={styles.pairRow}>
                        <View style={styles.rankBadge}>
                          <Text style={styles.rankText}>{rankLabel}</Text>
                        </View>
                        <Text style={styles.pairName}>{pairName}</Text>
                        <View style={styles.scoreBarContainer}>
                          <View style={[styles.scoreBarFill, { width: `${barWidth}%` }]} />
                        </View>
                        <Text style={styles.spreadText2}>{spreadText}</Text>
                        <Text style={styles.combinedScore}>{scoreText}</Text>
                      </View>
                    );
                  })}
                </View>
              ) : (
                <Text style={styles.instrumentCategoryEmpty}>
                  No OANDA instruments available
                </Text>
              )}
            </View>
          ))}
        </View>
          ) : null}
        </>
      )}
    </View>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

export default function DashboardScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();

  const [account, setAccount] = useState<AccountData | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);

  const [prices, setPrices] = useState<PriceData[]>([]);
  const [prevPrices, setPrevPrices] = useState<PriceData[]>([]);
  const [pricesLoading, setPricesLoading] = useState(true);

  const [trades, setTrades] = useState<TradeData[]>([]);
  const [tradesLoading, setTradesLoading] = useState(true);

  const [engine, setEngine] = useState<EngineStatus>({ running: false, totalTrades: 0, winRate: 0, totalPL: 0 });
  const [engineLoading, setEngineLoading] = useState(false);

  const [instruments, setInstruments] = useState<InstrumentsData | null>(null);
  const [instrumentsLoading, setInstrumentsLoading] = useState(true);
  const [instrumentsError, setInstrumentsError] = useState<string | null>(null);

  const [oandaConnected, setOandaConnected] = useState<boolean | null>(null); // null = unknown

  const [refreshing, setRefreshing] = useState(false);
  const [marketStatus, setMarketStatus] = useState(getMarketStatus);

  const priceIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const statusIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const marketIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pricesRef = useRef<PriceData[]>([]);
  const hasMounted = useRef(false);

  const checkOandaCredentials = useCallback(async () => {
    console.log("[API] GET /api/oanda/credentials");
    try {
      const data = await apiGet<{ connected: boolean }>("/api/oanda/credentials");
      const connected = data?.connected ?? false;
      console.log("[API] OANDA credentials check:", connected);
      setOandaConnected(connected);
      return connected;
    } catch (e) {
      console.error("[API] Failed to check OANDA credentials:", e);
      setOandaConnected(false);
      return false;
    }
  }, []);

  const fetchAccount = useCallback(async () => {
    console.log("[API] GET /api/oanda/account");
    try {
      const data = await apiGet<any>("/api/oanda/account");
      setAccount({
        balance: Number(data?.balance ?? 0),
        unrealizedPL: Number(data?.unrealized_pnl ?? data?.unrealizedPL ?? 0),
        realizedPL: Number(data?.realized_pnl ?? data?.realizedPL ?? 0),
        openTradeCount: Number(data?.open_trade_count ?? data?.openTradeCount ?? 0),
        marginUsed: Number(data?.margin_used ?? data?.marginUsed ?? 0),
        marginAvailable: Number(data?.margin_available ?? data?.marginAvailable ?? 0),
      });
    } catch (e) {
      console.error("[API] Failed to fetch account:", e);
    } finally {
      setAccountLoading(false);
    }
  }, []);

  const fetchPrices = useCallback(async () => {
    console.log("[API] GET /api/oanda/prices");
    try {
      const data = await apiGet<{ prices: PriceData[] } | PriceData[]>("/api/oanda/prices");
      const nextPrices = Array.isArray(data) ? data : (data?.prices ?? []);
      setPrevPrices(pricesRef.current);
      pricesRef.current = nextPrices;
      setPrices(nextPrices);
    } catch (e) {
      console.error("[API] Failed to fetch prices:", e);
    } finally {
      setPricesLoading(false);
    }
  }, []);

  const fetchTrades = useCallback(async () => {
    console.log("[API] GET /api/trades?status=open");
    try {
      const data = await apiGet<{ trades: any[]; total: number } | any[]>("/api/trades?status=open&limit=50");
      const rawTrades = Array.isArray(data) ? data : (data?.trades ?? []);
      setTrades(rawTrades.map((trade) => ({
        id: String(trade.id),
        instrument: String(trade.instrument ?? ""),
        direction: String(trade.direction ?? "").toUpperCase() as "LONG" | "SHORT",
        entryPrice: Number(trade.entry_price ?? trade.entryPrice ?? 0),
        currentPL: Number(trade.pnl ?? trade.currentPL ?? 0),
        trailingStop: Number(trade.trailing_stop_distance ?? trade.trailingStop ?? 0),
        units: Number(trade.units ?? 0),
      })).filter((trade) => trade.id && trade.instrument));
    } catch (e) {
      console.error("[API] Failed to fetch trades:", e);
    } finally {
      setTradesLoading(false);
    }
  }, []);

  const fetchEngineStatus = useCallback(async () => {
    console.log("[API] GET /api/trading/status");
    try {
      const data = await apiGet<any>("/api/trading/status");
      setEngine({
        running: Boolean(data?.is_running ?? data?.running),
        totalTrades: Number(data?.total_trades ?? data?.totalTrades ?? 0),
        winRate: Number(data?.win_rate ?? data?.winRate ?? 0) *
          (Number(data?.win_rate ?? data?.winRate ?? 0) <= 1 ? 100 : 1),
        totalPL: Number(data?.total_pnl ?? data?.totalPL ?? 0),
      });
    } catch (e) {
      console.error("[API] Failed to fetch engine status:", e);
    }
  }, []);

  const fetchInstruments = useCallback(async () => {
    console.log("[API] GET /api/oanda/instruments");
    setInstrumentsError(null);
    setInstrumentsLoading(true);
    try {
      const data = await apiGet<InstrumentsData>("/api/oanda/instruments");
      setInstruments({
        top_pairs: Array.isArray(data?.top_pairs) ? data.top_pairs : [],
        scanned_count: Number(data?.scanned_count ?? 0),
        selected_at: data?.selected_at ?? new Date().toISOString(),
      });
    } catch (e: any) {
      console.error("[API] Failed to fetch instruments:", e);
      setInstrumentsError(e?.message || "Failed to scan pairs");
    } finally {
      setInstrumentsLoading(false);
    }
  }, []);

  const loadAll = useCallback(async () => {
    console.log("[Action] loadAll triggered");
    const connected = await checkOandaCredentials();
    if (!connected) {
      console.log("[Action] OANDA not connected — skipping OANDA API calls");
      setAccountLoading(false);
      setPricesLoading(false);
      setTradesLoading(false);
      setInstrumentsLoading(false);
      return;
    }
    await Promise.all([fetchAccount(), fetchPrices(), fetchTrades(), fetchEngineStatus(), fetchInstruments()]);
  }, [checkOandaCredentials, fetchAccount, fetchPrices, fetchTrades, fetchEngineStatus, fetchInstruments]);

  useEffect(() => {
    if (hasMounted.current) return;
    hasMounted.current = true;
    loadAll();

    priceIntervalRef.current = setInterval(() => {
      fetchPrices();
    }, 10000);
    marketIntervalRef.current = setInterval(() => {
      setMarketStatus(getMarketStatus());
    }, 60000);

    return () => {
      if (priceIntervalRef.current) clearInterval(priceIntervalRef.current);
      if (statusIntervalRef.current) clearInterval(statusIntervalRef.current);
      if (marketIntervalRef.current) clearInterval(marketIntervalRef.current);
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!hasMounted.current) return;
      setMarketStatus(getMarketStatus());
      loadAll();
    }, [loadAll])
  );

  useEffect(() => {
    if (statusIntervalRef.current) clearInterval(statusIntervalRef.current);
    if (engine.running) {
      statusIntervalRef.current = setInterval(() => {
        fetchEngineStatus();
        fetchAccount();
      }, 15000);
    }
    return () => {
      if (statusIntervalRef.current) clearInterval(statusIntervalRef.current);
    };
  }, [engine.running]);

  const handleRefresh = async () => {
    console.log("[Action] Pull to refresh dashboard");
    setRefreshing(true);
    await loadAll();
    setRefreshing(false);
  };

  const handleEngineToggle = async () => {
    const action = engine.running ? "stop" : "start";
    console.log(`[Action] Engine toggle: ${action}`);
    setEngineLoading(true);
    try {
      await apiPost(`/api/trading/${action}`, {});
      console.log(`[API] POST /api/trading/${action} success`);
      await fetchEngineStatus();
    } catch (e) {
      console.error(`[API] Failed to ${action} engine:`, e);
    } finally {
      setEngineLoading(false);
    }
  };

  const balanceDisplay = account ? formatBalance(account.balance) : "0.00";
  const unrealizedDisplay = account ? formatPL(account.unrealizedPL) : "+0.00";
  const realizedDisplay = account ? formatPL(account.realizedPL) : "+0.00";
  const marginUsedDisplay = account ? formatBalance(account.marginUsed) : "0.00";
  const marginAvailDisplay = account ? formatBalance(account.marginAvailable) : "0.00";
  const unrealizedPositive = account ? account.unrealizedPL >= 0 : true;
  const realizedPositive = account ? account.realizedPL >= 0 : true;
  const engineStatusLabel = engine.running ? "ENGINE: ACTIVE" : "ENGINE: PAUSED";
  const winRateDisplay = Number(engine.winRate).toFixed(1);
  const totalPLDisplay = formatPL(engine.totalPL);
  const totalPLPositive = engine.totalPL >= 0;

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
      {/* Header */}
      <View style={styles.header}>
        <View>
          <Text style={styles.appName}>AlgoEdge FX</Text>
          <View style={styles.engineStatusRow}>
            <PulsingDot active={engine.running} />
            <Text style={[styles.engineStatus, { color: engine.running ? COLORS.success : COLORS.textSecondary }]}>
              {engineStatusLabel}
            </Text>
          </View>
        </View>
        <View style={[styles.marketBadge, { backgroundColor: marketStatus.open ? "rgba(0,212,170,0.12)" : "rgba(139,156,200,0.12)" }]}> 
          <View style={[styles.marketDot, { backgroundColor: marketStatus.open ? COLORS.success : COLORS.textSecondary }]} />
          <Text style={[styles.marketText, { color: marketStatus.open ? COLORS.success : COLORS.textSecondary }]}> 
            {marketStatus.label}
          </Text>
        </View>
      </View>

      {/* Account Summary Card */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <DollarSign size={16} color={COLORS.primary} />
          <Text style={styles.cardTitle}>Account Summary</Text>
        </View>
        {accountLoading ? (
          <View style={{ gap: 10 }}>
            <SkeletonBox height={40} />
            <View style={{ flexDirection: "row", gap: 10 }}>
              <SkeletonBox height={28} width="48%" />
              <SkeletonBox height={28} width="48%" />
            </View>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <SkeletonBox height={28} width="48%" />
              <SkeletonBox height={28} width="48%" />
            </View>
          </View>
        ) : (
          <>
            <Text style={styles.balanceLabel}>Balance</Text>
            <Text style={styles.balanceValue} selectable>${balanceDisplay}</Text>
            <View style={styles.statsGrid}>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Unrealized P&L</Text>
                <Text style={[styles.statValue, { color: unrealizedPositive ? COLORS.success : COLORS.danger }]}>
                  {unrealizedDisplay}
                </Text>
              </View>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Realized P&L</Text>
                <Text style={[styles.statValue, { color: realizedPositive ? COLORS.success : COLORS.danger }]}>
                  {realizedDisplay}
                </Text>
              </View>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Open Trades</Text>
                <Text style={styles.statValue}>{account?.openTradeCount ?? 0}</Text>
              </View>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Margin Used</Text>
                <Text style={styles.statValue}>${marginUsedDisplay}</Text>
              </View>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Margin Avail.</Text>
                <Text style={styles.statValue}>${marginAvailDisplay}</Text>
              </View>
            </View>
          </>
        )}
      </View>

      {/* Engine Control Card */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Zap size={16} color={COLORS.primary} />
          <Text style={styles.cardTitle}>Trading Engine</Text>
        </View>
        <TouchableOpacity
          style={[
            styles.engineButton,
            { backgroundColor: engine.running ? COLORS.danger : COLORS.primary },
          ]}
          onPress={handleEngineToggle}
          disabled={engineLoading}
          activeOpacity={0.8}
        >
          {engineLoading ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : engine.running ? (
            <>
              <ZapOff size={20} color="#fff" />
              <Text style={styles.engineButtonText}>STOP ENGINE</Text>
            </>
          ) : (
            <>
              <Zap size={20} color="#fff" />
              <Text style={styles.engineButtonText}>START ENGINE</Text>
            </>
          )}
        </TouchableOpacity>
        <View style={styles.engineStats}>
          <View style={styles.engineStatItem}>
            <Text style={styles.engineStatLabel}>Total Trades</Text>
            <Text style={styles.engineStatValue}>{engine.totalTrades}</Text>
          </View>
          <View style={styles.engineStatItem}>
            <Text style={styles.engineStatLabel}>Win Rate</Text>
            <Text style={[styles.engineStatValue, { color: COLORS.success }]}>{winRateDisplay}%</Text>
          </View>
          <View style={styles.engineStatItem}>
            <Text style={styles.engineStatLabel}>Total P&L</Text>
            <Text style={[styles.engineStatValue, { color: totalPLPositive ? COLORS.success : COLORS.danger }]}>
              {totalPLDisplay}
            </Text>
          </View>
        </View>
      </View>

      {/* OANDA Not Connected Banner */}
      {oandaConnected === false && (
        <TouchableOpacity
          style={styles.connectBanner}
          onPress={() => {
            console.log("[Action] Connect OANDA banner tapped");
            router.push("/connect-oanda");
          }}
          activeOpacity={0.85}
        >
          <AlertCircle size={18} color="#F59E0B" />
          <View style={{ flex: 1 }}>
            <Text style={styles.connectBannerTitle}>OANDA Account Not Connected</Text>
            <Text style={styles.connectBannerSub}>Tap to connect your API key and start trading</Text>
          </View>
          <Text style={styles.connectBannerArrow}>→</Text>
        </TouchableOpacity>
      )}

      {/* Active Pairs */}
      <ActivePairsCard
        instruments={instruments}
        loading={instrumentsLoading}
        error={instrumentsError}
        onRescan={fetchInstruments}
        onConnect={() => {
          console.log("[Nav] Navigate to connect-oanda from dashboard");
          router.push("/connect-oanda");
        }}
      />

      {/* Live Prices */}
      <View style={styles.sectionHeader}>
        <Activity size={16} color={COLORS.primary} />
        <Text style={styles.sectionTitle}>Live Prices</Text>
        <Text style={styles.sectionSubtitle}>Updates every 10s</Text>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pricesScroll} contentContainerStyle={{ gap: 10, paddingHorizontal: 16 }}>
        {pricesLoading
          ? [0, 1, 2, 3, 4].map((i) => <SkeletonBox key={i} width={140} height={90} style={{ borderRadius: 12 }} />)
          : prices.map((p, i) => (
              <PriceCard key={p.instrument} price={p} prevPrice={prevPrices[i]} />
            ))}
      </ScrollView>

      {/* Open Trades */}
      <View style={styles.sectionHeader}>
        <TrendingUp size={16} color={COLORS.primary} />
        <Text style={styles.sectionTitle}>Open Trades</Text>
        {!tradesLoading && <Text style={styles.sectionSubtitle}>{trades.length} active</Text>}
      </View>
      {tradesLoading ? (
        <View style={{ gap: 8, paddingHorizontal: 16 }}>
          <SkeletonBox height={72} />
          <SkeletonBox height={72} />
        </View>
      ) : trades.length === 0 ? (
        <View style={styles.emptyState}>
          <BarChart2 size={40} color={COLORS.primary} strokeWidth={1.5} />
          <Text style={styles.emptyTitle}>No Open Trades</Text>
          <Text style={styles.emptySubtitle}>Start the engine to begin trading</Text>
        </View>
      ) : (
        <View style={{ gap: 8, paddingHorizontal: 16 }}>
          {(Array.isArray(trades) ? trades : []).map((t) => (
            <TradeCard key={t.id} trade={t} />
          ))}
        </View>
      )}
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
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    paddingHorizontal: 16,
  },
  appName: {
    fontSize: 24,
    fontWeight: "800",
    color: COLORS.primary,
    letterSpacing: 0.5,
  },
  engineStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
  },
  engineStatus: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1,
  },
  marketBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
  },
  marketDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  marketText: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 16,
    marginHorizontal: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cardTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textSecondary,
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  balanceLabel: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: "500",
  },
  balanceValue: {
    fontSize: 36,
    fontWeight: "800",
    color: COLORS.text,
    letterSpacing: -0.5,
  },
  statsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  statItem: {
    flex: 1,
    minWidth: "45%",
    backgroundColor: COLORS.surface2,
    borderRadius: 10,
    padding: 10,
    gap: 4,
  },
  statLabel: {
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: "500",
  },
  statValue: {
    fontSize: 16,
    fontWeight: "700",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  engineButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 16,
    borderRadius: 12,
  },
  engineButtonText: {
    fontSize: 16,
    fontWeight: "800",
    color: "#fff",
    letterSpacing: 1.5,
  },
  engineStats: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  engineStatItem: {
    alignItems: "center",
    gap: 4,
  },
  engineStatLabel: {
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: "500",
  },
  engineStatValue: {
    fontSize: 18,
    fontWeight: "700",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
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
  pricesScroll: {
    marginHorizontal: -16,
  },
  priceCard: {
    width: 150,
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 6,
  },
  priceInstrument: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.textSecondary,
    letterSpacing: 0.5,
  },
  priceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  priceLabel: {
    fontSize: 9,
    color: COLORS.textSecondary,
    fontWeight: "600",
    letterSpacing: 0.5,
  },
  priceValue: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  spreadText: {
    fontSize: 10,
    color: COLORS.textSecondary,
  },
  tradeCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 14,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  tradeLeft: {
    flex: 1,
    gap: 6,
  },
  tradeInstrument: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.text,
  },
  directionBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
  },
  directionText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  tradeCenter: {
    flex: 1,
    alignItems: "center",
    gap: 2,
  },
  tradeEntryLabel: {
    fontSize: 10,
    color: COLORS.textSecondary,
  },
  tradeEntry: {
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.text,
    fontVariant: ["tabular-nums"],
  },
  tradeRight: {
    flex: 1,
    alignItems: "flex-end",
    gap: 4,
  },
  tradePL: {
    fontSize: 16,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  tradeStop: {
    fontSize: 10,
    color: COLORS.textSecondary,
  },
  emptyState: {
    alignItems: "center",
    paddingVertical: 40,
    gap: 10,
    marginHorizontal: 16,
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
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
  cardHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  activePairsToggle: {
    minHeight: 32,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  activePairsCount: {
    marginLeft: "auto",
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.primary,
    fontVariant: ["tabular-nums"],
  },
  rescanBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.surface2,
    alignItems: "center",
    justifyContent: "center",
  },
  scanSubtitle: {
    fontSize: 11,
    color: COLORS.textSecondary,
    marginTop: -4,
  },
  pairSkeletonRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  instrumentCategories: {
    gap: 18,
  },
  instrumentCategory: {
    gap: 10,
  },
  instrumentCategoryHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 7,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  instrumentCategoryTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: COLORS.text,
  },
  instrumentCategoryCount: {
    minWidth: 24,
    fontSize: 11,
    fontWeight: "700",
    color: COLORS.primary,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  instrumentCategoryRows: {
    gap: 10,
  },
  instrumentCategoryEmpty: {
    fontSize: 12,
    color: COLORS.textSecondary,
    paddingVertical: 4,
  },
  pairRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  rankBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "rgba(0,212,170,0.15)",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  rankText: {
    fontSize: 9,
    fontWeight: "800",
    color: COLORS.primary,
  },
  pairName: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.text,
    width: 62,
  },
  scoreBarContainer: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.surface2,
    overflow: "hidden",
  },
  scoreBarFill: {
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.primary,
  },
  spreadText2: {
    fontSize: 11,
    color: COLORS.textSecondary,
    width: 32,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  combinedScore: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.text,
    width: 36,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  pairsEmptyState: {
    alignItems: "center",
    paddingVertical: 20,
    gap: 8,
  },
  pairsEmptyTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.text,
  },
  pairsEmptySubtitle: {
    fontSize: 12,
    color: COLORS.textSecondary,
    textAlign: "center",
  },
  connectBtn: {
    marginTop: 4,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: "rgba(0,212,170,0.15)",
  },
  connectBtnText: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.primary,
  },
  connectBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "rgba(245,158,11,0.12)",
    borderWidth: 1,
    borderColor: "rgba(245,158,11,0.3)",
    borderRadius: 14,
    padding: 16,
    marginHorizontal: 20,
    marginBottom: 16,
  },
  connectBannerTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: "#F59E0B",
  },
  connectBannerSub: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  connectBannerArrow: {
    fontSize: 18,
    color: "#F59E0B",
  },
});
