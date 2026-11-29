# Web Audio Archiver

**在浏览器里无损归档你播放的音频 —— 没有录音软件，没有二次压缩。**

[![License: NonCommercial](https://img.shields.io/badge/license-NonCommercial-red.svg)](#-license--%E8%AE%B8%E5%8F%AF%E8%AF%81)
[![Platform](https://img.shields.io/badge/platform-Chrome%20%7C%20Edge%20%7C%20Firefox%20%7C%20Safari-blue.svg)](#兼容性)
[![Node](https://img.shields.io/badge/node-%E2%89%A518-green.svg)](#依赖)

> ### ⚠️ 仅限非商业用途
> 本项目及其全部代码、文档**禁止用于任何商业目的**。
> 详见 [LICENSE](LICENSE)。使用者须自行确保对目标音频拥有合法权利。

---

## 为什么需要它

浏览器播放的音频都是有损编码流（Opus / AAC）。常见做法是用录音软件
「录一遍」，但那条链路是：

```
解码 → 系统混音器 → 再次编码 → 文件
                      ↑ 不可逆的第二次损失
```

本项目把捕获点**提前到解码之后**，直接拿到 Float32 PCM：

```
解码 → [AudioWorklet 截取 PCM] → 24-bit WAV
          ↑ 就在这里，零再编码
```

结果：**除了源本身的那一次编码，没有任何额外损失。**

## 效果实证

对一段 48kHz 流媒体音频归档后的频谱：

![spectrum](docs/spectrum-example.png)

- 能量平滑延伸到 **≈19.2 kHz**，没有 16k 的「砖墙」
- 20kHz 以上是均匀噪声底，属源编码器的高频切点，非本工具引入
- 若走系统录音路径，16k 附近必然出现阶梯状截断

> 该频谱由 `scripts/transcode.mjs` 自动生成，可复现。

## 特性

- **零二次有损**：AudioWorklet 直接取 Float32，不经过 MediaRecorder 编码器
- **静音自检**：跨域 CORS 会导致规范级静默静音，本项目会检测并**拒绝产出假文件**
- **跨浏览器**：不依赖 `audio/webm;codecs=pcm`，因此 Firefox / Safari 同样可用
- **响度标准化**：峰值归一化（保动态）或 EBU R128 两遍法 `loudnorm`
- **削波防护**：自检峰值，≥0 dBFS 时明确告警
- **附频谱分析**：一眼判断是否被二次压缩

## 快速开始

### 1. 捕获

在目标页面（`https://` 或 `localhost`）打开 DevTools → Console，
粘贴 [`scripts/capture.js`](scripts/capture.js) 全文回车。

脚本会检查元素、浏览器能力、安全上下文、元素占用情况，
并在**捕获到静音时直接报错而不是保存空文件**。

播完自动下载 `标题 (48000-24bit).wav`。

### 2. 转码

```bash
node scripts/transcode.mjs input.wav --name "曲名"
```

| 输出 | 说明 |
|---|---|
| `曲名 (master-24bit).wav` | 母版，原始电平，供后期 |
| `曲名.flac` | 无损，已归一化 |
| `曲名.mp3` | 320kbps，已归一化 |
| `曲名 - spectrum.png` | 频谱图 |

响度模式：

```bash
node scripts/transcode.mjs in.wav --lufs -16      # EBU R128，线性不压动态
node scripts/transcode.mjs in.wav --peak -1.5     # 默认：峰值归一化
node scripts/transcode.mjs in.wav --no-normalize  # 不处理
```

## 依赖

- **浏览器**：Chrome 66+ / Edge 79+ / Firefox 76+ / Safari 14.1+（需 AudioWorklet）
- **Node** ≥ 18（仅转码需要）
- **ffmpeg** ≥ 5（`FFMPEG` 环境变量或 PATH）

## 兼容性

| 浏览器 | 捕获 | 备注 |
|---|---|---|
| Chrome / Edge | ✅ | 主要开发环境 |
| Firefox | ✅ | 不依赖 MediaRecorder PCM 分支 |
| Safari 14.1+ | ✅ | 通道数按显式 2 声道处理 |

## 设计取舍

**为什么用 AudioWorklet 而不是 MediaRecorder？**

`MediaRecorder` 的 `audio/webm;codecs=pcm` 只有 Chromium 支持，
Firefox 会退回 Opus、Safari 退回 AAC —— 用户会得到「成功」但实为有损的文件。
AudioWorklet 直接产出 Float32，自行封装 WAV，**行为在所有目标浏览器一致**。

**为什么母版不做归一化？**

归一化是不可逆的电平改动。母版保留原始电平，让使用者自行决定后期策略；
FLAC/MP3 才做标准化，避免二次处理时累积量化误差。

## 已知限制

- MSE 分片推流的站点可能没有 `<audio>` 元素 → 不适用
- 不处理 DRM（Widevine / FairPlay），也不应尝试
- 页面音量滑块可能影响捕获电平，建议先调到 100%

## 合规

本项目**不包含任何绕过付费墙、DRM 或访问控制的功能**。它只做一件事：
把浏览器**已解码、你有权访问**的音频无损保存下来。

用它规避平台付费限制或抓取他人作品，超出授权范围，责任由使用者承担。

## 📄 License / 许可证

**PolyForm-Style NonCommercial 1.0** — 仅限非商业使用。

允许：个人学习、研究、非营利项目中使用、修改、分发（需保留声明）。

禁止：任何商业产品、企业内部流程、付费服务，或以营利为目的的分发。

完整条款见 [LICENSE](LICENSE)。
