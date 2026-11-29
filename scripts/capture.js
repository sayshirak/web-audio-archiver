/**
 * Web Audio Archiver — 浏览器内无损捕获脚本
 * ------------------------------------------------------------------
 * 许可证：PolyForm-Style NonCommercial（见仓库 LICENSE）
 * 禁止任何商业用途。仅限归档你自己拥有权利的音频内容。
 * ------------------------------------------------------------------
 * 用法：在目标网页（https:// 或 localhost）打开 DevTools → Console，
 *       整段粘贴执行。
 *
 * 原理：用 AudioWorklet 直接抓取解码后的 Float32 PCM，
 *       绕过 MediaRecorder 的编码器依赖，因此不存在二次有损压缩。
 *       支持 Chrome / Edge / Firefox / Safari 14.1+。
 */
(async () => {
  'use strict';

  const CONFIG = {
    sampleRate: 48000,      // 输出采样率；AudioWorklet 会由 AudioContext 重采样到此值
    bitDepth: 24,           // 24 或 32(float)，24 已远超任何流媒体源的有效位深
    selector: 'audio',      // 可用 CSS 选择器指定目标媒体元素
    autoStart: true,        // 找到元素后立即从头播放并开始录制
    silenceThresholdDb: -60 // 低于此峰值视为捕获失败（典型症状：CORS 静音）
  };

  const log = (...a) => console.log('%c[archiver]', 'color:#4ade80;font-weight:bold', ...a);
  const warn = (...a) => console.warn('%c[archiver]', 'color:#fbbf24;font-weight:bold', ...a);
  const err = (...a) => console.error('%c[archiver]', 'color:#f87171;font-weight:bold', ...a);

  // ---------- 1. 定位媒体元素 ----------
  const el = document.querySelector(CONFIG.selector);
  if (!el) {
    err(`页面上找不到 "${CONFIG.selector}"。先点一下播放，或用 window.__archiver({selector:'#myAudio'}) 指定元素。`);
    return;
  }
  log('已锁定媒体元素：', el, `时长 ${el.duration ? el.duration.toFixed(2) + 's' : '未知'}`);

  // ---------- 2. 能力检测 ----------
  if (!window.AudioContext && !window.webkitAudioContext) {
    err('浏览器不支持 Web Audio API，无法无损捕获。');
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC.prototype.audioWorklet) {
    err('该浏览器不支持 AudioWorklet（需 Chrome 66+/Firefox 76+/Safari 14.1+）。');
    return;
  }
  if (!window.isSecureContext) {
    err('AudioWorklet 需要安全上下文（https:// 或 localhost）。');
    return;
  }

  // ---------- 3. 建立捕获图 ----------
  const ctx = new AC({ sampleRate: CONFIG.sampleRate });
  await ctx.resume();

  let source;
  try {
    source = ctx.createMediaElementSource(el);
  } catch (e) {
    if (e.name === 'InvalidStateError') {
      err('该 <audio> 元素已被页面的 AudioContext 占用，无法重复接管。');
      err('可尝试：刷新页面后先立刻执行本脚本（在页面播放前抢占），或使用备用方案（见 README「降级路径」）。');
    } else {
      err('创建 MediaElementSource 失败：', e);
    }
    return;
  }

  // AudioWorklet 处理器：把输入 PCM 原样转发到主线程
  const processorCode = `
    class ArchiverProcessor extends AudioWorkletProcessor {
      process(inputs) {
        const input = inputs[0];
        if (input && input.length) {
          const copy = input.map(ch => ch.slice(0));
          this.port.postMessage(copy, copy.map(c => c.buffer));
        }
        return true;
      }
    }
    registerProcessor('archiver-processor', ArchiverProcessor);
  `;
  const moduleURL = URL.createObjectURL(new Blob([processorCode], { type: 'application/javascript' }));
  await ctx.audioWorklet.addModule(moduleURL);

  const worklet = new AudioWorkletNode(ctx, 'archiver-processor', {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 2,
    channelCountMode: 'explicit'
  });

  // 同时接到扬声器，保证录制时仍能听到声音
  source.connect(ctx.destination);
  source.connect(worklet);

  // ---------- 4. 采集缓冲 ----------
  const channels = [];   // Float32Array[]，按到达顺序
  let frames = 0;
  let recording = false;
  let levelPeak = 0;

  worklet.port.onmessage = (e) => {
    const chunks = e.data;
    if (!recording) return;
    for (let i = 0; i < chunks.length; i++) {
      (channels[i] ||= []).push(chunks[i]);
    }
    frames += chunks[0]?.length ?? 0;
    // 实时峰值（用于静音自检）
    for (const ch of chunks) {
      for (let i = 0; i < ch.length; i += 8) {
        const v = Math.abs(ch[i]);
        if (v > levelPeak) levelPeak = v;
      }
    }
  };

  // ---------- 5. WAV 编码 ----------
  function encodeWav(channelArrays, sampleRate, bitDepth) {
    const numCh = channelArrays.length;
    const total = channelArrays[0].length;
    const bytesPerSample = bitDepth / 8;
    const blockAlign = numCh * bytesPerSample;
    const dataSize = total * blockAlign;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);

    const w = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
    w(0, 'RIFF'); view.setUint32(4, 36 + dataSize, true); w(8, 'WAVE');
    w(12, 'fmt ');
    view.setUint32(16, 16, true);                 // fmt chunk size
    view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3=IEEE float, 1=PCM
    view.setUint16(22, numCh, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitDepth, true);
    w(36, 'data'); view.setUint32(40, dataSize, true);

    let off = 44;
    const max24 = 8388607, min24 = -8388608;
    for (let i = 0; i < total; i++) {
      for (let c = 0; c < numCh; c++) {
        const s = Math.max(-1, Math.min(1, channelArrays[c][i]));
        if (bitDepth === 32) {
          view.setFloat32(off, s, true); off += 4;
        } else {
          let v = Math.round(s * max24);
          v = Math.max(min24, Math.min(max24, v));
          view.setUint8(off, v & 0xff);
          view.setUint8(off + 1, (v >> 8) & 0xff);
          view.setUint8(off + 2, (v >> 16) & 0xff);
          off += 3;
        }
      }
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  // ---------- 6. 开始 / 结束 ----------
  const timer = setInterval(() => {
    if (!recording) return;
    const secs = frames / ctx.sampleRate;
    log(`录制中… ${secs.toFixed(1)}s  峰值 ${(20 * Math.log10(levelPeak || 1e-9)).toFixed(1)} dBFS`);
  }, 5000);

  async function start() {
    channels.length = 0;
    frames = 0;
    levelPeak = 0;
    recording = true;
    if (CONFIG.autoStart) {
      try { el.currentTime = 0; } catch {}
      try { await el.play(); } catch (e) { warn('自动播放被拦截，请手动点播放。', e.message); }
    }
    log('🔴 开始录制');
  }

  function finalize() {
    if (!recording) return;
    recording = false;
    clearInterval(timer);

    const peakDb = 20 * Math.log10(levelPeak || 1e-9);
    if (peakDb < CONFIG.silenceThresholdDb) {
      err(`捕获到的音频是静音（峰值 ${peakDb.toFixed(1)} dBFS）。`);
      err('最常见原因：媒体资源跨域且未返回 Access-Control-Allow-Origin，Web Audio 规范会静默输出静音。');
      err('本文件未保存，以免产生"看似成功实则无声"的假结果。');
      return;
    }

    const numCh = channels.length;
    const total = channels.reduce((m, c) => Math.max(m, c.length), 0);
    const merged = [];
    for (let c = 0; c < Math.max(numCh, 1); c++) {
      const out = new Float32Array(total);
      let off = 0;
      for (const chunk of (channels[c] || [])) { out.set(chunk, off); off += chunk.length; }
      merged.push(out);
    }

    const blob = encodeWav(merged, ctx.sampleRate, CONFIG.bitDepth);
    const name = (document.title || 'audio').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    const safeName = `${name} (${ctx.sampleRate}-${CONFIG.bitDepth}bit).wav`;

    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();

    log(`✅ 已导出 ${safeName}`);
    log(`   ${(blob.size / 1048576).toFixed(2)} MB · ${(total / ctx.sampleRate).toFixed(2)}s · ${numCh} 声道 · 峰值 ${peakDb.toFixed(1)} dBFS`);
    if (peakDb < -6) {
      warn(`峰值偏低（${peakDb.toFixed(1)} dBFS），建议在转码阶段做响度归一化（scripts/transcode.mjs 会自动处理）。`);
    }
  }

  // 播放结束自动收尾
  el.addEventListener('ended', finalize, { once: true });
  window.__archiver = {
    stop: finalize,
    start,
    config: CONFIG,
    state: () => ({ recording, seconds: frames / ctx.sampleRate, peakDb: 20 * Math.log10(levelPeak || 1e-9) })
  };

  await start();
  log('提示：window.__archiver.stop() 可手动结束；正常播完会自动保存。');
})();
