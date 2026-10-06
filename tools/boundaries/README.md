# Local tiered transcription and optional semantic annotation

Install in a separate environment using Python 3.12. The tested macOS arm64 dependency snapshot is `requirements-tested-macos.txt` (FunASR 1.4.14, torch/torchaudio 2.8.0). Other OS/architectures need compatible PyTorch wheels and their own validation. Installation is separate from the server's npm dependencies.

```sh
python3.12 -m venv /absolute/path/abs-asr-venv
/absolute/path/abs-asr-venv/bin/python -m pip install -r tools/boundaries/requirements-tested-macos.txt
/absolute/path/abs-asr-venv/bin/python tools/boundaries/download-tiered-asr-models.py --models-root /absolute/path/abs-models
```

The downloader verifies every file against pinned official repository metadata. Model weights can be resumed from the official ModelScope mirror but must match the complete pinned Hugging Face SHA256. Repository Python code is excluded. It preserves mismatching files for inspection and bounds retries at three. Review model licenses before uses beyond local research: SenseVoiceSmall uses the FunASR model license; the Paraformer HF model card states Apache 2.0. No weights are bundled in the application or this source delivery.

Provide these environment variables **before starting your isolated server**:

```sh
export ABS_BOUNDARY_FUNASR_PYTHON=/absolute/path/abs-asr-venv/bin/python
export ABS_BOUNDARY_FUNASR_WORKER=/absolute/path/server/tools/boundaries/local-funasr-transcribe.py
export ABS_BOUNDARY_FUNASR_MODELS=/absolute/path/abs-models
```

Use an installed FFmpeg via `FFMPEG_PATH`, or the server's existing FFmpeg option. Start/stop the server using its existing instructions; shutdown closes the serial low-priority worker and aborts outstanding LLM requests. The worker runs offline, blocks network sockets, verifies pinned snapshots, rejects incomplete/invalid alignment and never downloads anything at inference time. Models load on CPU with four threads. Real-time/Doze behavior needs separate device tests.

In the ABS server Web administration UI, open **Settings → 智能标注模型** (`/config/boundaries`). The centralized authenticated admin API is `/api/settings/boundary-models` (GET/PUT) and `/api/settings/boundary-models/test` (POST). Administrator plus update permission is required. Configure the OpenAI Chat Completions protocol, base URL, model and your own API key once for the entire server. App/Web books retain only their personal automatic-skip switch and optional corrections; they do not store model credentials. The server's background tasks read this single configuration.

Save makes no provider call. Explicit connection test sends one neutral, bounded JSON prompt from the server; it may incur provider charges. It uses the saved configuration, does not enable annotation implicitly, and persists a sanitized status. Remote URLs require HTTPS; localhost HTTP is supported. Actual annotation receives bounded transcript text/timestamps, never audio. A plaintext key is stored in `METADATA_PATH/boundaries/llm-config.json` with mode 0600. API/UI responses expose only `hasApiKey`. Blank preserves the stored key; explicit deletion removes it. Configuration and test status survive server restarts. Existing production configurations at this same path are reused without migration; missing `protocol` defaults to the supported protocol.

A previous isolated preview configuration is a separate store. To reuse your own file, select it through the formal page's optional import control. Import creates only a browser draft; verify the target ABS server and personally click Save before any credential is written. No helper automatically reads or copies existing user credentials.

SenseVoiceSmall runs first. The LLM returns independent `classification` and `transcriptionQuality` judgments. Only poor/uncertain transcription, invalid alignment or unstable overlap triggers a bounded Paraformer retry for that particular window. Clear body text stays body. Missing/unavailable LLM alone does not trigger larger-model work. Exact source/window/model/toolkit identity keys reuse ASR output; a separate transcript/schema/LLM-config identity cache reuses semantic annotations. Changing LLM configuration reuses ASR and never resets cumulative book work budgets (1200 unique /1800 total ASR seconds; maximum five representative sources). LLM attempts are also counted before requests (default 24 per book, configurable 6–128), including failures.

LLM word indices create pending review candidates. Existing review controls let users audition, edit, approve or reject them; manual intervals have priority and survive later detector results. Semantic classification alone does not authorize automatic cuts: actual word timing, repeated acoustic evidence, body negatives and overlap stability still apply. Window-clipped starts and uncertain evidence continue playback. Whole books and distinct podcast episodes retain separate timeline/session contracts.

Limitations: JSON-capable compatible providers only; no real provider accuracy/latency measured in this delivery; no local LLM weights; no cloud speech transcription; no new signed release, full iOS build or physical screen-off/Doze acceptance. The tested APK uses a dedicated development key.
