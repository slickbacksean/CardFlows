#!/usr/bin/env python3
"""Unit tests for the card-language router. Stdlib only.

  python test_lang_router.py
"""

from __future__ import annotations

import asyncio
import io
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from script_ocr_logic import (  # noqa: E402
    has_kana,
    is_hanzi,
    is_kana,
    router_text_from_boxes,
)
from script_ocr_v5 import (  # noqa: E402
    ocr_text_for_match,
    recognize_boxes,
    resolve_v5_files,
    script_ocr_v5_enabled,
)
from lang_router import (  # noqa: E402
    ALL_REASONS,
    HANZI_JA_MARGIN,
    LATIN_BEST_OVER_EN,
    LATIN_BEST_OVER_OTHER,
    LATIN_EN_FLOOR,
    MIN_HANZI_FOR_HANZI_BRANCH,
    REASON_CONTAINS_KANA,
    REASON_DEFAULT_LATIN,
    REASON_HANZI_JA_WINS,
    REASON_HANZI_KEEP_ZH,
    REASON_HANZI_WITHOUT_KANA,
    REASON_LATIN_BEST_NOT_AHEAD,
    REASON_LATIN_BEST_SEPARATED,
    REASON_LATIN_EN_GE_FLOOR,
    REASON_LATIN_JA_ZH_NEAR_TIE,
    SIMPLIFIED_CHARS,
    TRADITIONAL_CHARS,
    CatalogRegistry,
    LangRouterConfig,
    apply_language_route,
    baseline_route,
    lang_router_v2_enabled,
    load_config,
    registry_from_env,
    route_card_language,
    zh_id_prefix,
    zh_script_preference,
)


def _payload(tcgdex_id: str, similarity: float) -> dict:
    return {
        "ok": True,
        "pipeline": "trained_dinov2_fusion",
        "accepted": True,
        "reason": "accepted",
        "orb": "not_applicable",
        "tcgdexId": tcgdex_id,
        "similarity": similarity,
        "margin": 0.04,
        "warped": False,
        "candidates": [{"tcgdexId": tcgdex_id, "name": "", "similarity": similarity}],
    }


class FlagTests(unittest.TestCase):
    def test_default_and_zero_are_off(self):
        self.assertFalse(lang_router_v2_enabled({}))
        for raw in ("0", "false", "no", "off", "", "  ", "2", "r18h2de"):
            self.assertFalse(lang_router_v2_enabled({"LANG_ROUTER_V2": raw}), raw)

    def test_on_values(self):
        for raw in ("1", "true", "TRUE", "yes", "on", " On "):
            self.assertTrue(lang_router_v2_enabled({"LANG_ROUTER_V2": raw}), raw)


class BaselineTests(unittest.TestCase):
    def test_contains_kana_hiragana_katakana_and_halfwidth(self):
        for text in ("ぴかちゅう", "ピカチュウ", "ﾋﾟｶﾁｭｳ", "雷ピカチュウ", "ピカ丘"):
            self.assertEqual(baseline_route(text), ("ja", REASON_CONTAINS_KANA), text)

    def test_hanzi_without_kana(self):
        for text in ("皮卡丘", "噴火龍", "皮卡丘 Pikachu", "皮卡丘・噴火龍"):
            self.assertEqual(baseline_route(text), ("zh", REASON_HANZI_WITHOUT_KANA), text)

    def test_default_latin_or_other(self):
        for text in ("Pikachu", "Pikachu 25", "", None, "123", "・"):
            self.assertEqual(baseline_route(text), ("en", REASON_DEFAULT_LATIN), repr(text))


class RetunedBranchTests(unittest.TestCase):
    def _route(self, text, scores=None, config=None):
        with self.assertLogs("cardflow.lang_router", level="INFO") as captured:
            result = route_card_language(text, scores, enabled=True, config=config)
        self.assertTrue(any(result[1] in line for line in captured.output))
        self.assertTrue(any(f"lang={result[0]}" in line for line in captured.output))
        return result

    def test_contains_kana_stays_baseline_even_when_zh_score_wins(self):
        scores = {"en": 0.0, "ja": 0.0, "zh": 0.99}
        self.assertEqual(self._route("ピカチュウ", scores), ("ja", REASON_CONTAINS_KANA))

    def test_hanzi_ja_wins_by_T_at_threshold(self):
        # 0.50 - 0.48 == 0.02 within float error, and the compare is >= T.
        scores = {"en": 0.10, "ja": 0.50, "zh": 0.48}
        self.assertGreaterEqual(0.50 - 0.48, HANZI_JA_MARGIN)
        self.assertEqual(self._route("皮卡丘", scores), ("ja", REASON_HANZI_JA_WINS))

    def test_hanzi_keep_zh_just_below_T(self):
        scores = {"en": 0.10, "ja": 0.519, "zh": 0.50}
        self.assertLess(0.519 - 0.50, HANZI_JA_MARGIN)
        self.assertEqual(self._route("噴火龍", scores), ("zh", REASON_HANZI_KEEP_ZH))

    def test_hanzi_keep_zh_when_zh_leads_or_ties(self):
        self.assertEqual(
            self._route("電", {"ja": 0.20, "zh": 0.80}),
            ("zh", REASON_HANZI_KEEP_ZH),
        )
        self.assertEqual(
            self._route("電", {"ja": 0.40, "zh": 0.40}),
            ("zh", REASON_HANZI_KEEP_ZH),
        )

    def test_hanzi_missing_scores_stay_baseline(self):
        self.assertEqual(self._route("皮卡丘", {"ja": 0.9}), ("zh", REASON_HANZI_WITHOUT_KANA))
        self.assertEqual(self._route("皮卡丘", None), ("zh", REASON_HANZI_WITHOUT_KANA))
        self.assertEqual(
            self._route("皮卡丘", {"ja": float("nan"), "zh": 0.1}),
            ("zh", REASON_HANZI_WITHOUT_KANA),
        )

    def test_latin_en_ge_floor(self):
        scores = {"en": LATIN_EN_FLOOR, "ja": 0.99, "zh": 0.99}
        self.assertEqual(self._route("Pikachu", scores), ("en", REASON_LATIN_EN_GE_FLOOR))

    def test_latin_best_not_ahead_of_en(self):
        # best - en = 0.06 < 0.08, so EN even though JA leads ZH.
        scores = {"en": 0.30, "ja": 0.36, "zh": 0.10}
        self.assertLess(0.36 - 0.30, LATIN_BEST_OVER_EN)
        self.assertEqual(self._route("Charizard", scores), ("en", REASON_LATIN_BEST_NOT_AHEAD))

    def test_latin_best_separated_ja_and_zh(self):
        ja_scores = {"en": 0.10, "ja": 0.90, "zh": 0.10}
        self.assertGreaterEqual(0.90 - 0.10, LATIN_BEST_OVER_OTHER)
        self.assertEqual(self._route("Pikachu", ja_scores), ("ja", REASON_LATIN_BEST_SEPARATED))
        zh_scores = {"en": 0.10, "ja": 0.10, "zh": 0.90}
        self.assertEqual(self._route("Pikachu", zh_scores), ("zh", REASON_LATIN_BEST_SEPARATED))

    def test_latin_best_separated_exact_margins(self):
        # 0.40 - 0.30 is not < 0.08, and 0.40 - 0.35 clears 0.05, so JA wins.
        # (0.38 - 0.33 is 0.04999... and must not be used as a stand-in for 0.05.)
        scores = {"en": 0.30, "ja": 0.40, "zh": 0.35}
        self.assertFalse((0.40 - 0.30) < LATIN_BEST_OVER_EN)
        self.assertGreaterEqual(0.40 - 0.35, LATIN_BEST_OVER_OTHER)
        self.assertEqual(self._route("Abra", scores), ("ja", REASON_LATIN_BEST_SEPARATED))

    def test_latin_ja_zh_near_tie_stay_en(self):
        scores = {"en": 0.20, "ja": 0.40, "zh": 0.37}
        self.assertGreaterEqual(0.40 - 0.20, LATIN_BEST_OVER_EN)
        self.assertLess(0.40 - 0.37, LATIN_BEST_OVER_OTHER)
        self.assertEqual(self._route("Mew", scores), ("en", REASON_LATIN_JA_ZH_NEAR_TIE))

    def test_latin_tie_between_ja_and_zh_prefers_ja_then_near_tie_stays_en(self):
        # best = ja on a tie, other = zh, separation 0 -> near-tie stays EN.
        scores = {"en": 0.20, "ja": 0.50, "zh": 0.50}
        self.assertEqual(self._route("Mew", scores), ("en", REASON_LATIN_JA_ZH_NEAR_TIE))

    def test_latin_missing_score_stays_baseline(self):
        self.assertEqual(
            self._route("Pikachu", {"en": 0.01, "ja": 0.99}),
            ("en", REASON_DEFAULT_LATIN),
        )

    def test_every_reason_string_is_produced(self):
        samples = {
            REASON_CONTAINS_KANA: self._route("ピカ", {"en": 0.1, "ja": 0.1, "zh": 0.9}),
            REASON_HANZI_WITHOUT_KANA: self._route("皮", None),
            REASON_DEFAULT_LATIN: self._route("Pika", None),
            REASON_HANZI_JA_WINS: self._route("皮", {"ja": 0.50, "zh": 0.48}),
            REASON_HANZI_KEEP_ZH: self._route("皮", {"ja": 0.10, "zh": 0.80}),
            REASON_LATIN_EN_GE_FLOOR: self._route("Pika", {"en": 0.35, "ja": 0.99, "zh": 0.99}),
            REASON_LATIN_BEST_NOT_AHEAD: self._route("Pika", {"en": 0.30, "ja": 0.36, "zh": 0.10}),
            REASON_LATIN_BEST_SEPARATED: self._route("Pika", {"en": 0.10, "ja": 0.90, "zh": 0.10}),
            REASON_LATIN_JA_ZH_NEAR_TIE: self._route("Pika", {"en": 0.20, "ja": 0.40, "zh": 0.37}),
        }
        self.assertEqual(set(samples), set(ALL_REASONS))
        for reason, (lang, got) in samples.items():
            self.assertEqual(got, reason)
            self.assertIn(lang, {"en", "ja", "zh"})


class FlagOffTests(unittest.TestCase):
    def test_flag_off_routing_equals_baseline(self):
        """Scores that would flip the retuned rule must not change flag-off routing."""
        cases = [
            ("ピカチュウ", {"en": 0.0, "ja": 0.0, "zh": 1.0}),
            ("ぴかちゅう", {"en": 0.9, "ja": 0.0, "zh": 0.9}),
            ("ﾋﾟｶﾁｭｳ", {"en": 0.1, "ja": 0.1, "zh": 0.1}),
            ("皮卡丘", {"en": 0.10, "ja": 0.90, "zh": 0.10}),
            ("噴火龍", {"en": 0.10, "ja": 0.10, "zh": 0.90}),
            ("皮卡丘・噴火龍", {"ja": 0.80, "zh": 0.10}),
            ("Pikachu", {"en": 0.10, "ja": 0.90, "zh": 0.10}),
            ("Pikachu", {"en": 0.90, "ja": 0.10, "zh": 0.10}),
            ("Pikachu", {"en": 0.20, "ja": 0.40, "zh": 0.37}),
            ("", {"en": 0.0, "ja": 1.0, "zh": 0.0}),
            (None, {"en": 0.0, "ja": 1.0, "zh": 1.0}),
        ]
        for text, scores in cases:
            with self.subTest(text=text):
                self.assertEqual(
                    route_card_language(text, scores, enabled=False),
                    baseline_route(text),
                )
                self.assertEqual(
                    route_card_language(text, scores, enabled=None, env={}),
                    baseline_route(text),
                )

    def test_flag_off_apply_returns_same_payload_without_logging(self):
        payload = _payload("base1-58", 0.11)
        ja = _payload("ja-1", 0.91)
        with tempfile.TemporaryDirectory() as tmp:
            ja_path = Path(tmp) / "ja.json"
            ja_path.write_text("[]")
            registry = registry_from_env({"LANG_CATALOG_JA": str(ja_path)})
            self.assertFalse(registry.is_en_only())
            with self.assertNoLogs("cardflow.lang_router", level="INFO"):
                out = apply_language_route(
                    payload,
                    "Pikachu",
                    scores={"en": 0.11, "ja": 0.91, "zh": 0.05},
                    answers={"ja": ja},
                    registry=registry,
                    enabled=False,
                )
            self.assertIs(out, payload)
            self.assertNotIn("lang", payload)
            self.assertEqual(payload["tcgdexId"], "base1-58")


class ConfigTests(unittest.TestCase):
    def test_defaults_match_constants(self):
        config = load_config({})
        self.assertEqual(config.hanzi_ja_margin, HANZI_JA_MARGIN)
        self.assertEqual(config.latin_en_floor, LATIN_EN_FLOOR)
        self.assertEqual(config.latin_best_over_en, LATIN_BEST_OVER_EN)
        self.assertEqual(config.latin_best_over_other, LATIN_BEST_OVER_OTHER)
        self.assertEqual(config.min_hanzi_for_hanzi_branch, MIN_HANZI_FOR_HANZI_BRANCH)
        self.assertEqual(MIN_HANZI_FOR_HANZI_BRANCH, 1)
        self.assertEqual(
            (HANZI_JA_MARGIN, LATIN_EN_FLOOR, LATIN_BEST_OVER_EN, LATIN_BEST_OVER_OTHER),
            (0.02, 0.35, 0.08, 0.05),
        )

    def test_invalid_env_keeps_default(self):
        config = load_config({"LANG_ROUTER_HANZI_JA_MARGIN": "nope", "LANG_ROUTER_LATIN_EN_FLOOR": "nan"})
        self.assertEqual(config.hanzi_ja_margin, HANZI_JA_MARGIN)
        self.assertEqual(config.latin_en_floor, LATIN_EN_FLOOR)

    def test_override_changes_hanzi_decision(self):
        loose = LangRouterConfig(hanzi_ja_margin=0.5)
        scores = {"ja": 0.50, "zh": 0.48}
        self.assertEqual(
            route_card_language("皮卡丘", scores, enabled=True, config=loose),
            ("zh", REASON_HANZI_KEEP_ZH),
        )
        self.assertEqual(
            route_card_language("皮卡丘", scores, enabled=True, config=LangRouterConfig()),
            ("ja", REASON_HANZI_JA_WINS),
        )


class MinHanziTests(unittest.TestCase):
    def test_default_matches_existing_baseline(self):
        samples = ["ピカチュウ", "皮卡丘", "皮", "Pikachu", "皮カ", "", None]
        score_sets = [
            None,
            {"en": 0.10, "ja": 0.90, "zh": 0.10},
            {"en": 0.90, "ja": 0.10, "zh": 0.10},
            {"ja": 0.50, "zh": 0.48},
        ]
        for text in samples:
            self.assertEqual(baseline_route(text), baseline_route(text, 1))
            for scores in score_sets:
                with self.subTest(text=text, scores=scores):
                    self.assertEqual(
                        route_card_language(text, scores, enabled=True, env={}),
                        route_card_language(text, scores, enabled=True, config=LangRouterConfig()),
                    )
                    self.assertEqual(
                        route_card_language(text, scores, enabled=False, env={"LANG_ROUTER_MIN_HANZI": "4"}),
                        baseline_route(text),
                    )

    def test_min_hanzi_2_single_stray_stays_en_when_v2_on(self):
        env = {"LANG_ROUTER_V2": "1", "LANG_ROUTER_MIN_HANZI": "2"}
        self.assertEqual(load_config(env).min_hanzi_for_hanzi_branch, 2)
        stray = route_card_language("米", {"en": 0.90, "ja": 0.99, "zh": 0.10}, env=env)
        self.assertEqual(stray, ("en", REASON_LATIN_EN_GE_FLOOR))
        self.assertEqual(route_card_language("米", None, env=env), ("en", REASON_DEFAULT_LATIN))
        # Two hanzi still enter the hanzi branch.
        self.assertEqual(
            route_card_language("皮卡", {"ja": 0.10, "zh": 0.80}, env=env),
            ("zh", REASON_HANZI_KEEP_ZH),
        )
        # Kana still wins before the count.
        self.assertEqual(
            route_card_language("米ピ", {"en": 0.99, "ja": 0.01, "zh": 0.01}, env=env)[0],
            "ja",
        )

    def test_flag_off_ignores_min_hanzi(self):
        env = {"LANG_ROUTER_V2": "0", "LANG_ROUTER_MIN_HANZI": "2"}
        self.assertEqual(route_card_language("皮", env=env), ("zh", REASON_HANZI_WITHOUT_KANA))
        self.assertEqual(route_card_language("皮", env=env), baseline_route("皮"))
        configured = LangRouterConfig(min_hanzi_for_hanzi_branch=2)
        self.assertEqual(
            route_card_language("皮", enabled=False, config=configured),
            ("zh", REASON_HANZI_WITHOUT_KANA),
        )

    def test_invalid_min_hanzi_falls_back_to_1(self):
        for raw in ("0", "-3", "nope", "1.5", "nan", ""):
            config = load_config({"LANG_ROUTER_MIN_HANZI": raw})
            self.assertEqual(config.min_hanzi_for_hanzi_branch, 1, raw)
        self.assertEqual(load_config({}).min_hanzi_for_hanzi_branch, 1)


class ScriptPreferenceTests(unittest.TestCase):
    def test_traditional_simplified_tie_and_none(self):
        self.assertEqual(zh_script_preference("寶可夢"), "zh-tw")
        self.assertEqual(zh_script_preference("宝可梦"), "zh-Hans")
        self.assertEqual(zh_script_preference("電"), "zh-tw")
        self.assertEqual(zh_script_preference("电"), "zh-Hans")
        self.assertIsNone(zh_script_preference("電电"))
        self.assertIsNone(zh_script_preference("寶梦"))
        self.assertIsNone(zh_script_preference("皮卡丘"))
        self.assertIsNone(zh_script_preference("Pikachu"))
        self.assertIsNone(zh_script_preference(""))
        self.assertIsNone(zh_script_preference(None))
        self.assertEqual(zh_script_preference("寶夢电"), "zh-tw")

    def test_pairs_are_disjoint_single_chars(self):
        self.assertTrue(TRADITIONAL_CHARS.isdisjoint(SIMPLIFIED_CHARS))
        self.assertIn("寶", TRADITIONAL_CHARS)
        self.assertIn("宝", SIMPLIFIED_CHARS)
        self.assertNotIn("皮", TRADITIONAL_CHARS | SIMPLIFIED_CHARS)
        self.assertGreater(len(TRADITIONAL_CHARS), 20)

    def test_id_prefixes(self):
        self.assertEqual(zh_id_prefix("zh-Hans"), "zh-Hans_")
        self.assertEqual(zh_id_prefix("zh-tw"), "zh-tw_")
        self.assertIsNone(zh_id_prefix(None))
        self.assertIsNone(zh_id_prefix("zh"))


class CatalogRegistryTests(unittest.TestCase):
    def test_en_only_is_noop(self):
        registry = registry_from_env({})
        self.assertTrue(registry.is_en_only())
        self.assertEqual(registry.configured_langs(), ("en",))
        en = {"tcgdexId": "base1-58"}
        ja = {"tcgdexId": "ja-1"}
        self.assertIs(registry.choose("ja", {"en": en, "ja": ja}, "ピカチュウ"), en)
        self.assertIs(registry.choose("zh", {"en": en, "zh": {"tcgdexId": "zh-1"}}, "皮卡丘"), en)
        missing = Path("/no/such/lang-catalog-ja.json")
        self.assertTrue(registry_from_env({"LANG_CATALOG_JA": str(missing)}).is_en_only())

    def test_configured_ja_selects_ja_answer_without_reading_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            ja_path = Path(tmp) / "ja.json"
            secret = "catalog-bytes-must-not-leak"
            ja_path.write_text(secret)
            registry = registry_from_env({"LANG_CATALOG_JA": str(ja_path)})
            self.assertEqual(registry.configured_langs(), ("en", "ja"))
            en = {"tcgdexId": "en-1"}
            ja = {"tcgdexId": "ja-1"}
            self.assertIs(registry.choose("ja", {"en": en, "ja": ja}), ja)
            self.assertIs(registry.choose("en", {"en": en, "ja": ja}), en)
            self.assertIs(registry.choose("ja", {"en": en}), en)
            self.assertNotIn(secret, str(registry.choose("ja", {"en": en, "ja": ja})))

    def test_zh_script_catalogs(self):
        with tempfile.TemporaryDirectory() as tmp:
            hans = Path(tmp) / "hans.json"
            tw = Path(tmp) / "tw.json"
            hans.write_text("[]")
            tw.write_text("[]")
            registry = registry_from_env(
                {"LANG_CATALOG_ZH_HANS": str(hans), "LANG_CATALOG_ZH_TW": str(tw)}
            )
            self.assertEqual(registry.configured_langs(), ("en", "zh"))
            en = {"id": "en"}
            hans_ans = {"id": "hans"}
            tw_ans = {"id": "tw"}
            answers = {"en": en, "zh-Hans": hans_ans, "zh-tw": tw_ans}
            self.assertIs(registry.choose("zh", answers, "宝可梦"), hans_ans)
            self.assertIs(registry.choose("zh", answers, "寶可夢"), tw_ans)
            # No script preference and no generic ZH catalog: stay on EN.
            self.assertIs(registry.choose("zh", answers, "皮卡丘"), en)
            only_tw = CatalogRegistry(zh_tw_path=str(tw))
            self.assertIs(only_tw.choose("zh", answers, "宝可梦"), en)

    def test_apply_en_only_keeps_payload_when_flag_on(self):
        payload = _payload("base1-58", 0.11)
        ja = _payload("ja-1", 0.91)
        out = apply_language_route(
            payload,
            "Pikachu",
            scores={"en": 0.11, "ja": 0.91, "zh": 0.05},
            answers={"ja": ja},
            registry=registry_from_env({}),
            enabled=True,
        )
        self.assertIs(out, payload)

    def test_apply_flag_on_uses_ja_catalog_answer(self):
        payload = _payload("base1-58", 0.11)
        ja = _payload("ja-1", 0.91)
        with tempfile.TemporaryDirectory() as tmp:
            ja_path = Path(tmp) / "ja.json"
            ja_path.write_text("[]")
            registry = registry_from_env({"LANG_CATALOG_JA": str(ja_path)})
            out = apply_language_route(
                payload,
                "Pikachu",
                scores={"en": 0.11, "ja": 0.91, "zh": 0.05},
                answers={"ja": ja},
                registry=registry,
                enabled=True,
            )
        self.assertEqual(out["tcgdexId"], "ja-1")
        self.assertEqual(out["lang"], "ja")
        self.assertEqual(out["langReason"], REASON_LATIN_BEST_SEPARATED)
        self.assertEqual(out["reason"], "accepted")
        self.assertNotIn("lang", payload)
        self.assertEqual(ja.get("lang"), None)

    def test_apply_reads_top1_similarity_from_catalog_answers(self):
        payload = _payload("base1-58", 0.11)
        ja = _payload("ja-1", 0.91)
        zh = _payload("zh-1", 0.05)
        with tempfile.TemporaryDirectory() as tmp:
            ja_path = Path(tmp) / "ja.json"
            ja_path.write_text("[]")
            registry = registry_from_env({"LANG_CATALOG_JA": str(ja_path)})
            out = apply_language_route(
                payload,
                "Abra",
                answers={"ja": ja, "zh": zh},
                registry=registry,
                enabled=True,
            )
        self.assertEqual(out["langReason"], REASON_LATIN_BEST_SEPARATED)
        self.assertEqual(out["tcgdexId"], "ja-1")


class ScriptOcrLogicTests(unittest.TestCase):
    def test_kana_ranges_match_the_router(self):
        from lang_router import _is_hanzi, _is_kana

        for ch in ("ピ", "ぴ", "ﾋ", "ー", "・", "米", "电"):
            self.assertEqual(_is_kana(ch), is_kana(ch), ch)
            self.assertEqual(_is_hanzi(ch), is_hanzi(ch), ch)
        self.assertFalse(is_kana("・"))
        self.assertTrue(is_hanzi("米"))

    def test_one_char_false_hits_dropped_and_real_kana_routes_ja(self):
        false_hits = [
            {"text": "米", "score": 0.99},
            {"text": "本", "score": 0.95},
            {"text": "水", "score": 0.91},
            {"t": "ナ", "s": 0.99},
            {"text": "ナッシー", "score": 0.29},
        ]
        self.assertFalse(has_kana(false_hits))
        strong_en = {"en": 0.9, "ja": 0.1, "zh": 0.1}
        for word in ("ナッシー", "ミュウツー", "にげる"):
            boxes = [*false_hits, {"text": word, "score": 0.9}]
            self.assertTrue(has_kana(boxes), word)
            text = router_text_from_boxes("Exeggutor", boxes)
            self.assertIn(word, text)
            lang, reason = route_card_language(text, strong_en, enabled=True)
            self.assertEqual((lang, reason), ("ja", REASON_CONTAINS_KANA), word)

    def test_without_kana_v2_latin_and_hanzi_unchanged(self):
        noise = [
            {"text": "米", "score": 0.99},
            {"text": "本", "score": 0.99},
            {"text": "水", "score": 0.99},
            {"text": "本水", "score": 0.2},
        ]
        latin_scores = {"en": 0.10, "ja": 0.90, "zh": 0.10}
        hanzi_scores = {"en": 0.10, "ja": 0.50, "zh": 0.48}
        for client, scores in (("Pikachu", latin_scores), ("皮卡丘", hanzi_scores)):
            merged = router_text_from_boxes(client, noise)
            self.assertEqual(merged, client)
            self.assertEqual(
                route_card_language(merged, scores, enabled=True),
                route_card_language(client, scores, enabled=True),
            )

    def test_script_flag_off_keeps_payload_and_skips_ocr(self):
        payload = _payload("base1-58", 0.42)
        calls: list[int] = []

        def recognize(_image):
            calls.append(1)
            return [{"text": "ナッシー", "score": 0.99}]

        for env in (
            {},
            {"LANG_SCRIPT_OCR_V5": "1"},
            {"LANG_ROUTER_V2": "0", "LANG_SCRIPT_OCR_V5": "1"},
            {"LANG_ROUTER_V2": "1", "LANG_SCRIPT_OCR_V5": "0"},
        ):
            with self.subTest(env=env):
                calls.clear()
                text = ocr_text_for_match("Pikachu", object(), env=env, recognize=recognize)
                self.assertEqual(text, "Pikachu")
                self.assertEqual(calls, [])
                if not lang_router_v2_enabled(env):
                    continue
                routed = apply_language_route(
                    payload,
                    text,
                    scores={"en": 0.42},
                    registry=registry_from_env({}),
                    enabled=True,
                    env=env,
                )
                self.assertIs(routed, payload)

        both = {"LANG_ROUTER_V2": "1", "LANG_SCRIPT_OCR_V5": "1"}
        text = ocr_text_for_match("Pikachu", object(), env=both, recognize=recognize)
        self.assertEqual(calls, [1])
        self.assertIn("ナッシー", text)
        routed = route_card_language(text, {"en": 0.9, "ja": 0.1, "zh": 0.1}, enabled=True)
        self.assertEqual(routed, ("ja", REASON_CONTAINS_KANA))

    def test_missing_model_falls_back_without_raising(self):
        import script_ocr_v5

        script_ocr_v5._missing_logged = False
        env = {
            "LANG_ROUTER_V2": "1",
            "LANG_SCRIPT_OCR_V5": "1",
            "LANG_OCR_V5_REC": "/no/such/ppocrv5-mobile-rec.onnx",
            "LANG_OCR_V5_DICT": "/no/such/ppocrv5_dict.txt",
        }
        self.assertIsNone(resolve_v5_files(env))
        with self.assertLogs("cardflow.script_ocr_v5", level="WARNING") as captured:
            first = recognize_boxes(object(), env=env)
            second = recognize_boxes(object(), env=env)
        self.assertIsNone(first)
        self.assertIsNone(second)
        self.assertEqual(len(captured.output), 1)
        text = ocr_text_for_match("皮卡丘", object(), env=env)
        self.assertEqual(text, "皮卡丘")
        self.assertEqual(
            route_card_language(text, {"ja": 0.1, "zh": 0.8}, enabled=True),
            route_card_language("皮卡丘", {"ja": 0.1, "zh": 0.8}, enabled=True),
        )

        def boom(_image, _rec, _dict):
            raise RuntimeError("onnxruntime missing")

        script_ocr_v5._missing_logged = False
        with tempfile.TemporaryDirectory() as tmp:
            rec = Path(tmp) / "ppocrv5-mobile-rec.onnx"
            dictionary = Path(tmp) / "ppocrv5_dict.txt"
            rec.write_bytes(b"not-a-model")
            dictionary.write_text("x\n")
            present = {
                "LANG_OCR_V5_REC": str(rec),
                "LANG_OCR_V5_DICT": str(dictionary),
            }
            with self.assertLogs("cardflow.script_ocr_v5", level="WARNING"):
                self.assertIsNone(recognize_boxes(object(), env=present, runner=boom))

    def test_script_flag_values_and_index_fallback_dir(self):
        self.assertFalse(script_ocr_v5_enabled({}))
        self.assertFalse(script_ocr_v5_enabled({"LANG_SCRIPT_OCR_V5": "0"}))
        self.assertTrue(script_ocr_v5_enabled({"LANG_SCRIPT_OCR_V5": "on"}))
        with tempfile.TemporaryDirectory() as tmp:
            index = Path(tmp) / "openclip-index"
            index.mkdir()
            ocr_dir = Path(tmp) / "ocr-v5"
            ocr_dir.mkdir()
            rec = ocr_dir / "ppocrv5-mobile-rec.onnx"
            dictionary = ocr_dir / "ppocrv5_dict.txt"
            rec.write_bytes(b"x")
            dictionary.write_text("dict\n")
            found = resolve_v5_files({"LIVE_IDENTITY_INDEX": str(index)})
            self.assertEqual(found, (rec, dictionary))


class ServeWireTests(unittest.TestCase):
    def test_serve_guards_the_router_with_the_flag(self):
        serve = (ROOT / "serve.py").read_text()
        self.assertIn("LANG_ROUTER_V2", serve)
        guard = serve.index("if not lang_router_v2_enabled():")
        call = serve.index("apply_language_route(")
        self.assertLess(guard, call)
        # Flag-off return happens before any router call.
        self.assertIn("return payload", serve[guard:call])
        ocr_call = serve.index("ocr_text_for_match(")
        self.assertLess(guard, ocr_call)
        self.assertLess(ocr_call, call)
        self.assertIn("return payload", serve[guard:ocr_call])
        self.assertIn("LANG_SCRIPT_OCR_V5", serve)

    def test_unset_flags_import_start_and_match_matches_main(self):
        """Unset flags: sidecar imports, starts, and /v1/match matches main.

        Both LANG_ROUTER_V2 and LANG_SCRIPT_OCR_V5 stay unset. startup() must
        return, /health stays the no-model shape, and a kana OCR crop that the
        retuned router would send to JA still returns the English payload main
        builds (no lang keys, router and script OCR not called).
        """
        try:
            import numpy  # noqa: F401
            from PIL import Image
            import cv2  # noqa: F401
        except ImportError as exc:
            self.skipTest(f"sidecar import deps missing: {exc}")

        saved_env = {
            key: os.environ.get(key)
            for key in ("LANG_ROUTER_V2", "LANG_SCRIPT_OCR_V5", "LIVE_IDENTITY_INDEX", "LIVE_IDENTITY_TOKEN")
        }
        stubbed: list[str] = []
        for key in ("LANG_ROUTER_V2", "LANG_SCRIPT_OCR_V5", "LIVE_IDENTITY_TOKEN"):
            os.environ.pop(key, None)
        # Missing index is the same no-model boot main uses when the volume is empty.
        os.environ["LIVE_IDENTITY_INDEX"] = "/no/such/live-identity-index"
        try:
            stubbed = _install_sidecar_import_stubs()
            sys.modules.pop("serve", None)
            import serve

            self.assertFalse(lang_router_v2_enabled())
            self.assertFalse(script_ocr_v5_enabled())
            self.assertIsNone(os.environ.get("LANG_ROUTER_V2"))
            self.assertIsNone(os.environ.get("LANG_SCRIPT_OCR_V5"))

            serve.startup()
            health = serve.health()
            self.assertEqual(health.status_code, 200)
            self.assertFalse(health.body["ok"])
            self.assertFalse(health.body["ready"])
            self.assertFalse(health.body["modelsPresent"])
            self.assertFalse(health.body["fusionLoaded"])
            self.assertFalse(health.body["printRerank"])
            self.assertEqual(health.body["service"], "cardflow-live-identity")
            self.assertEqual(health.body["error"], "LIVE_IDENTITY_INDEX missing")

            crop = _png_crop()
            with self.assertRaises(serve.HTTPException) as not_ready:
                asyncio.run(_post_match(serve, crop, ocr="ピカチュウ"))
            self.assertEqual(not_ready.exception.status_code, 503)
            self.assertEqual(not_ready.exception.detail, "LIVE_IDENTITY_INDEX missing")

            class _Model:
                accept = 0.68
                margin = 0.02
                last_boosted = None

                def match(self, image, name_tokens=None, collector_tokens=None):
                    return (
                        [
                            {"tcgdexId": "base1-58", "name": "Pikachu", "similarity": 0.91},
                            {"tcgdexId": "base1-4", "name": "Charizard", "similarity": 0.40},
                        ],
                        {"embedMs": 1.25},
                    )

            serve._trained_model = _Model()
            serve._pipeline = "trained_dinov2"
            serve._ready_error = None
            serve._print_rerank = None
            # Kana in the client OCR selects JA when the router is on.
            self.assertEqual(
                route_card_language("ピカチュウ", {"en": 0.91, "ja": 0.99, "zh": 0.1}, enabled=True)[0],
                "ja",
            )
            ocr_calls: list[int] = []
            route_calls: list[int] = []

            def _ocr_must_not_run(*_args, **_kwargs):
                ocr_calls.append(1)
                raise AssertionError("script OCR ran with LANG_SCRIPT_OCR_V5 unset")

            def _route_must_not_run(*_args, **_kwargs):
                route_calls.append(1)
                raise AssertionError("language router ran with LANG_ROUTER_V2 unset")

            serve.ocr_text_for_match = _ocr_must_not_run
            serve.apply_language_route = _route_must_not_run
            with self.assertNoLogs("cardflow.lang_router", level="DEBUG"), self.assertNoLogs(
                "cardflow.script_ocr_v5", level="DEBUG"
            ):
                response = asyncio.run(_post_match(serve, crop, ocr="ピカチュウ", name="Pikachu"))
            self.assertEqual(ocr_calls, [])
            self.assertEqual(route_calls, [])
            self.assertEqual(response.status_code, 200)
            body = dict(response.body)
            timings = body.pop("timings")
            self.assertEqual(
                set(body),
                {
                    "ok",
                    "pipeline",
                    "accepted",
                    "reason",
                    "orb",
                    "tcgdexId",
                    "similarity",
                    "margin",
                    "warped",
                    "candidates",
                },
            )
            self.assertEqual(
                body,
                {
                    "ok": True,
                    "pipeline": "trained_dinov2",
                    "accepted": True,
                    "reason": "accepted",
                    "orb": "not_applicable",
                    "tcgdexId": "base1-58",
                    "similarity": 0.91,
                    "margin": 0.51,
                    "warped": False,
                    "candidates": [
                        {"tcgdexId": "base1-58", "name": "Pikachu", "similarity": 0.91},
                        {"tcgdexId": "base1-4", "name": "Charizard", "similarity": 0.40},
                    ],
                },
            )
            self.assertNotIn("lang", response.body)
            self.assertNotIn("langReason", response.body)
            for key in ("decodeMs", "warpMs", "totalMs", "embedMs", "rerankMs", "orbMs"):
                self.assertIn(key, timings)
            # Both live return sites go through the same flag guard.
            source = (ROOT / "serve.py").read_text()
            self.assertEqual(source.count("return JSONResponse(_apply_lang_router("), 2)
        finally:
            sys.modules.pop("serve", None)
            for name in stubbed:
                sys.modules.pop(name, None)
            for key, value in saved_env.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value

    def test_live_wiring_score_rules_and_flag_off(self):
        """serve.py forwards only the English top-1.

        With v2 on, a Latin or hanzi crop whose JA/ZH scores would leave English
        stays on the baseline, because those scores are not passed. With v2 off,
        the payload is returned as-is and the router is not called. The same
        texts do take the score branch when en, ja, and zh are all present.
        """
        try:
            import numpy  # noqa: F401
            from PIL import Image  # noqa: F401
            import cv2  # noqa: F401
        except ImportError as exc:
            self.skipTest(f"sidecar import deps missing: {exc}")

        keys = ("LANG_ROUTER_V2", "LANG_SCRIPT_OCR_V5", "LIVE_IDENTITY_INDEX", "LIVE_IDENTITY_TOKEN")
        saved_env = {key: os.environ.get(key) for key in keys}
        stubbed: list[str] = []
        for key in ("LANG_ROUTER_V2", "LANG_SCRIPT_OCR_V5", "LIVE_IDENTITY_TOKEN"):
            os.environ.pop(key, None)
        os.environ["LIVE_IDENTITY_INDEX"] = "/no/such/live-identity-index"
        try:
            stubbed = _install_sidecar_import_stubs()
            sys.modules.pop("serve", None)
            import serve

            payload = _payload("base1-58", 0.10)
            self.assertFalse(lang_router_v2_enabled())
            calls: list[dict] = []

            def _spy(body, text, **kwargs):
                calls.append({"text": text, "scores": kwargs.get("scores")})
                return apply_language_route(body, text, **kwargs)

            serve.apply_language_route = _spy
            untouched = serve._apply_lang_router(payload, "Pikachu", None, None, None)
            self.assertIs(untouched, payload)
            self.assertEqual(calls, [])
            self.assertEqual(serve._en_top_score(payload), {"en": 0.10})
            self.assertEqual(set(serve._en_top_score(payload)), {"en"})

            os.environ["LANG_ROUTER_V2"] = "1"
            self.assertTrue(lang_router_v2_enabled())
            latin = serve._apply_lang_router(dict(payload), "Pikachu", None, None, None)
            hanzi = serve._apply_lang_router(dict(payload), "皮卡丘", None, None, None)
            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0]["scores"], {"en": 0.10})
            self.assertEqual(calls[1]["scores"], {"en": 0.10})
            self.assertEqual(latin["tcgdexId"], "base1-58")
            self.assertNotIn("lang", latin)
            self.assertEqual(hanzi["tcgdexId"], "base1-58")
            # Missing ja/zh keeps the baseline. Full scores take the score branch.
            self.assertEqual(
                route_card_language("Pikachu", calls[0]["scores"], enabled=True),
                ("en", REASON_DEFAULT_LATIN),
            )
            self.assertEqual(
                route_card_language("皮卡丘", calls[1]["scores"], enabled=True),
                ("zh", REASON_HANZI_WITHOUT_KANA),
            )
            full = {"en": 0.10, "ja": 0.90, "zh": 0.10}
            self.assertEqual(
                route_card_language("Pikachu", full, enabled=True),
                ("ja", REASON_LATIN_BEST_SEPARATED),
            )
            self.assertEqual(
                route_card_language("皮卡丘", full, enabled=True),
                ("ja", REASON_HANZI_JA_WINS),
            )
        finally:
            sys.modules.pop("serve", None)
            for name in stubbed:
                sys.modules.pop(name, None)
            for key, value in saved_env.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value

    def test_image_copies_router_module(self):
        docker = (ROOT / "Dockerfile").read_text()
        copied = docker.split("COPY --chown=app:app", 1)[1].split("reranker", 1)[0]
        for name in ("lang_router.py", "script_ocr_logic.py", "script_ocr_v5.py"):
            self.assertIn(name, copied)
        self.assertIn("onnxruntime", docker)
        self.assertIn("rapidocr-onnxruntime==1.2.3", docker)
        self.assertNotIn("|onnxruntime)", docker)
        workflow = (ROOT.parents[1] / ".github" / "workflows" / "ci.yml").read_text()
        self.assertIn("test_lang_router.py", workflow)


class _NoGrad:
    def __enter__(self):
        return None

    def __exit__(self, *_args):
        return False


def _install_sidecar_import_stubs() -> list[str]:
    """Stand-ins for the ML stack so serve.py can import with flags off."""
    installed: list[str] = []

    def add(name: str, module: types.ModuleType) -> None:
        sys.modules[name] = module
        installed.append(name)

    torch = types.ModuleType("torch")
    nn = types.ModuleType("torch.nn")
    functional = types.ModuleType("torch.nn.functional")

    class _TorchModule:
        pass

    nn.Module = _TorchModule
    torch.nn = nn
    torch.nn.functional = functional

    class _Cuda:
        @staticmethod
        def is_available() -> bool:
            return False

    torch.cuda = _Cuda()
    torch.backends = types.SimpleNamespace(mps=types.SimpleNamespace(is_available=lambda: False))
    torch.device = lambda name="cpu": name
    torch.no_grad = _NoGrad
    add("torch", torch)
    add("torch.nn", nn)
    add("torch.nn.functional", functional)

    hnsw = types.ModuleType("hnswlib")

    class _Index:
        pass

    hnsw.Index = _Index
    add("hnswlib", hnsw)
    add("open_clip", types.ModuleType("open_clip"))
    add("timm", types.ModuleType("timm"))
    add("uvicorn", types.ModuleType("uvicorn"))

    fastapi = types.ModuleType("fastapi")
    responses = types.ModuleType("fastapi.responses")

    class JSONResponse:
        def __init__(self, content=None, status_code: int = 200, **_kwargs):
            self.body = content
            self.status_code = status_code

    class HTTPException(Exception):
        def __init__(self, status_code: int, detail: str | None = None):
            super().__init__(detail)
            self.status_code = status_code
            self.detail = detail

    class _App:
        def __init__(self, **_kwargs):
            self.routes: dict = {}

        def post(self, path: str):
            def deco(fn):
                self.routes[("POST", path)] = fn
                return fn

            return deco

        def get(self, path: str):
            def deco(fn):
                self.routes[("GET", path)] = fn
                return fn

            return deco

        def on_event(self, _event: str):
            def deco(fn):
                return fn

            return deco

    def _unused(default=None, **_kwargs):
        return default

    class UploadFile:
        pass

    fastapi.FastAPI = _App
    fastapi.File = _unused
    fastapi.Form = _unused
    fastapi.Header = _unused
    fastapi.HTTPException = HTTPException
    fastapi.UploadFile = UploadFile
    responses.JSONResponse = JSONResponse
    fastapi.responses = responses
    add("fastapi", fastapi)
    add("fastapi.responses", responses)
    return installed


def _png_crop():
    from PIL import Image

    image = Image.new("RGB", (8, 8), (220, 20, 20))
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    raw = buf.getvalue()

    class _Crop:
        async def read(self) -> bytes:
            return raw

    return _Crop()


async def _post_match(serve, crop, ocr: str | None = None, name: str | None = None):
    return await serve.match(
        crop=crop,
        name=name,
        quad=None,
        names=None,
        number=None,
        numbers=None,
        ocr=ocr,
        authorization=None,
        x_cardflow_token=None,
    )


if __name__ == "__main__":
    unittest.main(verbosity=2)
