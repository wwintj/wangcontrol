// Hardware-accelerated H.264 & HEVC (H.265) decoder using WebCodecs VideoDecoder
// (Apple VideoToolbox on macOS & iOS/iPadOS, MediaCodec on Android, DXVA/D3D11 on Windows).
// Automatically uses Annex-B on Chromium/Electron and length-prefixed AVCC/HVCC (with avcC/hvcC
// description records) on iOS/iPadOS WKWebView & Safari WebKit for 100% VideoToolbox compatibility.

import { isIOSNative } from './platform';

type AnnexBDecoderConfig = VideoDecoderConfig & {
  avc?: { format: 'annexb' | 'avc' };
  hevc?: { format: 'annexb' | 'hevc' };
};

function isWebKitEngine(): boolean {
  if (isIOSNative()) return true;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|Electron/i.test(ua);
}

function splitAnnexBNALUs(data: Uint8Array): Uint8Array[] {
  const nalus: Uint8Array[] = [];
  const len = data.byteLength;
  let i = 0;
  let naluStart = -1;
  while (i < len) {
    let scLen = 0;
    if (i + 2 < len && data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) scLen = 3;
      else if (i + 3 < len && data[i + 2] === 0 && data[i + 3] === 1) scLen = 4;
    }
    if (scLen > 0) {
      if (naluStart >= 0 && i > naluStart) {
        nalus.push(data.subarray(naluStart, i));
      }
      i += scLen;
      naluStart = i;
      continue;
    }
    i += 1;
  }
  if (naluStart >= 0 && naluStart < len) {
    nalus.push(data.subarray(naluStart, len));
  }
  return nalus;
}

function stripEmulationPrevention(src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.byteLength);
  let j = 0;
  let zeros = 0;
  for (let i = 0; i < src.byteLength; i++) {
    const b = src[i];
    if (zeros === 2 && b === 0x03) {
      zeros = 0;
      continue;
    }
    out[j++] = b;
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, j);
}

function buildAvcC(spsList: Uint8Array[], ppsList: Uint8Array[]): Uint8Array | null {
  if (spsList.length === 0 || ppsList.length === 0 || spsList[0].byteLength < 4) return null;
  const sps0 = spsList[0];
  let total = 6 + 1; // 6-byte header + 1-byte numOfPPS
  for (const s of spsList) total += 2 + s.byteLength;
  for (const p of ppsList) total += 2 + p.byteLength;
  const buf = new Uint8Array(total);
  let o = 0;
  buf[o++] = 0x01; // configurationVersion
  buf[o++] = sps0[1]; // AVCProfileIndication
  buf[o++] = sps0[2]; // profile_compatibility
  buf[o++] = sps0[3]; // AVCLevelIndication
  buf[o++] = 0xff; // 6 bits reserved (1) + 2 bits lengthSizeMinusOne (3 -> 4 bytes)
  buf[o++] = 0xe0 | (spsList.length & 0x1f);
  for (const s of spsList) {
    buf[o++] = (s.byteLength >> 8) & 0xff;
    buf[o++] = s.byteLength & 0xff;
    buf.set(s, o);
    o += s.byteLength;
  }
  buf[o++] = ppsList.length & 0xff;
  for (const p of ppsList) {
    buf[o++] = (p.byteLength >> 8) & 0xff;
    buf[o++] = p.byteLength & 0xff;
    buf.set(p, o);
    o += p.byteLength;
  }
  return buf;
}

function buildHvcC(
  vpsList: Uint8Array[],
  spsList: Uint8Array[],
  ppsList: Uint8Array[]
): { description: Uint8Array; codec?: string } | null {
  if (vpsList.length === 0 || spsList.length === 0 || ppsList.length === 0) return null;
  const sps0 = spsList[0];
  if (sps0.byteLength < 15) return null;
  // HEVC NALU header is 2 bytes; strip emulation prevention from RBSP before reading profile_tier_level
  const rbsp = stripEmulationPrevention(sps0.subarray(2));
  if (rbsp.byteLength < 13) return null;

  const maxSubLayersMinus1 = (rbsp[0] >> 1) & 0x07;
  const temporalIdNested = rbsp[0] & 0x01;
  const ptlByte0 = rbsp[1]; // general_profile_space(2) | general_tier_flag(1) | general_profile_idc(5)
  const generalTierFlag = (ptlByte0 >> 5) & 0x01;
  const generalProfileIdc = ptlByte0 & 0x1f;
  const generalLevelIdc = rbsp[12];

  const arrays: Array<{ type: number; units: Uint8Array[] }> = [
    { type: 32, units: vpsList },
    { type: 33, units: spsList },
    { type: 34, units: ppsList },
  ];
  let total = 23;
  for (const arr of arrays) {
    total += 3; // array_completeness+nal_type (1) + numNalus (2)
    for (const u of arr.units) total += 2 + u.byteLength;
  }
  const buf = new Uint8Array(total);
  let o = 0;
  buf[o++] = 0x01; // configurationVersion
  buf[o++] = ptlByte0;
  buf[o++] = rbsp[2];
  buf[o++] = rbsp[3];
  buf[o++] = rbsp[4];
  buf[o++] = rbsp[5];
  buf[o++] = rbsp[6];
  buf[o++] = rbsp[7];
  buf[o++] = rbsp[8];
  buf[o++] = rbsp[9];
  buf[o++] = rbsp[10];
  buf[o++] = rbsp[11];
  buf[o++] = generalLevelIdc;
  buf[o++] = 0xf0; // min_spatial_segmentation_idc hi
  buf[o++] = 0x00; // min_spatial_segmentation_idc lo
  buf[o++] = 0xfc; // parallelismType = 0
  buf[o++] = 0xfd; // chromaFormat = 1 (4:2:0)
  buf[o++] = 0xf8; // bitDepthLumaMinus8 = 0 (8-bit)
  buf[o++] = 0xf8; // bitDepthChromaMinus8 = 0 (8-bit)
  buf[o++] = 0x00; // avgFrameRate hi
  buf[o++] = 0x00; // avgFrameRate lo
  buf[o++] = ((maxSubLayersMinus1 + 1) << 3) | (temporalIdNested << 2) | 0x03; // 4-byte lengthSizeMinusOne=3
  buf[o++] = arrays.length;
  for (const arr of arrays) {
    buf[o++] = 0x80 | (arr.type & 0x3f); // array_completeness = 1
    buf[o++] = (arr.units.length >> 8) & 0xff;
    buf[o++] = arr.units.length & 0xff;
    for (const u of arr.units) {
      buf[o++] = (u.byteLength >> 8) & 0xff;
      buf[o++] = u.byteLength & 0xff;
      buf.set(u, o);
      o += u.byteLength;
    }
  }
  const tierChar = generalTierFlag ? 'H' : 'L';
  const codec = `hvc1.${generalProfileIdc}.6.${tierChar}${generalLevelIdc}.B0`;
  return { description: buf, codec };
}

function nalusToLengthPrefixedSample(nalus: Uint8Array[], isHEVC: boolean): Uint8Array {
  const kept: Uint8Array[] = [];
  let total = 0;
  for (const n of nalus) {
    if (n.byteLength === 0) continue;
    if (isHEVC) {
      const nt = (n[0] >> 1) & 0x3f;
      if (nt === 32 || nt === 33 || nt === 34 || nt === 35) continue; // VPS, SPS, PPS, AUD
    } else {
      const nt = n[0] & 0x1f;
      if (nt === 7 || nt === 8 || nt === 9) continue; // SPS, PPS, AUD
    }
    kept.push(n);
    total += 4 + n.byteLength;
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const n of kept) {
    const l = n.byteLength;
    out[o++] = (l >>> 24) & 0xff;
    out[o++] = (l >>> 16) & 0xff;
    out[o++] = (l >>> 8) & 0xff;
    out[o++] = l & 0xff;
    out.set(n, o);
    o += l;
  }
  return out;
}

function hashBytesShort(b: Uint8Array): string {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < b.byteLength; i++) {
    h ^= b[i];
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${b.byteLength}:${h.toString(16)}`;
}

let hevcProbePromise: Promise<string | null> | null = null;
let hevcCachedSupported: boolean | null = null;

async function probeSupportedHEVCCodec(): Promise<string | null> {
  if (typeof VideoDecoder === 'undefined' || typeof VideoDecoder.isConfigSupported !== 'function') {
    return null;
  }
  const webKit = isWebKitEngine();
  const candidates = [
    'hvc1.1.6.L156.B0', // HEVC Main Level 5.2 (4K 120fps native Apple Silicon VideoToolbox!)
    'hev1.1.6.L156.B0',
    'hvc1.1.6.L153.B0', // HEVC Main Level 5.1 (4K 60fps)
    'hev1.1.6.L153.B0',
    'hvc1.1.6.L120.90', // HEVC Main Level 4.0
    'hev1.1.6.L120.90',
  ];
  for (const codec of candidates) {
    try {
      const cfg: AnnexBDecoderConfig = webKit
        ? {
            codec,
            codedWidth: 1920,
            codedHeight: 1080,
            optimizeForLatency: true,
            hardwareAcceleration: 'prefer-hardware',
          }
        : {
            codec,
            codedWidth: 3840,
            codedHeight: 2160,
            optimizeForLatency: true,
            hardwareAcceleration: 'prefer-hardware',
            hevc: { format: 'annexb' },
          };
      const res = await VideoDecoder.isConfigSupported(cfg);
      if (res?.supported) {
        return codec;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export class WebCodecsH264Decoder {
  private decoder: VideoDecoder | null = null;
  private configuredKey = '';
  private lastTimestampUs = 0;
  private awaitingKeyframe = true;
  private preferSoftware = false;
  private useLengthPrefixed = isWebKitEngine();
  private activeHEVC = false;
  private hevcCodecString = 'hvc1.1.6.L156.B0';
  private consecutiveErrors = 0;
  private fallbackTriggered = false;
  private lastNeedKeyAt = 0;
  private skippedWhileAwaitingKey = 0;
  private chunksSinceOutput = 0;
  private firstInputSinceOutputAt = 0;
  private silentStallCount = 0;
  private highQueueSince = 0;

  public static isSupported(): boolean {
    return typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined';
  }

  public static getCachedHEVCSupported(): boolean | null {
    return hevcCachedSupported;
  }

  public static async getSupportedHEVCCodec(): Promise<string | null> {
    if (!WebCodecsH264Decoder.isSupported()) {
      hevcCachedSupported = false;
      return null;
    }
    if (!hevcProbePromise) {
      hevcProbePromise = probeSupportedHEVCCodec().then((codec) => {
        hevcCachedSupported = codec !== null;
        return codec;
      });
    }
    return hevcProbePromise;
  }

  public static async isHEVCSupported(): Promise<boolean> {
    return (await WebCodecsH264Decoder.getSupportedHEVCCodec()) !== null;
  }

  // Ownership of each decoded VideoFrame transfers to `onFrame`, which MUST call `frame.close()`.
  // Passes live `decodeQueueSize` so the renderer can blit immediately onto a desynchronized GPU
  // canvas without requestAnimationFrame VSync beat drops or macOS ProMotion 48Hz idle throttling.
  constructor(
    private readonly onFrame: (frame: VideoFrame, decodeQueueSize: number) => void,
    private readonly onFatalFallback?: (reason: string) => void,
    private readonly onHEVCFallback?: (reason: string) => void,
    private readonly onNeedKeyframe?: () => void
  ) {
    void WebCodecsH264Decoder.getSupportedHEVCCodec().then((c) => {
      if (c) this.hevcCodecString = c;
    });
  }

  private extractH264CodecString(annexB: Uint8Array): string | null {
    // Parse SPS NAL unit (type 7) for exact profile_idc / constraints / level_idc -> avc1.PPCCLL
    for (let i = 0; i + 6 < annexB.length; i++) {
      let scLen = 0;
      if (annexB[i] === 0 && annexB[i + 1] === 0) {
        if (annexB[i + 2] === 1) scLen = 3;
        else if (annexB[i + 2] === 0 && annexB[i + 3] === 1) scLen = 4;
      }
      if (scLen > 0 && i + scLen + 3 < annexB.length) {
        const nalType = annexB[i + scLen] & 0x1f;
        if (nalType === 7) {
          const pByte = annexB[i + scLen + 1];
          let cByte = annexB[i + scLen + 2];
          const lByte = annexB[i + scLen + 3];
          // Canonicalize non-standard constraint_set5 (0x04) emitted by AMD AMF RDNA/RDNA4
          // (e.g. avc1.4D0434 / avc1.640434) into RFC 6381 strings universally accepted by
          // Apple VideoToolbox & Chromium WebCodecs (actual SPS is still read from Annex-B!).
          if (pByte === 0x64) {
            cByte = 0x00;
          } else if (pByte === 0x4d || pByte === 0x42) {
            cByte = cByte & 0xe0;
          }
          const p = pByte.toString(16).padStart(2, '0');
          const c = cByte.toString(16).padStart(2, '0');
          const l = lByte.toString(16).padStart(2, '0');
          // RFC 6381 / WebCodecs requires lowercase "avc1." prefix; only hex profile/level bytes are uppercased!
          return `avc1.${(p + c + l).toUpperCase()}`;
        }
      }
    }
    return null;
  }

  private handleDecoderError(reason: string): void {
    this.consecutiveErrors += 1;
    this.awaitingKeyframe = true;
    // If HEVC encounters an error, gracefully downgrade to H.264 first instead of JPEG!
    if (this.activeHEVC && this.consecutiveErrors >= 2 && this.onHEVCFallback) {
      this.closeDecoderOnly();
      this.consecutiveErrors = 0;
      this.activeHEVC = false;
      this.onHEVCFallback(reason);
      return;
    }
    // First transient error (e.g. tab switch / display wake / packet drop): keep hardware decode
    // and cleanly reconfigure on the next IDR instead of permanently locking 4K into slow software decode!
    if (this.consecutiveErrors === 1) {
      this.configuredKey = '';
      return;
    }
    // Second consecutive error: drop prefer-hardware and retry with auto/software acceleration on next keyframe
    if (this.consecutiveErrors === 2 && !this.preferSoftware) {
      this.preferSoftware = true;
      this.configuredKey = '';
      return;
    }
    // Persistent decode failures: trigger automatic JPEG fallback so the screen can never stay frozen
    if (this.consecutiveErrors >= 4 && !this.fallbackTriggered) {
      this.fallbackTriggered = true;
      this.onFatalFallback?.(reason);
    }
  }

  private ensureConfigured(
    width: number,
    height: number,
    isHEVC: boolean,
    annexB: Uint8Array,
    preSplitNalus?: Uint8Array[]
  ): boolean {
    let description: Uint8Array | undefined;
    let descHash = '';
    let detectedHevcCodec = '';

    if (this.useLengthPrefixed) {
      const nalus = preSplitNalus ?? splitAnnexBNALUs(annexB);
      if (isHEVC) {
        const vps: Uint8Array[] = [];
        const sps: Uint8Array[] = [];
        const pps: Uint8Array[] = [];
        for (const n of nalus) {
          if (n.byteLength < 2) continue;
          const nt = (n[0] >> 1) & 0x3f;
          if (nt === 32) vps.push(n);
          else if (nt === 33) sps.push(n);
          else if (nt === 34) pps.push(n);
        }
        const built = buildHvcC(vps, sps, pps);
        if (built) {
          description = built.description;
          descHash = hashBytesShort(built.description);
          if (built.codec) detectedHevcCodec = built.codec;
        } else if (this.decoder && this.decoder.state === 'configured' && this.activeHEVC) {
          return true;
        } else {
          return false;
        }
      } else {
        const sps: Uint8Array[] = [];
        const pps: Uint8Array[] = [];
        for (const n of nalus) {
          if (n.byteLength < 2) continue;
          const nt = n[0] & 0x1f;
          if (nt === 7) sps.push(n);
          else if (nt === 8) pps.push(n);
        }
        const avcC = buildAvcC(sps, pps);
        if (avcC) {
          description = avcC;
          descHash = hashBytesShort(avcC);
        } else if (this.decoder && this.decoder.state === 'configured' && !this.activeHEVC) {
          return true;
        } else {
          return false;
        }
      }
    }

    const codec = isHEVC
      ? detectedHevcCodec || this.hevcCodecString
      : this.extractH264CodecString(annexB) || (this.decoder?.state === 'configured' && !this.activeHEVC ? '' : 'avc1.640033');

    // If already configured for this codec family and IDR lacks inline SPS, keep existing config intact
    if (!codec && this.decoder && this.decoder.state === 'configured' && this.activeHEVC === isHEVC) {
      return true;
    }
    const resolvedCodec = codec || 'avc1.640033';
    const accel = this.preferSoftware ? 'prefer-software' : 'prefer-hardware';
    const fmtTag = this.useLengthPrefixed ? `lp:${descHash}` : 'annexb';
    const key = `${isHEVC ? 'hevc' : 'h264'}:${resolvedCodec}:${width}x${height}:${accel}:${fmtTag}`;
    if (this.decoder && this.decoder.state === 'configured' && this.configuredKey === key) {
      return true;
    }
    this.closeDecoderOnly();
    try {
      this.decoder = new VideoDecoder({
        output: (frame) => {
          this.consecutiveErrors = 0;
          this.chunksSinceOutput = 0;
          this.firstInputSinceOutputAt = 0;
          this.silentStallCount = 0;
          try {
            const q = this.decoder && this.decoder.state === 'configured' ? this.decoder.decodeQueueSize : 0;
            const softQ = this.preferSoftware ? 16 : 36;
            if (q < softQ) {
              this.highQueueSince = 0;
            }
            this.onFrame(frame, q);
          } catch (err) {
            try {
              frame.close();
            } catch {
              // ignore
            }
            console.warn('[wangcontrol] VideoFrame render callback error:', err);
          }
        },
        error: (err) => {
          console.warn(`[wangcontrol] WebCodecs ${isHEVC ? 'HEVC' : 'H.264'} error:`, err);
          this.handleDecoderError(err instanceof Error ? err.message : String(err));
        },
      });
      const cfg: AnnexBDecoderConfig = this.useLengthPrefixed
        ? {
            codec: resolvedCodec,
            codedWidth: width,
            codedHeight: height,
            optimizeForLatency: true,
            hardwareAcceleration: accel,
            description,
          }
        : {
            codec: resolvedCodec,
            codedWidth: width,
            codedHeight: height,
            optimizeForLatency: true,
            hardwareAcceleration: accel,
            ...(isHEVC ? { hevc: { format: 'annexb' } } : { avc: { format: 'annexb' } }),
          };
      this.decoder.configure(cfg);
      this.configuredKey = key;
      this.activeHEVC = isHEVC;
      this.awaitingKeyframe = true;
      return true;
    } catch (err) {
      // If Annex-B configure threw on a WebKit/non-Chromium engine, seamlessly retry in AVCC/HVCC mode once!
      if (!this.useLengthPrefixed) {
        this.useLengthPrefixed = true;
        return this.ensureConfigured(width, height, isHEVC, annexB, preSplitNalus);
      }
      console.warn(`[wangcontrol] WebCodecs ${isHEVC ? 'HEVC' : 'H.264'} configure failed:`, err);
      this.handleDecoderError(`${resolvedCodec}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  private handleSilentOutputStall(isHEVC: boolean): boolean {
    this.silentStallCount += 1;
    this.chunksSinceOutput = 0;
    this.firstInputSinceOutputAt = 0;
    console.warn(
      `[wangcontrol] WebCodecs ${isHEVC ? 'HEVC' : 'H.264'} output stalled at 0fps (attempt=${this.silentStallCount}, preferSoftware=${this.preferSoftware})`
    );
    this.closeDecoderOnly();
    this.awaitingKeyframe = true;
    if (isHEVC && this.onHEVCFallback) {
      this.consecutiveErrors = 0;
      this.activeHEVC = false;
      this.onHEVCFallback('HEVC hardware decoder output stalled (0fps)');
      return false;
    }
    if (!this.preferSoftware) {
      // Hardware D3D11VA/VideoToolbox silently wedged on this profile/resolution (e.g. 4K H.264 L5.2 on iGPU):
      // immediately switch to explicit software decoding instead of staying stuck at 0fps!
      this.preferSoftware = true;
      this.consecutiveErrors = 0;
      return true;
    }
    // Software decoder also stalled: escalate to fatal JPEG fallback so the screen never stays frozen.
    if (!this.fallbackTriggered) {
      this.fallbackTriggered = true;
      this.onFatalFallback?.('WebCodecs decoder output stalled (0fps)');
    }
    return false;
  }

  public decode(width: number, height: number, isKeyframe: boolean, annexB: Uint8Array, isHEVC = false): void {
    if (!WebCodecsH264Decoder.isSupported() || annexB.byteLength === 0) return;

    // Silent 0fps stall watchdog: some Windows D3D11VA drivers accept high-level streams (e.g. 4K H.264 L5.2)
    // without throwing an error, yet never emit a decoded VideoFrame. Detect >=14 queued inputs over >=2.5s
    // with zero outputs and recover immediately via HEVC->H.264 or hardware->software fallback.
    if (
      this.decoder &&
      this.decoder.state === 'configured' &&
      this.chunksSinceOutput >= 14 &&
      this.firstInputSinceOutputAt > 0 &&
      performance.now() - this.firstInputSinceOutputAt >= 2500
    ) {
      const canRetryHere = this.handleSilentOutputStall(this.activeHEVC);
      if (!canRetryHere) return;
      if (!isKeyframe) {
        const now = performance.now();
        if (now - this.lastNeedKeyAt > 1200) {
          this.lastNeedKeyAt = now;
          this.onNeedKeyframe?.();
        }
        return;
      }
    }

    const preSplitNalus = this.useLengthPrefixed ? splitAnnexBNALUs(annexB) : undefined;
    if (isKeyframe || this.activeHEVC !== isHEVC) {
      if (!isKeyframe) {
        this.awaitingKeyframe = true;
        this.noteSkippedDeltaWhileAwaitingKey();
        return;
      }
      if (!this.ensureConfigured(width, height, isHEVC, annexB, preSplitNalus)) return;
      this.awaitingKeyframe = false;
      this.skippedWhileAwaitingKey = 0;
    }
    if (!this.decoder || this.decoder.state !== 'configured' || this.awaitingKeyframe) {
      if (!isKeyframe) {
        this.noteSkippedDeltaWhileAwaitingKey();
      }
      return;
    }
    // Sustained-overload backpressure guard:
    // VideoDecoder.decode() is asynchronous, so a normal 150-350ms Wi-Fi AWDL or WAN Direct TCP
    // burst can deliver 25-40 frames within ~2ms (pushing decodeQueueSize up briefly) even though
    // VideoToolbox / D3D11VA finishes draining them in ~15-50ms. Never nuke an entire 2-second GOP
    // (0fps!) on a momentary queue spike; only drop to the next IDR if the queue stays above softQ
    // continuously for sustainMs OR hits the hard emergency ceiling!
    const softQ = this.preferSoftware ? 16 : 36;
    const hardQ = this.preferSoftware ? 40 : 90;
    const sustainMs = this.preferSoftware ? 650 : 900;
    const qSize = this.decoder.decodeQueueSize;
    const nowMs = performance.now();
    if (qSize < softQ) {
      this.highQueueSince = 0;
    } else if (this.highQueueSince === 0) {
      this.highQueueSince = nowMs;
    }
    if (!isKeyframe && (qSize >= hardQ || (qSize >= softQ && this.highQueueSince > 0 && nowMs - this.highQueueSince >= sustainMs))) {
      this.awaitingKeyframe = true;
      this.highQueueSince = 0;
      if (nowMs - this.lastNeedKeyAt > 4500) {
        this.lastNeedKeyAt = nowMs;
        this.onNeedKeyframe?.();
      }
      return;
    }
    try {
      // Strictly monotonic real-time microsecond timestamp for smooth 60~144Hz VideoToolbox pacing
      const nowUs = Math.round(performance.now() * 1000);
      const tsUs = nowUs > this.lastTimestampUs ? nowUs : this.lastTimestampUs + 1000;
      this.lastTimestampUs = tsUs;
      let payload = annexB;
      if (this.useLengthPrefixed) {
        const nalus = preSplitNalus ?? splitAnnexBNALUs(annexB);
        payload = nalusToLengthPrefixedSample(nalus, isHEVC);
        if (payload.byteLength === 0) return;
      }
      const chunk = new EncodedVideoChunk({
        type: isKeyframe ? 'key' : 'delta',
        timestamp: tsUs,
        data: payload,
      });
      this.decoder.decode(chunk);
      this.chunksSinceOutput += 1;
      if (this.firstInputSinceOutputAt === 0) {
        this.firstInputSinceOutputAt = performance.now();
      }
    } catch (err) {
      console.warn('[wangcontrol] decode chunk failed:', err);
      this.handleDecoderError(err instanceof Error ? err.message : String(err));
    }
  }

  private closeDecoderOnly(): void {
    if (this.decoder) {
      try {
        if (this.decoder.state !== 'closed') {
          this.decoder.close();
        }
      } catch {
        // ignore
      }
      this.decoder = null;
    }
    this.configuredKey = '';
  }

  private noteSkippedDeltaWhileAwaitingKey(): void {
    this.skippedWhileAwaitingKey += 1;
    if (this.skippedWhileAwaitingKey >= 30) {
      const now = performance.now();
      if (now - this.lastNeedKeyAt > 2500) {
        this.lastNeedKeyAt = now;
        this.skippedWhileAwaitingKey = 0;
        this.onNeedKeyframe?.();
      }
    }
  }

  public reset(): void {
    this.closeDecoderOnly();
    this.awaitingKeyframe = true;
    this.skippedWhileAwaitingKey = 0;
    this.chunksSinceOutput = 0;
    this.firstInputSinceOutputAt = 0;
    this.silentStallCount = 0;
    this.highQueueSince = 0;
    this.preferSoftware = false;
    this.useLengthPrefixed = isWebKitEngine();
    this.consecutiveErrors = 0;
    this.fallbackTriggered = false;
  }
}

// Pre-warm hardware HEVC probe at module load so opening a LAN high-refresh tab has
// synchronous HEVC capability info before the first stream config is sent.
if (typeof VideoDecoder !== 'undefined') {
  void WebCodecsH264Decoder.getSupportedHEVCCodec();
}
