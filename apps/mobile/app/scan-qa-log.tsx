import {
  isScanQaModeEnabled,
  scanQaAccuracy,
  type ScanQaLogEntry,
} from "@cardflow/shared";
import { Redirect, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { PreferencesScreenHeader } from "@/components/ui/preferences-screen-header";
import { PrimaryButton } from "@/components/ui/primary-button";
import { clearScanQaLog, exportScanQaLog, useScanQaLog } from "@/lib/scan-qa-log";
import { colors, space } from "@/lib/theme";

export default function ScanQaLogScreen() {
  const router = useRouter();
  const file = useScanQaLog();
  const stats = scanQaAccuracy(file.entries);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!isScanQaModeEnabled(__DEV__)) {
    return <Redirect href="/(tabs)/collection" />;
  }

  async function onExport(format: "csv" | "json") {
    setBusy(true);
    setNotice(null);
    try {
      const result = await exportScanQaLog(format);
      if (result.copied) setNotice(`Copied ${result.count} scans to the clipboard.`);
      else if (result.shared) setNotice(`Shared ${result.count} scans.`);
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : "Couldn't export the log.");
    } finally {
      setBusy(false);
    }
  }

  function onClear() {
    Alert.alert("Clear scan QA log?", "This deletes the log on this phone. It cannot be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear",
        style: "destructive",
        onPress: () => {
          clearScanQaLog();
          setNotice("Log cleared.");
        },
      },
    ]);
  }

  return (
    <View style={styles.flex}>
      <PreferencesScreenHeader dismiss="back" title="Scan QA log" />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.body}>
          Dev/QA only. Every Capture still is logged on this phone so you can score recognition
          after a session. CSV matches the Android accuracy template (oldest first). Leave card_id
          and truth_* blank for the tester; the prediction is top1_tcgdex_id. Formula columns are
          empty so api_base_url lands in AS. cardNumberReadable means OCR/predicted number present,
          not visual number_in_frame / number_legible_in_photo. Nothing here is sent to PokeSniper
          unless you export it yourself.
        </Text>
        <View style={styles.summary}>
          <Text style={styles.big}>{stats.total} scans</Text>
          <Text style={styles.meta}>
            {stats.scored} scored · {stats.correct} correct · {stats.wrong} wrong
          </Text>
          <Text style={styles.meta}>
            {stats.identified} identified · {stats.noMatch} no match · {stats.error} error
            {stats.offlineQueued > 0 ? ` · ${stats.offlineQueued} queued offline` : ""}
          </Text>
          <Text style={styles.accuracy}>
            {stats.accuracyPct == null ? "Score cards to see accuracy" : `${stats.accuracyPct}% correct`}
          </Text>
        </View>

        <PrimaryButton
          disabled={busy || stats.total === 0}
          label="Export CSV"
          onPress={() => void onExport("csv")}
        />
        <PrimaryButton
          disabled={busy || stats.total === 0}
          label="Export JSON"
          onPress={() => void onExport("json")}
          tone="muted"
        />
        <Pressable
          accessibilityLabel="Clear log"
          accessibilityRole="button"
          disabled={stats.total === 0}
          onPress={onClear}
          style={styles.clear}
        >
          <Text style={styles.clearLabel}>Clear log</Text>
        </Pressable>
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}

        <Pressable
          accessibilityLabel="Back to Capture"
          accessibilityRole="button"
          onPress={() => router.push("/capture")}
          style={styles.row}
        >
          <Text style={styles.rowLabel}>Back to Capture</Text>
        </Pressable>

        {file.entries.map((entry) => (
          <LogRow entry={entry} key={entry.id} />
        ))}
      </ScrollView>
    </View>
  );
}

function LogRow({ entry }: { entry: ScanQaLogEntry }) {
  const predicted =
    [entry.predicted.name, entry.predicted.set, entry.predicted.cardNumber]
      .filter(Boolean)
      .join(" · ") || "No match";
  const truth = entry.trueCard
    ? [entry.trueCard.name, entry.trueCard.set, entry.trueCard.cardNumber].filter(Boolean).join(" · ")
    : entry.trueCardNote;
  return (
    <View style={styles.card}>
      <Text style={styles.kicker}>
        {entry.verdict.toUpperCase()} · {entry.outcome} · {entry.confidence ?? "—"}
      </Text>
      <Text style={styles.cardTitle}>{predicted}</Text>
      <Text style={styles.meta}>
        {entry.predicted.id ?? "no id"}
        {entry.cardNumberReadable ? "" : " · number not readable"}
        {entry.latencyMs != null ? ` · ${entry.latencyMs} ms` : ""}
      </Text>
      {truth ? <Text style={styles.meta}>True: {truth}</Text> : null}
      <Text style={styles.stamp}>{entry.timestamp}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, paddingBottom: 48, gap: space.sm },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  summary: {
    backgroundColor: colors.card,
    borderColor: colors.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: space.md,
    gap: 4,
    marginBottom: space.sm,
  },
  big: { color: colors.text, fontSize: 22, fontWeight: "800" },
  accuracy: { color: colors.accent, fontSize: 16, fontWeight: "700", marginTop: 4 },
  meta: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  notice: { color: colors.success, fontSize: 14, fontWeight: "600" },
  clear: { alignSelf: "flex-start", paddingVertical: space.sm },
  clearLabel: { color: colors.danger, fontSize: 16, fontWeight: "700" },
  row: {
    backgroundColor: colors.card,
    borderColor: colors.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: space.md,
    marginTop: space.xs,
  },
  rowLabel: { color: colors.text, fontSize: 16, fontWeight: "700" },
  card: {
    backgroundColor: colors.card,
    borderColor: colors.cardBorder,
    borderWidth: 1,
    borderRadius: 16,
    padding: space.md,
    gap: 4,
  },
  kicker: { color: colors.accent, fontSize: 12, fontWeight: "800", letterSpacing: 0.4 },
  cardTitle: { color: colors.text, fontSize: 16, fontWeight: "700" },
  stamp: { color: colors.muted, fontSize: 12 },
});
