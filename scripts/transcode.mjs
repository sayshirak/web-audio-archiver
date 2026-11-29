#!/usr/bin/env node
/**
 * Web Audio Archiver — 转码与归档流水线
 * ------------------------------------------------------------------
 * 许可证：PolyForm-Style NonCommercial（见仓库 LICENSE）
 * 禁止任何商业用途。
 * ------------------------------------------------------------------
 * 输入：capture.js 导出的无损 WAV
 * 输出：24-bit WAV 母版 / FLAC / 320k MP3，并做削波与响度自检
 *
 * 用法：
 *   node transcode.mjs <input.wav> [--name "曲名"] [--peak -1.5] [--no-normalize]
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

// ---------------- 参数 ----------------
const args = process.argv.slice(2);
if (!args.length || args[0].startsWith('--')) {
  console.error('用法: node transcode.mjs <input.wav> [--name "曲名"] [--peak -1.5] [--no-normalize] [--outdir dir]');
  process.exit(1);
}
const input = resolve(args[0]);
const opt = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : def;
};
const TITLE = opt('--name', basename(input, extname(input)));
const TARGET_PEAK = parseFloat(opt('--peak', '-1.5'));
const TARGET_LUFS = opt('--lufs', null);
const NORMALIZE = !args.includes('--no-normalize');
const OUTDIR = resolve(opt('--outdir', dirname(input)));

if (!existsSync(input)) { console.error(`找不到输入文件: ${input}`); process.exit(1); }
mkdirSync(OUTDIR, { recursive: true });

// ---------------- 定位 ffmpeg ----------------
const FFMPEG = (() => {
  const cands = [
    process.env.FFMPEG,
    'ffmpeg',
    'C:\\Users\\Administrator\\Documents\\deepseek-harness\\skill-shop\\build\\audio-analysis-portable\\ffmpeg\\ffmpeg.exe'
  ].filter(Boolean);
  for (const c of cands) {
    if (c === 'ffmpeg') {
      // 交给 PATH 解析
      return 'ffmpeg';
    }
    if (existsSync(c)) return c;
  }
  return 'ffmpeg';
})();

// 用临时文件承接子进程输出：可在禁用管道 stdio 的受限沙箱中运行
const run = async (bin, argv) => {
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const outF = join(tmpdir(), `archiver-${tag}.out`);
  const errF = join(tmpdir(), `archiver-${tag}.err`);
  const outFd = openSync(outF, 'w');
  const errFd = openSync(errF, 'w');
  try {
    const code = await new Promise((res, rej) => {
      const p = spawn(bin, argv, { windowsHide: true, stdio: ['ignore', outFd, errFd] });
      p.on('error', rej);
      p.on('close', res);
    });
    return { code, out: readFileSync(outF, 'utf8'), err: readFileSync(errF, 'utf8') };
  } finally {
    try { closeSync(outFd); closeSync(errFd); } catch {}
    try { rmSync(outF, { force: true }); rmSync(errF, { force: true }); } catch {}
  }
};

// ---------------- 探测 ----------------
async function probe(file) {
  const { err } = await run(FFMPEG, ['-hide_banner', '-i', file]);
  const dur = /Duration:\s*(\d+):(\d+):(\d+\.\d+)/.exec(err);
  const st = /Stream #0:\d+.*?Audio:\s*([a-z0-9_]+).*?(\d+) Hz,\s*([a-z]+)/i.exec(err);
  return {
    durationSec: dur ? (+dur[1]) * 3600 + (+dur[2]) * 60 + parseFloat(dur[3]) : null,
    codec: st ? st[1] : null,
    sampleRate: st ? Number(st[2]) : null,
    channels: st ? st[3] : null
  };
}

// ---------------- 电平统计 ----------------
async function levels(file) {
  const { err } = await run(FFMPEG, ['-hide_banner', '-nostats', '-i', file,
    '-af', 'astats=metadata=1:reset=0', '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null']);
  const peak = /Peak level dB:\s*(-?[\d.]+|-inf)/.exec(err);
  const rms = /RMS level dB:\s*(-?[\d.]+|-inf)/.exec(err);
  const flat = /Flat factor:\s*([\d.]+)/.exec(err);
  const parsed = (m) => (m ? (m[1] === '-inf' ? -Infinity : parseFloat(m[1])) : null);
  return { peakDb: parsed(peak), rmsDb: parsed(rms), flatFactor: flat ? parseFloat(flat[1]) : null };
}

// ---------------- 主流程 ----------------
const fmtDb = (v) => (v === -Infinity ? '-∞' : v == null ? '?' : v.toFixed(2));

console.log(`\n▶ 输入: ${input}`);
const info = await probe(input);
console.log(`  时长 ${info.durationSec?.toFixed(2)}s · ${info.sampleRate}Hz · ${info.channels} · ${info.codec}`);

const before = await levels(input);
console.log(`  原始峰值 ${fmtDb(before.peakDb)} dBFS · RMS ${fmtDb(before.rmsDb)} dBFS`);

// 计算归一化滤镜链
let af = null;
if (NORMALIZE) {
  if (TARGET_LUFS) {
    // EBU R128 两遍法：先测量，再线性归一化到目标 LUFS（保留动态）
    const targetI = parseFloat(TARGET_LUFS);
    const measure = await run(FFMPEG, ['-hide_banner', '-nostats', '-i', input,
      '-af', `loudnorm=I=${targetI}:TP=${TARGET_PEAK}:LRA=11:print_format=json`,
      '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null']);
    const jsonText = measure.err.slice(measure.err.lastIndexOf('{'));
    let m = null;
    try { m = JSON.parse(jsonText.slice(0, jsonText.lastIndexOf('}') + 1)); } catch {}
    if (m?.input_i && !/^-inf$/.test(m.input_i)) {
      console.log(`  测量响度 ${m.input_i} LUFS（真峰 ${m.input_tp} dBTP，LRA ${m.input_lra}）`);
      console.log(`  目标 ${targetI} LUFS / ${TARGET_PEAK} dBTP —— 采用线性模式，不压缩动态`);
      af = `loudnorm=I=${targetI}:TP=${TARGET_PEAK}:LRA=11` +
        `:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}` +
        `:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
    } else {
      console.warn('  响度测量失败，回退到峰值归一化');
    }
  }
  if (!af) {
    if (Number.isFinite(before.peakDb)) {
      const g = TARGET_PEAK - before.peakDb;
      if (g > 0) { console.log(`  峰值归一化: +${g.toFixed(2)} dB → ${TARGET_PEAK} dBFS`); af = `volume=${g.toFixed(3)}dB`; }
      else console.log('  峰值已高于目标，不做提升（避免削波）');
    }
  }
}
const outputs = [];
const encode = async (ext, extraArgs, label) => {
  const out = join(OUTDIR, `${TITLE}${ext}`);
  const argv = ['-hide_banner', '-loglevel', 'error', '-y', '-i', input];
  if (af) argv.push('-af', af);
  argv.push(...extraArgs, out);
  const { code, err } = await run(FFMPEG, argv);
  if (code !== 0) { console.error(`  ✗ ${label} 失败: ${err.slice(0, 200)}`); return; }
  outputs.push({ label, path: out, size: statSync(out).size });
  console.log(`  ✓ ${label}: ${basename(out)} (${(statSync(out).size / 1048576).toFixed(2)} MB)`);
};

console.log('\n▶ 编码输出');
// 母版：保持原始电平（不做归一化），保留最大后期空间
const masterOut = join(OUTDIR, `${TITLE} (master-24bit).wav`);
{
  const argv = ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-c:a', 'pcm_s24le', masterOut];
  const { code } = await run(FFMPEG, argv);
  if (code === 0) {
    outputs.push({ label: 'master WAV 24bit', path: masterOut, size: statSync(masterOut).size });
    console.log(`  ✓ 母版 24-bit WAV（原始电平）: ${basename(masterOut)} (${(statSync(masterOut).size / 1048576).toFixed(2)} MB)`);
  }
}
await encode('.flac', ['-c:a', 'flac', '-sample_fmt', 's16'], 'FLAC 无损');
await encode('.mp3', ['-c:a', 'libmp3lame', '-b:a', '320k'], 'MP3 320k');

// ---------------- 输出自检 ----------------
console.log('\n▶ 自检');
let ok = true;
for (const o of outputs) {
  const lv = await levels(o.path);
  const clip = Number.isFinite(lv.peakDb) && lv.peakDb >= 0;
  const status = clip ? '⚠ 削波' : '✓ 正常';
  if (clip) ok = false;
  console.log(`  ${status}  ${basename(o.path)}  峰值 ${fmtDb(lv.peakDb)} dBFS · RMS ${fmtDb(lv.rmsDb)} dBFS`);
}

// 频谱图（便于人工判断是否被二次压缩）
try {
  const spec = join(OUTDIR, `${TITLE} - spectrum.png`);
  const { code } = await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i',
    outputs.find(o => o.path.endsWith('.flac'))?.path ?? input,
    '-lavfi', 'showspectrumpic=s=1600x700:mode=combined:scale=log:legend=1', spec]);
  if (code === 0) console.log(`  ✓ 频谱图: ${basename(spec)}`);
} catch { /* 可选步骤 */ }

console.log(`\n${ok ? '✅' : '⚠️'} 完成，输出目录: ${OUTDIR}`);
console.log(`   母版 WAV 保持原始电平未归一化（用于存档/后期）；FLAC 与 MP3 已按 ${TARGET_LUFS ? `${TARGET_LUFS} LUFS` : `${TARGET_PEAK} dBFS 峰值`} 标准化。\n`);
