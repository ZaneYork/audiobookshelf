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

In App or Web, open a book's automatic-skip panel → **智能标注设置** (administrator with update permission). Configure an OpenAI-compatible Chat Completions base URL, model and your own API key, then enable LLM annotation and that book's personal automatic-skip switch. No actual provider call is made when merely saving. Remote URLs require HTTPS; localhost HTTP is supported. The API receives bounded transcript text/timestamps, never audio. A plaintext key is stored in a mode-0600 server-side boundary config file; UI responses expose only `hasApiKey`, never the key. Blank preserves the stored key; explicit deletion removes it. Do not include this config file in public backups.

SenseVoiceSmall runs first. The LLM returns independent `classification` and `transcriptionQuality` judgments. Only poor/uncertain transcription, invalid alignment or unstable overlap triggers a bounded Paraformer retry for that particular window. Clear body text stays body. Missing/unavailable LLM alone does not trigger larger-model work. Exact source/window/model/toolkit identity keys reuse ASR output; a separate transcript/schema/LLM-config identity cache reuses semantic annotations. Changing LLM configuration reuses ASR and never resets cumulative book work budgets (1200 unique /1800 total ASR seconds; maximum five representative sources). LLM attempts are also counted before requests (default 24 per book, configurable 6–128), including failures.

LLM word indices create pending review candidates. Existing review controls let users audition, edit, approve or reject them; manual intervals have priority and survive later detector results. Semantic classification alone does not authorize automatic cuts: actual word timing, repeated acoustic evidence, body negatives and overlap stability still apply. Window-clipped starts and uncertain evidence continue playback. Whole books and distinct podcast episodes retain separate timeline/session contracts.

Limitations: JSON-capable compatible providers only; no real provider accuracy/latency measured in this delivery; no local LLM weights; no cloud speech transcription; no new signed release, full iOS build or physical screen-off/Doze acceptance. The tested APK uses a dedicated development key.
