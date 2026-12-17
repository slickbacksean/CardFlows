# PokeSniper livestream identity — trained DINOv2-S or OpenCLIP

**Primary (ship)**: three-model DINOv2 fusion `r18h×2 + d + e` when `TRAINED_MODEL_FUSION` and the H/D/E vars are set (`(2h+d+e)/4`, OCR boosts 0.15/0.10, accept 0.68, margin 0.02, optional printing rerank at `p>0.9`).  
**Rollback**: single `TRAINED_MODEL_WEIGHTS` / `_CAT_*` (accept/margin unchanged).  
**Fallback**: OpenCLIP ViT-B/32 + HNSW cosine search.

Env vars: [docs/RELEASE_ENV.md](../../docs/RELEASE_ENV.md) (live identity sidecar) and [docs/RAILWAY_VOLUME_SETUP.md](../../docs/RAILWAY_VOLUME_SETUP.md) (upload `bundle/` to the volume; keep relative paths). Weights, catalogs, `fam.json`, and `hr_cat/` are not in this repo.

OpenCLIP pipeline inspired by [t-sinclair2500/pokemon-scanner](https://github.com/t-sinclair2500/pokemon-scanner) (**MIT**).

PokeSniper does **not** vendor that repo. Index keys are English **`tcgdex_id`** (TCGdex art), not pokemontcg.io ids. PokéCollector Gemini is never used here.

## Trained Model (Recommended)

The trained DINOv2-S model delivers **+4.5pp improvement on streams** (0.79 → 0.835) and **+10pp on eBay** (0.69 → 0.79) when combined with temporal voting + OCR pooling.

### Setup

1. **Upload model files** to Railway volume (see `docs/RAILWAY_VOLUME_SETUP.md`):
   - `b1_best.pt`: PyTorch checkpoint (~148 MB)
   - `cat_full_b1.npy`: Full-card catalog embeddings
   - `cat_art_b1.npy`: Art-crop catalog embeddings
   - `cat_ids.json`: TCGdex ID mapping

2. **Set environment variables**:
   ```bash
   TRAINED_MODEL_WEIGHTS=/data/trained-model/b1_best.pt
   TRAINED_MODEL_CAT_FULL=/data/trained-model/cat_full_b1.npy
   TRAINED_MODEL_CAT_ART=/data/trained-model/cat_art_b1.npy
   TRAINED_MODEL_CAT_IDS=/data/trained-model/cat_ids.json
   TRAINED_MODEL_ACCEPT=0.68   # Optional: similarity threshold
   TRAINED_MODEL_MARGIN=0.02   # Optional: min margin
   ```

3. **Deploy**: The sidecar will use the trained model if all files are available, otherwise falls back to OpenCLIP.

4. **Verify**: Check `/health` → `"pipeline": "trained_dinov2"`

### Architecture

- **Backbone**: DINOv2-S (vit_small_patch14_dinov2.lvd142m)
- **Training**: Last 8 blocks + norm unfrozen
- **Head**: Residual linear (384→384, zero-init): `x + A(x)`, L2 normalize
- **Matching**: Average of full-card + art-crop cosine similarities
- **Name pooling**: Max score per card name (handles reprints)

See `trained_dinov2.py` for implementation details.

## OpenCLIP (Fallback)

```bash
cd services/live-identity-openclip
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

# Smoke index (tiny fixture — enough to wire the API):
python scripts/build_smoke_index.py

# Full English index in set-grouped batches (~2000 cards each; resumable; gitignored):
# python scripts/build_tcgdex_batches.py plan      # groups whole sets in release order
# python scripts/build_tcgdex_batches.py build --next   # or: build 3 4; retries skipped art in slower passes
# python scripts/build_tcgdex_batches.py status
# python scripts/build_tcgdex_batches.py merge [--partial]   # -> data/index
#
# Quick single-shot index (small passes only; Pocket art is always excluded):
# python scripts/build_tcgdex_index.py --out data/index --limit 300 --sets base1,base2,base3,base4

export LIVE_IDENTITY_INDEX="$(pwd)/data/smoke-index"
# optional: export LIVE_IDENTITY_TOKEN=dev-shared-secret
python serve.py
```

Or from the repo root: `pnpm live-identity:up` (detached; logs to `live-identity.log`; waits up to `LIVE_IDENTITY_WAIT_SECS`, default 240, for model load).

Health: `GET http://127.0.0.1:8092/health` (includes the active `accept` / `margin` gate)  
Match: `POST http://127.0.0.1:8092/v1/match` multipart field `crop` (JPEG/PNG of the card region)

Accept gate: top-1 similarity ≥ `LIVE_IDENTITY_ACCEPT` (default `0.86`) **and** top-1 − top-2 ≥ `LIVE_IDENTITY_MARGIN` (default `0.02`). A near-tie is re-ranked with ORB inliers when a local reference image exists (`LIVE_IDENTITY_REF_DIR`, or `images/` next to the index, or `../images`). Missing OpenCV or a missing image keeps the cosine order. Responses carry `reason`: `accepted`, `below_threshold`, or `ambiguous`, plus `orb`: `orb` or `cosine`. `/health` reports `matchP50Ms` and `matchP95Ms` for recent matches. Re-tune on the built index with `python scripts/eval_accept.py`.

## Card language router (off by default)

`LANG_ROUTER_V2` defaults **off** (unset or `0`). While it is off, `POST /v1/match` is unchanged and still answers from the single live catalog. Do not set this in Railway or production: a leave-one-seller-out refit of the thresholds is not stable yet.

`LANG_ROUTER_V2=1` retunes catalog choice from OCR script plus each catalog's top-1 raw cosine (`en` / `ja` / `zh`). Optional paths `LANG_CATALOG_JA`, `LANG_CATALOG_ZH`, `LANG_CATALOG_ZH_HANS`, and `LANG_CATALOG_ZH_TW` register extra catalogs (not loaded from git). If only English is configured, the registry is a no-op and the match body stays the English answer. An optional raw OCR form field `ocr` is read only when the flag is on. Thresholds stay `LANG_ROUTER_HANZI_JA_MARGIN` 0.02, `LANG_ROUTER_LATIN_EN_FLOOR` 0.35, `LANG_ROUTER_LATIN_BEST_OVER_EN` 0.08, `LANG_ROUTER_LATIN_BEST_OVER_OTHER` 0.05. `LANG_ROUTER_MIN_HANZI` defaults to 1 (one hanzi still enters the hanzi branch). The live match passes only the English top-1 cosine; JA and ZH catalog matrices are not loaded, so those score branches stay on the baseline.

`LANG_SCRIPT_OCR_V5` also defaults **off** and must stay off in Railway and production. It does nothing unless `LANG_ROUTER_V2=1`. With both on, the sidecar OCRs the warped crop (3× cubic upscale) using RapidOCR's bundled `ch_PP-OCRv3_det` and a PP-OCRv5 mobile recognizer. Kana in the kept boxes selects JA through the existing v2 rule. No kana leaves the client OCR text alone (no hanzi-without-kana override). Box score minimum is 0.3, and a box with exactly one CJK character is ignored.

The v5 files are not in git. Set `LANG_OCR_V5_REC` and `LANG_OCR_V5_DICT`, or place `ppocrv5-mobile-rec.onnx` and `ppocrv5_dict.txt` in `$LIVE_IDENTITY_INDEX/../ocr-v5/` or `/data/trained-model/ocr-v5/`. If those files or onnxruntime are missing, the sidecar logs once and uses the client OCR text.

## Wire into PokeSniper API

```bash
# apps/api/.env
CARD_FLOW_LIVE_IDENTITY_OPENCLIP_URL=http://127.0.0.1:8092
CARD_FLOW_LIVE_IDENTITY_OPENCLIP_TOKEN=dev-shared-secret   # if set on the sidecar
```

When the URL is set and the mobile/native path posts `identityCropJpeg`, `/v1/livestream/identify` prefers this sidecar (trained model or OpenCLIP). Otherwise it keeps the RGB pHash index.

CI stays on pHash fixtures / mocks. Fail soft: sidecar down → pHash (or unidentified).

## Testing

Run unit tests with tiny random model (no real weights needed):
```bash
pytest test_trained_dinov2.py -v
python test_ship_scanner.py   # fusion math, rerank p>0.9, missing-file fallback
python test_lang_router.py    # EN/JA/ZH router branches; flag off matches baseline
```

## ONNX Export (Optional)

For faster inference and lower memory:
```bash
python scripts/export_onnx.py \
  --weights /path/to/b1_best.pt \
  --output b1_dinov2.onnx \
  --check \
  --benchmark
```

Benefits:
- ~30-50% smaller file size
- ~20-40% faster inference
- Lower memory footprint
- Better CPU optimization

See `scripts/export_onnx.py` for details.
## Straightened crops (warp before matching)

When the phone sends `quad` (8 numbers: the card's TL, TR, BR, BL corners in the
crop's pixel space; iOS Vision only today), `/v1/match` warps the crop to a
63:88 image (`warp.py`) before embedding. A missing, malformed, or implausible
quad keeps the old upright crop. `LIVE_IDENTITY_WARP=0` turns warping off.
Android's Sobel detector has no corners, so Android stays on the upright crop.

- `python scripts/test_warp.py` checks the warp.
- `python scripts/eval_warp.py --index data/index --high data/eval/high` is a
  synthetic OpenCLIP before/after on tilted stream-style frames (PR 35).
- `python scripts/eval_recorded_stream.py` is the P0-13 recorded-stream eval:
  4-corner warp recovery on a multi-card stream, one match per card. It does
  not need the OpenCLIP index. CI fails if the match rate is below 90%.

## Debug timing

Every `/v1/match` response carries `timings` (decode, warp, embed, search, orb,
total ms) and `warped`. The API logs and aggregates per-stage timings only when
started with `CARD_FLOW_LIVESTREAM_TIMING=1`; then `pnpm livestream:timing`
prints p50/p95 per stage plus the accept rate. The phone logs its own stages
(detect, pull, upload, total) only with `EXPO_PUBLIC_CARD_FLOW_LIVESTREAM_TIMING=1`.
Both are off by default.
