import Ionicons from "@expo/vector-icons/Ionicons";
import { msSinceScan, trackEvent } from "@/lib/product-events";
import {
  CATALOG_SEARCH_HINT,
  CONFIDENCE_SCREEN_LABEL,
  CONFIRM_AMBIGUOUS_TITLE,
  CONFIRM_COULD_NOT_CONFIRM_MESSAGE,
  CONFIRM_SEARCH_FRAMES,
  CONFIRM_NOT_THIS_CARD_LABEL,
  CONFIRM_SEARCH_MANUALLY_LABEL,
  CONFIRM_TIPS,
  HOW_THIS_WORKS_OPEN_LABEL,
  confidenceWord,
  confirmFailSoftBody,
  confirmFailSoftTitle,
  confirmFrameFromScan,
  isScanQaModeEnabled,
  type CardFlowCanonicalCard,
  type ConfirmFrame,
  type ScanQaLogEntry,
  type ScanQaVerdict,
} from "@cardflow/shared";
import { Image } from "expo-image";
import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { HowThisWorksSheet } from "@/components/ui/how-this-works-sheet";
import { LabeledFigure } from "@/components/ui/labeled-figure";
import { MultiCardScanList } from "@/components/ui/multi-card-scan-list";
import { PrimaryButton } from "@/components/ui/primary-button";
import { confirmScan, getScan, rejectScan, skipScanCard, type ScanRecord } from "@/lib/api";
import { rememberCatalogCards, searchCatalogWithSnapshot } from "@/lib/catalog-snapshot";
import { prefetchCandidatePrices } from "@/lib/price-queries";
import { getConfirmPictureUri } from "@/lib/scan-capture";
import {
  findScanQaEntry,
  isScanQaModeOn,
  noteForTrueCard,
  recordScanQaFromScan,
  recordScanQaVerdict,
  scoreScanQaFromConfirm,
} from "@/lib/scan-qa-log";
import { colors, space } from "@/lib/theme";

const MANUAL_SEARCH_FRAMES = new Set<ConfirmFrame>(CONFIRM_SEARCH_FRAMES);

export default function ScanScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { scanId: scanIdParam } = useLocalSearchParams<{ scanId: string }>();
  const scanId = Array.isArray(scanIdParam) ? scanIdParam[0] : scanIdParam;
  const [scan, setScan] = useState<ScanRecord | null>(null);
  const [selectedTcgdexId, setSelectedTcgdexId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [searchSet, setSearchSet] = useState("");
  const [searchNumber, setSearchNumber] = useState("");
  const [searchName, setSearchName] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchCards, setSearchCards] = useState<CardFlowCanonicalCard[]>([]);
  const [searchCached, setSearchCached] = useState(false);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [howThisWorksOpen, setHowThisWorksOpen] = useState(false);
  const [multiIndex, setMultiIndex] = useState(0);
  const [qaEntry, setQaEntry] = useState<ScanQaLogEntry | null>(null);
  const [qaNote, setQaNote] = useState("");
  const qaMode = isScanQaModeOn() && isScanQaModeEnabled(__DEV__);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!scanId) {
        setError("Scan not found");
        return;
      }
      try {
        const data = await getScan(scanId);
        if (cancelled) return;
        setScan(data.scan);
        if (isScanQaModeOn()) {
          recordScanQaFromScan({ scan: data.scan, captureMethod: data.scan.captureMethod });
          setQaEntry(findScanQaEntry(data.scan.scanId));
        }
        trackEvent("candidates_shown", {
          candidate_count: data.scan.mapping.candidates.length,
          ms_since_scan: msSinceScan(data.scan.scanId),
        });
        void rememberCatalogCards(
          data.scan.mapping.canonicalCard
            ? [data.scan.mapping.canonicalCard, ...data.scan.mapping.candidates]
            : data.scan.mapping.candidates,
        );
        prefetchCandidatePrices(queryClient, [
          ...(data.scan.mapping.canonicalCard ? [data.scan.mapping.canonicalCard] : []),
          ...data.scan.mapping.candidates,
        ]);
        setSelectedTcgdexId(
          data.scan.mapping.canonicalCard?.tcgdexId ??
            data.scan.mapping.candidates[0]?.tcgdexId ??
            null,
        );
        setSearchSet("");
        setSearchNumber("");
        setSearchCards([]);
        setSearchCached(false);
        setSearchNotice(null);
        setRejected(data.scan.preInventoryState === "identity_rejected");
        setError(null);
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Couldn't load scan");
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [queryClient, scanId]);

  const options = useMemo(() => {
    if (!scan) return searchCards;
    const mapped = scan.mapping.canonicalCard
      ? [scan.mapping.canonicalCard]
      : scan.mapping.candidates;
    const byId = new Map<string, CardFlowCanonicalCard>();
    for (const card of [...mapped, ...searchCards]) {
      byId.set(card.tcgdexId, card);
    }
    return [...byId.values()];
  }, [scan, searchCards]);

  const selected = options.find((card) => card.tcgdexId === selectedTcgdexId) ?? null;
  const frame = rejected
    ? "rejected"
    : scan
      ? confirmFrameFromScan({
          recognitionOk: scan.recognition.ok,
          recognitionCode: scan.recognition.error?.code,
          detectionCount: scan.recognition.detections.length,
          mappingStatus: scan.mapping.status,
          hasCanonicalCard: Boolean(scan.mapping.canonicalCard),
          scenario: scan.scenario,
        })
      : null;
  const captureUri = getConfirmPictureUri(scanId, scan?.imageStorageRef);
  const showManualSearch = searchOpen || (frame ? MANUAL_SEARCH_FRAMES.has(frame) : false);

  async function onSearch() {
    setIsSearching(true);
    setError(null);
    try {
      const result = await searchCatalogWithSnapshot({
        set: searchSet,
        number: searchNumber,
        name: searchName,
      });
      setSearchCards(result.cards);
      setSearchCached(result.cached);
      setSearchNotice(
        result.notice ?? (result.error && result.cards.length === 0 ? result.error.message : null),
      );
      if (result.cards.length === 1) {
        setSelectedTcgdexId(result.cards[0]?.tcgdexId ?? null);
      } else if (
        selectedTcgdexId &&
        !result.cards.some((card) => card.tcgdexId === selectedTcgdexId)
      ) {
        setSelectedTcgdexId(null);
      }
      if (result.cards.length === 0 && !result.notice && !result.error) {
        setSearchNotice("No English catalog card matches that search.");
      }
    } catch (caught) {
      setSearchCards([]);
      setSearchCached(false);
      setSearchNotice(caught instanceof Error ? caught.message : "Catalog search failed");
    } finally {
      setIsSearching(false);
    }
  }

  function goToCapture() {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/capture");
  }

  function leaveFlow() {
    router.replace("/(tabs)/collection");
  }

  async function onConfirm() {
    if (!scan || !selectedTcgdexId) return;
    setIsConfirming(true);
    setError(null);
    try {
      const pickedFromSearch =
        searchCards.some((card) => card.tcgdexId === selectedTcgdexId) &&
        scan.mapping.canonicalCard?.tcgdexId !== selectedTcgdexId &&
        !scan.mapping.candidates.some((card) => card.tcgdexId === selectedTcgdexId);
      const multi = (scan.cardResults?.length ?? 0) > 1;
      const result = await confirmScan(scan.scanId, {
        tcgdexId: selectedTcgdexId,
        ...(pickedFromSearch ? { via: "manual_search" as const } : {}),
        ...(multi ? { detectionIndex: multiIndex } : {}),
      });
      trackEvent("confirm", {
        time_to_confirm_ms: msSinceScan(scan.scanId),
        source: pickedFromSearch ? "manual_search" : "candidate",
      });
      if (pickedFromSearch) trackEvent("manual_search_used");
      const isMulti = (result.scan.cardResults?.length ?? 0) > 1;
      const pendingLeft = result.scan.cardResults?.some((r) => r.state === "pending");
      if (pendingLeft) {
        setScan(result.scan);
        const nextPending = result.scan.cardResults?.findIndex((r) => r.state === "pending") ?? -1;
        if (nextPending >= 0) {
          setMultiIndex(nextPending);
          const row = result.scan.cardResults?.[nextPending];
          setSelectedTcgdexId(
            row?.mapping.canonicalCard?.tcgdexId ??
              row?.mapping.candidates[0]?.tcgdexId ??
              null,
          );
        }
        return;
      }
      if (isMulti) {
        router.replace({
          pathname: "/scan-summary/[scanId]",
          params: { scanId: result.scan.scanId },
        });
        return;
      }
      scoreScanQaFromConfirm({
        scanId: result.scan.scanId,
        predictedId: scan.mapping.canonicalCard?.tcgdexId ?? scan.mapping.tcgdexId ?? null,
        confirmed: result.canonicalCard,
      });
      const cardflowCardId = result.canonicalCard.cardflowCardId;
      router.push({
        pathname: "/decide/[cardflowCardId]",
        params: {
          cardflowCardId: cardflowCardId as string,
          confirmationId: result.confirmation.confirmationId,
          scanId: result.scan.scanId,
          confidence: scan.mapping.confidence,
        },
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Confirm failed");
    } finally {
      setIsConfirming(false);
    }
  }

  async function onReject() {
    if (!scan || isConfirming) return;
    setIsConfirming(true);
    setError(null);
    try {
      const result = await rejectScan(scan.scanId);
      setScan(result.scan);
      setRejected(true);
      trackEvent("reject", { ms_since_scan: msSinceScan(scan.scanId) });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't reject that scan");
    } finally {
      setIsConfirming(false);
    }
  }

  const manualSearch = showManualSearch ? (
    <ManualCatalogSearch
      cached={searchCached}
      cards={searchCards}
      isSearching={isSearching}
      notice={searchNotice}
      name={searchName}
      onNameChange={setSearchName}
      number={searchNumber}
      onNumberChange={setSearchNumber}
      onSearch={() => void onSearch()}
      onSelect={setSelectedTcgdexId}
      selectedTcgdexId={selectedTcgdexId}
      setName={searchSet}
      onSetNameChange={setSearchSet}
    />
  ) : null;

  const failureConfirm =
    showManualSearch && (searchOpen || frame !== "ambiguous") && selected ? (
      <View style={styles.stack}>
        <IdentityCopy card={selected} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <PrimaryButton
          disabled={isConfirming}
          label={isConfirming ? "Confirming…" : "Confirm identity"}
          onPress={() => void onConfirm()}
        />
      </View>
    ) : null;

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityLabel="Cancel"
          accessibilityRole="button"
          hitSlop={12}
          onPress={goToCapture}
          style={styles.iconButton}
        >
          <Ionicons color={colors.text} name="close" size={28} />
        </Pressable>
        <Text style={styles.topTitle}>Confirm card</Text>
        <Pressable
          accessibilityLabel={HOW_THIS_WORKS_OPEN_LABEL}
          accessibilityRole="button"
          hitSlop={12}
          onPress={() => setHowThisWorksOpen(true)}
          style={styles.iconButton}
        >
          <Ionicons color={colors.text} name="help-circle-outline" size={26} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {qaMode && scan ? (
          <ScanQaScoreBar
            entry={qaEntry}
            note={qaNote}
            onChangeNote={setQaNote}
            onNextCard={() => router.replace("/capture")}
            onOpenLog={() => router.push("/scan-qa-log")}
            onScore={(verdict) => {
              const current = qaEntry ?? findScanQaEntry(scan.scanId);
              if (!current) return;
              recordScanQaVerdict({
                id: current.id,
                verdict,
                trueCard: verdict === "wrong" ? noteForTrueCard(qaNote) : current.predicted,
                trueCardNote: verdict === "wrong" ? qaNote : null,
              });
              setQaEntry(findScanQaEntry(scan.scanId));
            }}
          />
        ) : null}
        {!scan && !error ? <Text style={styles.body}>Loading scan…</Text> : null}
        {!scan && error ? (
          <FailureBody
            title="Couldn't load scan"
            body={error}
            actionLabel="Retake"
            onAction={goToCapture}
          />
        ) : null}

        {scan && (scan.cardResults?.length ?? 0) > 1 ? (
          <MultiCardScanList
            activeIndex={multiIndex}
            cards={scan.cardResults ?? []}
            error={error}
            isBusy={isConfirming}
            onConfirm={() => void onConfirm()}
            onSelectIndex={(index) => {
              setMultiIndex(index);
              const row = scan.cardResults?.[index];
              const pick =
                row?.mapping.canonicalCard?.tcgdexId ??
                row?.mapping.candidates[0]?.tcgdexId ??
                null;
              setSelectedTcgdexId(pick);
              setError(null);
            }}
            onSelectTcgdexId={setSelectedTcgdexId}
            onSkip={() => {
              void (async () => {
                if (!scan) return;
                setIsConfirming(true);
                setError(null);
                try {
                  const result = await skipScanCard(scan.scanId, multiIndex);
                  setScan(result.scan);
                  const nextPending = result.scan.cardResults?.findIndex((r) => r.state === "pending") ?? -1;
                  if (nextPending >= 0) {
                    setMultiIndex(nextPending);
                    const row = result.scan.cardResults?.[nextPending];
                    setSelectedTcgdexId(
                      row?.mapping.canonicalCard?.tcgdexId ??
                        row?.mapping.candidates[0]?.tcgdexId ??
                        null,
                    );
                    return;
                  }
                  if ((result.scan.cardResults?.length ?? 0) > 1) {
                    router.replace({
                      pathname: "/scan-summary/[scanId]",
                      params: { scanId: result.scan.scanId },
                    });
                  }
                } catch (caught) {
                  setError(caught instanceof Error ? caught.message : "Couldn't skip");
                } finally {
                  setIsConfirming(false);
                }
              })();
            }}
            selectedTcgdexId={selectedTcgdexId}
          />
        ) : null}

        {scan && (scan.cardResults?.length ?? 0) <= 1 && frame === "high" && selected ? (
          <HighConfirm
            captureUri={captureUri}
            card={selected}
            confidence={scan.mapping.confidence}
            error={error}
            isConfirming={isConfirming}
            onConfirm={() => void onConfirm()}
            onReject={() => void onReject()}
          />
        ) : null}

        {scan && (scan.cardResults?.length ?? 0) <= 1 && frame === "ambiguous" ? (
          <AmbiguousConfirm
            captureUri={captureUri}
            cards={scan.mapping.candidates}
            confidence={scan.mapping.confidence}
            error={error}
            isConfirming={isConfirming}
            onConfirm={() => void onConfirm()}
            onReject={() => void onReject()}
            onSelect={setSelectedTcgdexId}
            selectedTcgdexId={selectedTcgdexId}
          />
        ) : null}

        {scan && (scan.cardResults?.length ?? 0) <= 1 && (frame === "high" || frame === "ambiguous") ? (
          searchOpen ? (
            <View style={styles.stack}>
              {manualSearch}
              {failureConfirm}
            </View>
          ) : (
            <Pressable
              accessibilityLabel={CONFIRM_NOT_THIS_CARD_LABEL}
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => setSearchOpen(true)}
            >
              <Text style={styles.link}>{CONFIRM_NOT_THIS_CARD_LABEL}</Text>
            </Pressable>
          )
        ) : null}

        {scan && frame === "no-card" ? (
          <FailureBody
            title={confirmFailSoftTitle("no-card")}
            body={confirmFailSoftBody("no-card")}
            actionLabel="Retake"
            onAction={goToCapture}
          >
            <Text style={styles.kicker}>Your picture</Text>
            <CaptureSlot uri={captureUri} />
            {manualSearch}
            {failureConfirm}
          </FailureBody>
        ) : null}

        {scan && frame === "timeout" ? (
          <FailureBody
            title={confirmFailSoftTitle("timeout")}
            body={confirmFailSoftBody("timeout")}
            actionLabel="Retry"
            onAction={goToCapture}
          >
            {manualSearch}
            {failureConfirm}
          </FailureBody>
        ) : null}

        {scan && frame === "rate-limit" ? (
          <FailureBody
            title={confirmFailSoftTitle("rate-limit")}
            body={confirmFailSoftBody("rate-limit")}
            meta="Retry after ~30s"
            actionLabel="Retry"
            onAction={goToCapture}
          >
            {manualSearch}
            {failureConfirm}
          </FailureBody>
        ) : null}

        {scan && frame === "no-match" ? (
          <FailureBody
            title={confirmFailSoftTitle("no-match")}
            body={confirmFailSoftBody("no-match")}
            actionLabel="Retake"
            onAction={goToCapture}
          >
            <Text style={styles.kicker}>Your picture</Text>
            <CaptureSlot uri={captureUri} />
            {manualSearch}
            {failureConfirm}
          </FailureBody>
        ) : null}

        {scan && frame === "ambiguous" ? manualSearch : null}

        {scan && frame === "rejected" ? (
          <FailureBody
            title="Not this card"
            body="This scan stays out of MyDEX. No card is added."
            actionLabel="Retake photo"
            onAction={goToCapture}
            secondaryLabel="Back"
            onSecondary={leaveFlow}
          />
        ) : null}

        {scan ? (
          <GhostButton
            label={HOW_THIS_WORKS_OPEN_LABEL}
            onPress={() => setHowThisWorksOpen(true)}
          />
        ) : null}
      </ScrollView>
      <HowThisWorksSheet onClose={() => setHowThisWorksOpen(false)} visible={howThisWorksOpen} />
    </SafeAreaView>
  );
}

interface ScanQaScoreBarProps {
  entry: ScanQaLogEntry | null;
  note: string;
  onChangeNote: (value: string) => void;
  onScore: (verdict: ScanQaVerdict) => void;
  onNextCard: () => void;
  onOpenLog: () => void;
}

function ScanQaScoreBar({
  entry,
  note,
  onChangeNote,
  onScore,
  onNextCard,
  onOpenLog,
}: ScanQaScoreBarProps) {
  const predicted =
    [entry?.predicted.name, entry?.predicted.set, entry?.predicted.cardNumber]
      .filter(Boolean)
      .join(" · ") || "No predicted card";
  return (
    <View style={styles.qaCard}>
      <Text style={styles.qaKicker}>QA scoring</Text>
      <Text style={styles.qaPredicted}>{predicted}</Text>
      <Text style={styles.metaLine}>
        {entry?.confidence ?? "—"}
        {entry?.cardNumberReadable === false ? " · card number not readable" : ""}
        {entry?.verdict && entry.verdict !== "unscored" ? ` · marked ${entry.verdict}` : ""}
      </Text>
      <View style={styles.qaRow}>
        <Pressable
          accessibilityLabel="Mark scan correct"
          accessibilityRole="button"
          onPress={() => onScore("correct")}
          style={[styles.qaButton, entry?.verdict === "correct" && styles.qaButtonOn]}
        >
          <Text style={styles.qaButtonLabel}>Correct</Text>
        </Pressable>
        <Pressable
          accessibilityLabel="Mark scan wrong"
          accessibilityRole="button"
          onPress={() => onScore("wrong")}
          style={[styles.qaButton, entry?.verdict === "wrong" && styles.qaButtonOn]}
        >
          <Text style={styles.qaButtonLabel}>Wrong</Text>
        </Pressable>
      </View>
      <TextInput
        accessibilityLabel="True card if the prediction was wrong"
        autoCorrect={false}
        onChangeText={onChangeNote}
        placeholder="True card (optional, if wrong)"
        placeholderTextColor={colors.muted}
        style={styles.input}
        value={note}
      />
      <View style={styles.qaRow}>
        <Pressable
          accessibilityLabel="Next card"
          accessibilityRole="button"
          onPress={onNextCard}
          style={styles.qaButton}
        >
          <Text style={styles.qaButtonLabel}>Next card</Text>
        </Pressable>
        <Pressable
          accessibilityLabel="Open scan QA log"
          accessibilityRole="button"
          onPress={onOpenLog}
          style={styles.qaButton}
        >
          <Text style={styles.qaButtonLabel}>QA log</Text>
        </Pressable>
      </View>
    </View>
  );
}

function variantLabel(card: CardFlowCanonicalCard): string {
  if (card.selectedVariant) return card.selectedVariant;
  if (card.variants.normal) return "normal";
  if (card.variants.holo) return "holo";
  if (card.variants.reverse) return "reverse";
  if (card.variants.firstEdition) return "1st edition";
  return "raw";
}

interface HighConfirmProps {
  captureUri: string | null;
  card: CardFlowCanonicalCard;
  confidence: string;
  error: string | null;
  isConfirming: boolean;
  onConfirm: () => void;
  onReject: () => void;
}

function HighConfirm({
  captureUri,
  card,
  confidence,
  error,
  isConfirming,
  onConfirm,
  onReject,
}: HighConfirmProps) {
  return (
    <View style={styles.stack}>
      <View style={styles.pictureRow}>
        <View style={styles.pictureCol}>
          <Text style={styles.kicker}>Your picture</Text>
          <CaptureSlot uri={captureUri} />
        </View>
        <View style={styles.pictureCol}>
          <Text style={styles.kicker}>Matching cards</Text>
          <CatalogThumb card={card} selected />
        </View>
      </View>
      <IdentityCopy card={card} />
      <ConfidenceFigure value={confidence} />
      <Text style={styles.body}>Nothing is added until Confirm.</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <PrimaryButton
        disabled={isConfirming}
        label={isConfirming ? "Confirming…" : "Confirm identity"}
        onPress={onConfirm}
      />
      <GhostButton disabled={isConfirming} label="Not this card" onPress={onReject} />
    </View>
  );
}

interface AmbiguousConfirmProps {
  captureUri: string | null;
  cards: CardFlowCanonicalCard[];
  confidence: string;
  selectedTcgdexId: string | null;
  isConfirming: boolean;
  error: string | null;
  onSelect: (tcgdexId: string) => void;
  onConfirm: () => void;
  onReject: () => void;
}

function AmbiguousConfirm({
  captureUri,
  cards,
  confidence,
  selectedTcgdexId,
  isConfirming,
  error,
  onSelect,
  onConfirm,
  onReject,
}: AmbiguousConfirmProps) {
  const picked = cards.find((card) => card.tcgdexId === selectedTcgdexId) ?? null;

  return (
    <View style={styles.stack}>
      <Text style={styles.title}>{CONFIRM_AMBIGUOUS_TITLE}</Text>
      <Text style={styles.kicker}>Your picture</Text>
      <CaptureSlot uri={captureUri} />
      <Text style={styles.kicker}>Matching cards</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbs}>
        {cards.map((card) => (
          <CatalogThumb
            key={card.tcgdexId}
            card={card}
            label={`#${card.localId}`}
            onPress={() => onSelect(card.tcgdexId)}
            selected={selectedTcgdexId === card.tcgdexId}
          />
        ))}
      </ScrollView>
      {picked ? <IdentityCopy card={picked} /> : null}
      <ConfidenceFigure value={confidence} />
      <Text style={styles.body}>{CONFIRM_COULD_NOT_CONFIRM_MESSAGE}</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <PrimaryButton
        disabled={!selectedTcgdexId || isConfirming}
        label={isConfirming ? "Confirming…" : "Confirm identity"}
        onPress={onConfirm}
      />
      <GhostButton disabled={isConfirming} label="None of these" onPress={onReject} />
    </View>
  );
}

interface FailureBodyProps {
  title: string;
  body: string;
  meta?: string;
  actionLabel: string;
  onAction: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
  children?: ReactNode;
}

function FailureBody({
  title,
  body,
  meta,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  children,
}: FailureBodyProps) {
  return (
    <View style={styles.stack}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.body}>{body}</Text>
      {meta ? <Text style={styles.body}>{meta}</Text> : null}
      {children}
      <PrimaryButton label={actionLabel} onPress={onAction} />
      {secondaryLabel && onSecondary ? (
        <GhostButton label={secondaryLabel} onPress={onSecondary} />
      ) : null}
    </View>
  );
}

interface ManualCatalogSearchProps {
  name: string;
  onNameChange: (value: string) => void;
  setName: string;
  number: string;
  onSetNameChange: (value: string) => void;
  onNumberChange: (value: string) => void;
  onSearch: () => void;
  isSearching: boolean;
  cards: CardFlowCanonicalCard[];
  selectedTcgdexId: string | null;
  onSelect: (tcgdexId: string) => void;
  cached: boolean;
  notice: string | null;
}

function ManualCatalogSearch({
  name,
  onNameChange,
  setName,
  number,
  onSetNameChange,
  onNumberChange,
  onSearch,
  isSearching,
  cards,
  selectedTcgdexId,
  onSelect,
  cached,
  notice,
}: ManualCatalogSearchProps) {
  return (
    <View style={styles.stack}>
      <Text style={styles.kicker}>{CONFIRM_SEARCH_MANUALLY_LABEL}</Text>
      <Text style={styles.body}>{CATALOG_SEARCH_HINT}</Text>
      <TextInput
        accessibilityLabel="Card name"
        autoCorrect={false}
        onChangeText={onNameChange}
        placeholder="Name (e.g. Charizard)"
        placeholderTextColor={colors.muted}
        returnKeyType="search"
        onSubmitEditing={onSearch}
        style={styles.input}
        value={name}
      />
      <TextInput
        accessibilityLabel="English set name or id"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={onSetNameChange}
        placeholder="Set (e.g. Base Set)"
        placeholderTextColor={colors.muted}
        style={styles.input}
        value={setName}
      />
      <TextInput
        accessibilityLabel="Card number"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={onNumberChange}
        placeholder="Number (e.g. 58)"
        placeholderTextColor={colors.muted}
        style={styles.input}
        value={number}
      />
      <PrimaryButton
        disabled={isSearching || (!name.trim() && !setName.trim() && !number.trim())}
        label={isSearching ? "Searching…" : "Search catalog"}
        onPress={onSearch}
        tone="muted"
      />
      {notice ? <Text style={styles.body}>{notice}</Text> : null}
      {cached ? <Text style={styles.body}>Cached catalog — it may be stale.</Text> : null}
      {cards.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.thumbs}
        >
          {cards.map((card) => (
            <CatalogThumb
              key={card.tcgdexId}
              card={card}
              label={`#${card.localId}`}
              onPress={() => onSelect(card.tcgdexId)}
              selected={selectedTcgdexId === card.tcgdexId}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

function ConfidenceFigure({ value }: { value: string }) {
  const word = confidenceWord(value);
  return (
    <LabeledFigure label={CONFIDENCE_SCREEN_LABEL} tip={CONFIRM_TIPS.confidence}>
      <Text style={styles.metaLine}>{word ?? "—"}</Text>
    </LabeledFigure>
  );
}

function IdentityCopy({ card }: { card: CardFlowCanonicalCard }) {
  const language = (card.language ?? "en").toUpperCase();
  return (
    <View style={styles.identity}>
      <Text style={styles.cardName}>{card.name}</Text>
      <Text style={styles.metaLine}>
        {card.category} #{card.localId} {language} ({variantLabel(card)})
      </Text>
      <Text style={styles.metaLine}>{card.set.name}</Text>
    </View>
  );
}

function CaptureSlot({ uri }: { uri: string | null }) {
  return (
    <View accessibilityLabel="Your picture" style={styles.captureSlot}>
      {uri ? (
        <Image
          accessibilityIgnoresInvertColors
          contentFit="cover"
          source={{ uri }}
          style={styles.captureImage}
        />
      ) : (
        <>
          <Ionicons color={colors.muted} name="image-outline" size={28} />
          <Text style={styles.captureHint}>still</Text>
        </>
      )}
    </View>
  );
}

interface CatalogThumbProps {
  card: CardFlowCanonicalCard;
  selected?: boolean;
  label?: string;
  onPress?: () => void;
}

function CatalogThumb({ card, selected, label, onPress }: CatalogThumbProps) {
  const inner = (
    <>
      {card.image.constructedUrl ? (
        <Image
          accessibilityIgnoresInvertColors
          source={{ uri: card.image.constructedUrl }}
          style={styles.thumbImage}
        />
      ) : (
        <View style={styles.thumbImage} />
      )}
      {label ? <Text style={styles.thumbLabel}>{label}</Text> : null}
    </>
  );

  if (!onPress) {
    return <View style={[styles.thumb, selected && styles.thumbSelected]}>{inner}</View>;
  }

  return (
    <Pressable
      accessibilityLabel={`${card.name} #${card.localId}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.thumb, selected && styles.thumbSelected]}
    >
      {inner}
    </Pressable>
  );
}

interface GhostButtonProps {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}

function GhostButton({ label, onPress, disabled }: GhostButtonProps) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={[styles.ghost, disabled && styles.disabled]}
    >
      <Text style={styles.ghostLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: { color: colors.accent, fontSize: 16, fontWeight: "600", paddingVertical: space.sm },
  safe: { flex: 1, backgroundColor: colors.bg },
  topBar: {
    paddingHorizontal: space.md,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
  },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  topTitle: {
    flex: 1,
    color: colors.text,
    fontSize: 17,
    fontWeight: "700",
    textAlign: "center",
  },
  content: { padding: space.lg, gap: space.md, paddingBottom: 48 },
  stack: { gap: space.md },
  pictureRow: { flexDirection: "row", gap: space.md },
  pictureCol: { flex: 1, gap: space.xs },
  kicker: {
    color: colors.muted,
    fontWeight: "700",
    fontSize: 13,
    letterSpacing: 0.2,
  },
  title: { color: colors.text, fontSize: 22, fontWeight: "800", lineHeight: 28 },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  error: { color: colors.danger, fontSize: 14 },
  identity: { gap: 4 },
  cardName: { color: colors.text, fontSize: 22, fontWeight: "800" },
  metaLine: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  input: {
    backgroundColor: colors.card,
    borderColor: colors.cardBorder,
    borderWidth: 1,
    borderRadius: 12,
    color: colors.text,
    paddingHorizontal: space.md,
    paddingVertical: 12,
    fontSize: 16,
  },
  captureSlot: {
    height: 168,
    borderRadius: 12,
    backgroundColor: "#0B0E11",
    borderWidth: 1,
    borderColor: colors.cardBorder,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    overflow: "hidden",
  },
  captureImage: {
    width: "100%",
    height: "100%",
  },
  captureHint: { color: colors.muted, fontSize: 12, fontWeight: "600" },
  thumbs: { gap: space.sm, paddingRight: space.md },
  thumb: {
    width: 108,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: colors.cardBorder,
    backgroundColor: colors.card,
    overflow: "hidden",
    paddingBottom: space.xs,
  },
  thumbSelected: { borderColor: colors.accent },
  thumbImage: {
    width: "100%",
    height: 140,
    backgroundColor: colors.chip,
  },
  thumbLabel: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
    paddingTop: 6,
  },
  qaCard: {
    backgroundColor: colors.accentSoft,
    borderRadius: 16,
    padding: space.md,
    gap: space.sm,
  },
  qaKicker: { color: colors.accent, fontSize: 12, fontWeight: "800", letterSpacing: 0.4 },
  qaPredicted: { color: colors.text, fontSize: 16, fontWeight: "700" },
  qaRow: { flexDirection: "row", gap: space.sm },
  qaButton: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    backgroundColor: colors.card,
    paddingVertical: 12,
    alignItems: "center",
  },
  qaButtonOn: { borderColor: colors.accent },
  qaButtonLabel: { color: colors.text, fontSize: 15, fontWeight: "700" },
  ghost: {
    borderRadius: 12,
    paddingVertical: space.sm + 2,
    paddingHorizontal: space.md,
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  ghostLabel: { color: colors.text, fontSize: 16, fontWeight: "700" },
  disabled: { opacity: 0.5 },
});
