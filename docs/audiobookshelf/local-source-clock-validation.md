# 本地源时间轴与 CTC 缓存修复

本次只解码既有本地媒体、读取既有转写/对齐缓存、运行隔离测试。新增 ASR、外部模型请求、下载、上传、正式书籍标记写入均为 0。未部署或重启 ABS；58956 的 PID 12614 继续使用旧版 `8f76e5e` 编译产物。模型配置、章级手动锁和浏览器页签未改动。

基线为服务端 `8f76e5ee85d3d55000914a74430cd120bc2a92a8`，实现位于独立分支 `fix/local-source-clock-20261007`。新提交和完整 diff/bundle 见交付目录的 `source-delivery.json`。Android/iOS/Web 播放器本次未变更，不产生新 APK。

## 实际修复与验证

媒体标称终点不能直接代替最后解码帧的终点。16 个片尾的 60 秒主窗和 55 秒确认窗共 32 个窗口，实际短缺 31.75–230.75ms。加入预滚没有消除代表样本的短缺；AAC/M4B 的最后解码帧以及 MP3 的非零 format 起点可以解释这些终点。32 个窗口与独立原始帧时钟的最大误差为 **0.814149662 个 8k 样本**，全部小于一个样本。

`DecodedSourceClock` 将请求范围、实际样本数、实际覆盖范围和 EOF 证据分别记录。只有单一源文件、请求到达文件末端、最后音频帧和实际样本数相符且源身份未变化，才能将短窗口识别为已验证的源 EOF；内部章节裁口、跨文件缺口或缺少证明仍不通过。没有补静音、拉伸时轴或放宽旧的 20ms 检查。

`FunAsrProcess` 保留原始对齐状态，分别报告请求时长是否相符和样本覆盖是否相符。模型输出时长必须与实际 PCM 时钟相符（一个 16k 样本以内）。`TieredOutro` 在读取旧缓存时，只能由完全相同的原始词/时间戳表恢复本机原生对齐，并保留原始输入 ID、词时间和模型。`BookRecognitionAdapter` 继续使用原请求窗口，避免 EOF 短缺被误算成新的、起点移动的 ASR 输入。

32 个既有缓存键均按当前源身份和最终 API 的 assetRevision 验证通过；**30 份转写、即 15 对独立主窗/确认窗在内存中恢复对齐**。主题音乐《灰雾之上》的片尾两份缓存没有词时间表，无法恢复。正式缓存语料和标记没有重写。16 个实际生产 `pcm()` 解码结果与独立诊断的样本数、PCM SHA256 全部一致。

这些结果只证明时钟和现存词时间表可用，不能直接将 15 项计为识别成功；语义边界、全文/确认窗的一致性仍需按当前输入重新验证。

## 1728 上下文窗口

源文件 SHA256 为 `cb0b7adbcbf1697df87e4908c9ad747a24b9fe25524c65a8daad38f07d9ccd5f`，请求范围为源文件 **309–322.76s**。

| 条件 | 16k 样本数 | 时长 |
| --- | ---: | ---: |
| 原上下文 WAV | 220893 | 13.8058125s |
| 正确请求窗口 | 220160 | 13.76s |
| 多出的末端样本 | 733 | 45.8125ms |

精确裁窗后的 PCM 与原 WAV 的前 220160 样本逐字节一致。独立地从完整解码的**原始帧 PTS**裁出 309–322.76s，PCM 也逐字节一致；起点差为 0 样本，相关系数为 1。不能简单把全文件连续 PCM 的字节位置当作原始媒体时间轴。

新增 `tools/boundaries/decode-review-window.py` 在重采样后按精确样本数裁剪，再检查输出长度；缺少样本不发布输出，已有文件也不会覆盖。已生成本地可听取的精确上下文 WAV；尚未对它重新 ASR。原先四份诊断 ASR 使用了更长 WAV，因此不会冒充精确新裁窗的转写缓存，也未平移任何词时间戳。

当前正式标记仍为源文件 311.89–319.67s；319.67–322.76s 的 3.09 秒尾段仍未确认类别。已有两个模型的末词时间差约 0.539 秒，不能仅凭非零音量判断这些声音属于音乐、正文或片尾。

## CTC 缓存与 17 项未决证据

旧 CTC 键未包含 JS 对齐版本、原转写模型、解码时长和样本时钟，读取缓存也没有重新校验输入身份。新版本 `source-edge-isolated-ffmpeg-ctc-v3` 补齐键和读写校验：原输入 ID/模型、源范围、实际时长、工作模型身份/策略、逐词时钟、词文本映射、实际 greedy emission 支持及有效性标志。旧缓存只有上述内容完全相符才可复用；无效缓存不会用新推理静默掩盖。

**88 份已有 CTC 缓存均通过一致性检查**。这不说明它们都通过文字支持检查：17 项当前未决边缘中，16 项有一个或多个外部文字 token 缺少 greedy emission 支持，1 项主题音乐片头没有配对的词时间戳。这些问题没有因缓存修复消失。两个输入的具体未支持词、后验和 native 诊断信息已经归档；native 诊断假设不会自动替换外部转写，拒绝条件没有放宽。

## 模型请求日志核实

读取的既有日志覆盖 2026-10-07 **14:09:32.068–14:57:10.631 UTC**。288 条成功 provider-response 的请求起点为 **14:09:32.084–14:51:32.576 UTC**，响应记录为 **14:09:35.444–14:51:34.787 UTC**。

288 条完整记录指纹唯一，重复记录为 0；有两次并发请求共用起点 `14:33:29.318`，但 payload 为 41739/25816 字节，耗时和响应时间不同。起点毫秒单独不能用作物理请求去重键。日志没有 dispatch ID 或 provider request ID，因此无法独立核实供应商账单；decision 错误/缓存重放不另算付费请求。

既有阶段累计 usage 为 prompt 3,093,959、completion 151,812、total 3,245,771（prompt cache hit 903,936、miss 2,190,023）。没有金额或币种，**这不是本轮费用**；本轮新模型请求为 0。

## 检查与复现

本机 macOS arm64，Node/Python/FFmpeg/FFprobe 实际版本见 `environment.json`。合成策略/假 worker 测试只验证接口与缓存行为，不代表真实模型精度。

最终本地边界回归 **196 passed，0 failed，0 pending**，含明确标为合成的 Node worker/WAV 转换测试；TypeScript 独立输出编译通过。首次尝试完整边界套件时，五项需要 localhost 监听的测试受到 sandbox `listen EPERM` 限制，另有一项旧合成 fixture 缺少新增身份字段（已修复）。最终排除三份包含监听的测试文件，没有宣称完整 HTTP 测试套件通过，也没有进行网络权限提升。

从 `/Users/apple/Documents/Codex/2026-10-06/task-2` 运行以下**本地只读验证**，输出仅写入本轮证据目录，不启动正式服务：

```sh
tooling/funasr-venv/bin/python scripts/verify-local-source-clock.py
tooling/node_modules/node/bin/node scripts/replay-local-source-clock.cjs
tooling/node_modules/node/bin/node scripts/verify-production-pcm.cjs
```

编译使用 `tsc -p tsconfig.server.json --outDir ../evidence/local-source-clock-20261007/build --tsBuildInfoFile ../evidence/local-source-clock-20261007/build.tsbuildinfo`，不会覆盖正在运行的 `dist-server`。上述验证完成即退出，无需停止后台进程。

## 剩余最小证据与状态

正式结果仍取 2026-10-07T14:58:20.049Z 的既有快照：**120 个边缘，62 present、7 none、2 manual、49 unresolved、0 conflict**。本轮没有更新此状态。15 项时钟受阻输入现在可重新评估，音乐片尾仍无词表；其余 17 项对齐/文字支持问题及 16 项独立语义/边界/质量问题仍保留。

两个 manual 边缘来自《不让江山-000（楔子）》的**一次章级编辑**：片头 0.75–23.97、片尾为空，同章两边均被锁定。记录没有操作者审计字段，文件 mtime `2026-10-07T07:57:21.112Z` 不能证明是谁确认，不能代替用户确认或解除锁。

继续正式识别前，需对恢复时钟后的真实输入做独立边界验证，并解决现存文字支持缺口或由有来源的人工审阅确认；1728 尾段需真正内容证据。当前执行范围禁止新 ASR/外部模型/正式标记写入，所以未部署代码以避免触发这些动作。没有把本地缓存一致性、模拟测试或编译成功称为熄屏/Doze、真机或 iOS 验证。

证据和交付集中于 `/Users/apple/Documents/abk/evidence/local-source-clock-20261007`：`all-eof-clock-verification.json`、`production-pcm-verification.json`、`cache-only-clock-replay.json`、`1728-window-clock-verification.json`、精确 WAV、`provider-response-log-audit.json`、`local-tests.json`、`verification-results.json`、代码 diff/bundle 与 SHA256 清单。此前交付目录保持不变。
