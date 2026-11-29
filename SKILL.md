---
name: web-audio-archiver
description: 无损捕获并归档浏览器中播放的音频（自己拥有的内容），输出 24-bit WAV 母版、FLAC 与 320k MP3，附带削波检测、响度归一化与频谱质量分析。Use when 用户要求 录制网页音频、抓取浏览器播放的声音、把在线音频存成 WAV/FLAC、归档自己生成的音乐、做音频无损导出、检查音频是否被二次压缩、批量转码音频格式。仅限非商业用途。
---

# Web Audio Archiver

> ## ⚠️ 非商业用途声明
>
> **本 Skill 及其全部代码、文档，仅允许用于非商业目的。**
>
> 禁止将本工具用于：商业产品、付费服务、企业内部生产流程、
> 以营利为目的的内容分发，或任何直接/间接收取费用的场景。
>
> 完整条款见仓库根目录 `LICENSE`（PolyForm-Style NonCommercial 1.0）。
>
> **使用者还需自行确保对目标音频拥有合法权利。** 本工具只应处理
> 你自己创作、已获授权、或明确允许下载的内容。

## 它解决什么问题

浏览器里的音频通常是**编码后**的流（Opus/AAC）。用「录音软件录一遍」会引入
**第二次有损压缩**，音质不可逆下降。本 Skill 走另一条路：

用 `AudioWorklet` 在 Web Audio 图里**直接截取解码后的 Float32 PCM**，
完全跳过录音软件的再编码环节，因此**零二次损失**。

```
编码流 → 浏览器解码 → [AudioWorklet 抓 Float32 PCM] → 24-bit WAV
                          ↑ 就在这一层截取，没有重新编码
```

## 快速开始

### 第 1 步：在浏览器捕获

1. 在 Chrome / Edge / Firefox / Safari 14.1+ 打开目标页面（必须是 `https://` 或 `localhost`）
2. 确认页面已能正常播放该音频
3. 打开 DevTools → Console，粘贴 `scripts/capture.js` 全文并回车
4. 音频播完会自动下载 `标题 (48000-24bit).wav`

脚本会做这些检查，失败时**明确报错而不是产出假文件**：

| 检查项 | 失败时的行为 |
|---|---|
| 找不到 `<audio>` 元素 | 报错，提示用 `--selector` 指定 |
| 不支持 AudioWorklet | 报错，说明最低浏览器版本 |
| 非安全上下文 | 报错，要求 https/localhost |
| 元素已被页面占用 | 报错，给出替代方案 |
| **捕获结果为静音** | **报错并且不保存文件**（跨域 CORS 的典型症状） |

最后一条最关键：Web Audio 规范规定，跨域且未授权 CORS 的媒体经
`createMediaElementSource` 后会**静默输出静音而不抛异常**。若不检测，
用户会得到「成功」提示和一个几十 MB 的无声文件。

### 第 2 步：转码归档

```bash
node scripts/transcode.mjs input.wav --name "曲名"
```

产出：

| 文件 | 说明 |
|---|---|
| `曲名 (master-24bit).wav` | 母版，**保持原始电平**，供后期处理 |
| `曲名.flac` | 无损压缩，已归一化 |
| `曲名.mp3` | 320kbps，已归一化，日常收听 |
| `曲名 - spectrum.png` | 频谱图，用于人工判断有无二次压缩 |

### 响度处理

默认**峰值归一化**（提升到 -1.5 dBFS，不改变动态）。也可用 EBU R128：

```bash
node scripts/transcode.mjs input.wav --lufs -16   # 流媒体常用响度
node scripts/transcode.mjs input.wav --no-normalize
```

`--lufs` 使用两遍法 `loudnorm` 线性模式，**不压缩动态范围**，只调整整体增益。

## 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `--name` | 文件名 | 输出文件的基础名 |
| `--peak` | `-1.5` | 目标峰值 dBFS，同时作为 loudnorm 的真峰上限 |
| `--lufs` | 无 | 指定后改用 EBU R128 响度标准化 |
| `--no-normalize` | 关 | 完全不做电平处理 |
| `--outdir` | 输入所在目录 | 输出目录 |

环境变量 `FFMPEG` 可指定 ffmpeg 路径，否则用 PATH 中的 `ffmpeg`。

## 质量判断：怎么知道有没有被二次压缩

看输出的频谱图：

- **平滑自然衰减到 19~20kHz** → 原始解码，无二次损失 ✅
- **16kHz 附近突然截断的「砖墙」** → 经历过 MP3/AAC 二次编码 ❌
- **高频一片噪声底** → 源本身码率低，不是本工具的损失

详见 `references/quality-guide.md`。

## 降级路径

若 AudioWorklet 不可用，或元素被页面占用：

1. **刷新页面后立刻执行脚本**（抢在页面初始化播放器之前）
2. 用 `MediaRecorder` + `audio/webm;codecs=pcm`（仅 Chromium，效果接近但非全平台）
3. 系统级环回录制（Windows 立体声混音 / macOS BlackHole）——会引入一次编码损失，**不推荐用于音质归档**

## 已知限制

- 部分站点用 MSE 分片推流，`<audio>` 元素可能不存在 → 本工具不适用
- 页面自带的音量滑块可能影响捕获电平，建议先调到 100%
- Safari 的 AudioWorklet 通道数行为与 Chromium 略有差异，已在代码中按显式 2 声道处理
- 不处理 DRM（Widevine/FairPlay）内容，也不应尝试

## 合规提醒

本工具**不包含**任何绕过付费墙、DRM 或访问控制的代码。它只做一件事：
把你**有权访问**的、浏览器已解码的音频，无损地保存下来。

用它去规避平台付费下载限制，或抓取他人作品，均超出授权范围，
由使用者自行承担全部责任。
