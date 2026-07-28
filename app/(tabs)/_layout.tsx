import React from "react";
import { View } from "react-native";
import { Slot } from "expo-router";
import FloatingTabBar from "@/components/FloatingTabBar";
import { COLORS } from "@/constants/Colors";
import { Home, TrendingUp, BarChart2, Settings } from "lucide-react-native";
import { usePathname, useRouter } from "expo-router";
import { TouchableOpacity, StyleSheet } from "react-native";
import { Text } from "react-native";
import { BlurView } from "expo-blur";
import { SafeAreaView } from "react-native-safe-area-context";
import { Platform } from "react-native";

const TABS = [
  { name: "(home)", route: "/(tabs)/(home)" as const, label: "Dashboard", icon: Home },
  { name: "trades", route: "/(tabs)/trades" as const, label: "Trades", icon: TrendingUp },
  { name: "analytics", route: "/(tabs)/analytics" as const, label: "Analytics", icon: BarChart2 },
  { name: "settings", route: "/(tabs)/settings" as const, label: "Settings", icon: Settings },
];

function CustomTabBar() {
  const pathname = usePathname();
  const router = useRouter();

  const activeIndex = React.useMemo(() => {
    if (pathname.includes("/trades")) return 1;
    if (pathname.includes("/analytics")) return 2;
    if (pathname.includes("/settings")) return 3;
    return 0;
  }, [pathname]);

  return (
    <SafeAreaView style={styles.safeArea} edges={["bottom"]}>
      <View style={styles.tabBarContainer}>
        <BlurView
          intensity={80}
          style={styles.blurView}
        >
          <View style={styles.tabsRow}>
            {TABS.map((tab, index) => {
              const isActive = activeIndex === index;
              const IconComponent = tab.icon;
              return (
                <TouchableOpacity
                  key={tab.name}
                  style={styles.tabItem}
                  onPress={() => {
                    console.log(`[Tab] Pressed: ${tab.label}`);
                    router.push(tab.route);
                  }}
                  activeOpacity={0.7}
                >
                  <IconComponent
                    size={22}
                    color={isActive ? COLORS.primary : COLORS.textSecondary}
                    strokeWidth={isActive ? 2.5 : 1.8}
                  />
                  <Text style={[styles.tabLabel, isActive && styles.tabLabelActive]}>
                    {tab.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </BlurView>
      </View>
    </SafeAreaView>
  );
}

export default function TabLayout() {
  return (
    <View style={{ flex: 1, backgroundColor: COLORS.background }}>
      <Slot />
      <CustomTabBar />
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 100,
  },
  tabBarContainer: {
    marginHorizontal: 16,
    marginBottom: 12,
    borderRadius: 24,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.1)",
  },
  blurView: {
    backgroundColor: Platform.OS === "android" ? "rgba(17,24,39,0.97)" : "rgba(17,24,39,0.85)",
  },
  tabsRow: {
    flexDirection: "row",
    height: 60,
    alignItems: "center",
  },
  tabItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    paddingVertical: 8,
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: "500",
    color: COLORS.textSecondary,
  },
  tabLabelActive: {
    color: COLORS.primary,
    fontWeight: "700",
  },
});
