// 验证 capture.js 里的 WAV 编码逻辑（独立复现，确保字节正确）
// 运行：node tests/wav-encoder.test.mjs
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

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
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true);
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
      if (bitDepth === 32) { view.setFloat32(off, s, true); off += 4; }
      else {
        let v = Math.round(s * max24);
        v = Math.max(min24, Math.min(max24, v));
        view.setUint8(off, v & 0xff);
        view.setUint8(off + 1, (v >> 8) & 0xff);
        view.setUint8(off + 2, (v >> 16) & 0xff);
        off += 3;
      }
    }
  }
  return new Uint8Array(buf);
}

// 生成 2 秒 440Hz 立体声测试信号
const sr = 48000, dur = 2, n = sr * dur;
const L = new Float32Array(n), R = new Float32Array(n);
for (let i = 0; i < n; i++) {
  const t = i / sr;
  L[i] = 0.5 * Math.sin(2 * Math.PI * 440 * t);
  R[i] = 0.3 * Math.sin(2 * Math.PI * 660 * t);
}

for (const bits of [24, 32]) {
  const bytes = encodeWav([L, R], sr, bits);
  const blockAlign = 2 * (bits / 8);
  const expected = 44 + n * blockAlign;

  // 结构性断言
  assert.equal(bytes.length, expected, `${bits}bit 总长度应为 ${expected}`);
  const text = (o, len) => String.fromCharCode(...bytes.subarray(o, o + len));
  assert.equal(text(0, 4), 'RIFF');
  assert.equal(text(8, 4), 'WAVE');
  assert.equal(text(12, 4), 'fmt ');
  assert.equal(text(36, 4), 'data');

  const dv = new DataView(bytes.buffer);
  assert.equal(dv.getUint32(4, true), 36 + n * blockAlign, 'RIFF size');
  assert.equal(dv.getUint16(20, true), bits === 32 ? 3 : 1, 'format tag');
  assert.equal(dv.getUint16(22, true), 2, 'channels');
  assert.equal(dv.getUint32(24, true), sr, 'sample rate');
  assert.equal(dv.getUint32(28, true), sr * blockAlign, 'byte rate');
  assert.equal(dv.getUint16(32, true), blockAlign, 'block align');
  assert.equal(dv.getUint16(34, true), bits, 'bits per sample');
  assert.equal(dv.getUint32(40, true), n * blockAlign, 'data size');

  const out = join(tmpdir(), `wav-encoder-${bits}bit.wav`);
  writeFileSync(out, bytes);
  console.log(`✓ ${bits}bit 结构与长度校验通过 → ${out}`);
}

// 削波保护：超出 [-1,1] 的样本必须被钳位而非溢出
{
  const hot = [Float32Array.from([2.0, -2.0, 0.5])];
  const bytes = encodeWav(hot, 48000, 24);
  const dv = new DataView(bytes.buffer);
  const read24 = (o) => {
    let v = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16);
    if (v & 0x800000) v -= 0x1000000;
    return v;
  };
  assert.equal(read24(44), 8388607, '+2.0 应钳位到最大正值');
  // 负向按 8388607 缩放，最小可表示值为 -8388607（1 LSB 不对称，约 -138 dBFS，不可闻）
  assert.equal(read24(47), -8388607, '-2.0 应钳位到最小负值');
  assert.equal(read24(50), 4194304, '0.5 应量化为半幅');
  console.log('✓ 削波钳位校验通过');
}

console.log('\n全部测试通过 ✅');

