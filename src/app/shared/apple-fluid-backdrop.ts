import {isPlatformBrowser} from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  PLATFORM_ID,
  viewChild,
} from '@angular/core';

import {CoverFluidPalette, RgbTuple} from '../core/color-extractor';

const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

/**
 * Apple Music–grade organic liquid color field shader.
 * Renders at a tiny internal buffer (~192x112) and lets GPU bilinear upscaling act as
 * an infinite-radius zero-cost optical blur — 60-120fps with virtually 0% GPU load.
 * Blends 6 meandering fluid currents in linear light space with 2-octave domain warping
 * so colors fold and drift continuously like pigment suspended in water.
 */
const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;

uniform float uTime;
uniform float uAspect;
uniform float uBrightness;
uniform vec3 uBase;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uC3;
uniform vec3 uC4;

vec3 toLinear(vec3 c) {
  return c * c;
}

vec3 toSrgb(vec3 c) {
  return sqrt(max(c, vec3(0.0)));
}

void main() {
  vec2 uv = vUv;
  float aspect = clamp(uAspect, 0.55, 2.4);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float t = uTime;

  // 2-stage organic curl/domain warp with non-harmonic ratios (never visibly loops)
  vec2 q = vec2(
    sin(p.y * 1.55 + t * 0.43 + cos(p.x * 1.18 - t * 0.29)),
    cos(p.x * 1.42 - t * 0.37 + sin(p.y * 1.31 + t * 0.31))
  );
  vec2 r = vec2(
    sin((p.x + q.x * 0.52) * 1.88 - t * 0.31 + cos((p.y + q.y * 0.52) * 1.62 + t * 0.23)),
    cos((p.y + q.y * 0.52) * 1.76 + t * 0.34 - sin((p.x + q.x * 0.52) * 1.54 - t * 0.19))
  );

  // Warped water-surface coordinate
  vec2 w = p + q * 0.34 + r * 0.22;

  // 6 wandering fluid pigment masses tracing smooth irrational Lissajous orbits
  vec2 m1 = vec2(sin(t * 0.27 + 0.40) * 0.74 * aspect * 0.72, cos(t * 0.21 + 1.10) * 0.56);
  vec2 m2 = vec2(cos(t * 0.23 + 2.35) * 0.78 * aspect * 0.72, sin(t * 0.29 + 0.25) * 0.58);
  vec2 m3 = vec2(sin(t * 0.19 + 4.15) * 0.68 * aspect * 0.72, sin(t * 0.25 + 2.75) * 0.60);
  vec2 m4 = vec2(cos(t * 0.31 + 5.20) * 0.70 * aspect * 0.72, cos(t * 0.17 + 3.85) * 0.54);
  vec2 m5 = vec2(sin(t * 0.15 + 1.85) * 0.56 * aspect * 0.72, cos(t * 0.27 + 4.90) * 0.48);
  vec2 m6 = vec2(cos(t * 0.22 + 3.10) * 0.60 * aspect * 0.72, sin(t * 0.18 + 1.45) * 0.50);

  vec2 d1 = w - m1;
  vec2 d2 = w - m2;
  vec2 d3 = w - m3;
  vec2 d4 = w - m4;
  vec2 d5 = w - m5;
  vec2 d6 = w - m6;

  // Distinct, silky Gaussian pools so individual cover tones visibly swirl & fold like water
  float w1 = exp(-dot(d1, d1) * 2.25);
  float w2 = exp(-dot(d2, d2) * 2.05);
  float w3 = exp(-dot(d3, d3) * 1.95);
  float w4 = exp(-dot(d4, d4) * 2.55);
  float w5 = exp(-dot(d5, d5) * 2.20);
  float w6 = exp(-dot(d6, d6) * 2.15);

  // Subtle flowing caustic fold so pigments mix like translucent water currents
  float fold = 0.5 + 0.5 * sin(w.x * 1.95 + w.y * 1.65 - t * 0.36 + dot(q, r) * 0.65);
  w1 *= 0.82 + 0.36 * fold;
  w4 *= 0.76 + 0.44 * (1.0 - fold);
  w5 *= 0.90 + 0.20 * sin(w.y * 2.1 - w.x * 1.4 + t * 0.28);

  vec3 lBase = toLinear(uBase);
  vec3 l1 = toLinear(uC1);
  vec3 l2 = toLinear(uC2);
  vec3 l3 = toLinear(uC3);
  vec3 l4 = toLinear(uC4);
  vec3 lBlendLight = mix(l1, l4, 0.52);
  vec3 lBlendDeep = mix(lBase, l3, 0.58);

  float baseW = 0.24;
  float totalW = baseW + w1 + w2 + w3 + w4 + w5 * 0.65 + w6 * 0.70;
  vec3 linearCol = (
    lBase * baseW +
    l1 * w1 +
    l2 * w2 +
    l3 * w3 +
    l4 * w4 +
    lBlendLight * (w5 * 0.65) +
    lBlendDeep * (w6 * 0.70)
  ) / totalW;

  vec3 col = toSrgb(linearCol);

  // Gentle Apple Music cinematic saturation polish
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, 1.09);

  // Adaptive contrast protection so white title/controls stay crisp even on warm cream covers
  float adaptiveVeil = mix(0.05, 0.25, clamp(uBrightness, 0.0, 1.0));
  col *= (1.0 - adaptiveVeil);

  // Subtle bottom grounding (uv.y = 0 is bottom in WebGL; strictly edge0 < edge1 for WebGL1)
  float bottomGround = (1.0 - smoothstep(0.0, 0.56, uv.y)) * 0.22;
  float topSoft = smoothstep(0.72, 1.0, uv.y) * 0.06;
  vec2 centered = uv - 0.5;
  float vignette = 1.0 - 0.20 * dot(centered, centered);
  col *= (1.0 - bottomGround - topSoft) * vignette;

  // Mediump-safe micro-dither eliminates 8-bit gradient banding on desktop & mobile GPUs
  float dither = (fract(sin(mod(dot(gl_FragCoord.xy, vec2(12.9898, 78.233)), 6.283185)) * 437.5453) - 0.5) * (1.5 / 255.0);
  gl_FragColor = vec4(clamp(col + dither, 0.0, 1.0), 1.0);
}
`;

interface WebGlHandles {
  gl: WebGLRenderingContext;
  program: WebGLProgram;
  buffer: WebGLBuffer;
  uTime: WebGLUniformLocation | null;
  uAspect: WebGLUniformLocation | null;
  uBrightness: WebGLUniformLocation | null;
  uBase: WebGLUniformLocation | null;
  uC1: WebGLUniformLocation | null;
  uC2: WebGLUniformLocation | null;
  uC3: WebGLUniformLocation | null;
  uC4: WebGLUniformLocation | null;
}

@Component({
  selector: 'app-apple-fluid-backdrop',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="pointer-events-none absolute inset-0 overflow-hidden select-none"
      style="contain: strict; transform: translateZ(0);"
      aria-hidden="true"
    >
      <canvas
        #fluidCanvas
        class="block w-full h-full"
        style="transform: translateZ(0); image-rendering: auto;"
      ></canvas>
    </div>
  `,
})
export class AppleFluidBackdrop {
  readonly palette = input.required<CoverFluidPalette>();
  readonly active = input<boolean>(false);
  readonly playing = input<boolean>(false);

  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);
  private readonly canvasRef = viewChild<ElementRef<HTMLCanvasElement>>('fluidCanvas');

  private glState: WebGlHandles | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private rendererReady = false;
  private reducedMotion = false;
  private pageHidden = false;
  private wasActive = false;

  private rafId: number | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private aspect = 1.6;
  private simTime = 1.8;
  private lastFrameMs = 0;
  private currentSpeed = 0.45;
  private flowBoost = 0;

  // Live interpolated RGB channels (updated continuously every rAF without touching Angular)
  private curBase: RgbTuple = [0.06, 0.07, 0.09];
  private cur1: RgbTuple = [0.22, 0.25, 0.34];
  private cur2: RgbTuple = [0.16, 0.18, 0.24];
  private cur3: RgbTuple = [0.1, 0.12, 0.17];
  private cur4: RgbTuple = [0.3, 0.33, 0.42];
  private curBright = 0.25;

  // Target RGB channels set from [palette] input
  private tgtBase: RgbTuple = [0.06, 0.07, 0.09];
  private tgt1: RgbTuple = [0.22, 0.25, 0.34];
  private tgt2: RgbTuple = [0.16, 0.18, 0.24];
  private tgt3: RgbTuple = [0.1, 0.12, 0.17];
  private tgt4: RgbTuple = [0.3, 0.33, 0.42];
  private tgtBright = 0.25;

  private isPlayingState = false;
  private isActiveState = false;

  constructor() {
    effect(() => {
      const p = this.palette();
      this.setTargetPalette(p);
    });

    effect(() => {
      this.isPlayingState = this.playing();
    });

    effect(() => {
      const open = this.active();
      this.isActiveState = open;
      if (!this.rendererReady) return;
      this.syncLoopState(open);
    });

    afterNextRender(() => {
      if (!isPlatformBrowser(this.platformId)) return;
      this.initRenderer();
    });

    this.destroyRef.onDestroy(() => {
      this.teardown();
    });
  }

  private setTargetPalette(p: CoverFluidPalette): void {
    const changed =
      this.tgt1[0] !== p.rgb1[0] ||
      this.tgt1[1] !== p.rgb1[1] ||
      this.tgt1[2] !== p.rgb1[2] ||
      this.tgt2[0] !== p.rgb2[0] ||
      this.tgt2[1] !== p.rgb2[1] ||
      this.tgt2[2] !== p.rgb2[2];

    this.tgtBase = [p.rgbBase[0], p.rgbBase[1], p.rgbBase[2]];
    this.tgt1 = [p.rgb1[0], p.rgb1[1], p.rgb1[2]];
    this.tgt2 = [p.rgb2[0], p.rgb2[1], p.rgb2[2]];
    this.tgt3 = [p.rgb3[0], p.rgb3[1], p.rgb3[2]];
    this.tgt4 = [p.rgb4[0], p.rgb4[1], p.rgb4[2]];
    this.tgtBright = p.brightness;

    if (!this.isActiveState) {
      // Snap silently while closed so opening the stage reveals exact track colors on frame 0
      this.snapToTarget();
      return;
    }

    if (changed) {
      // Gentle liquid swirl ripple when switching songs
      this.flowBoost = Math.min(0.85, this.flowBoost + 0.44);
      if (this.reducedMotion && this.rendererReady) {
        this.snapToTarget();
        this.drawFrame();
      }
    }
  }

  private snapToTarget(): void {
    this.curBase = [this.tgtBase[0], this.tgtBase[1], this.tgtBase[2]];
    this.cur1 = [this.tgt1[0], this.tgt1[1], this.tgt1[2]];
    this.cur2 = [this.tgt2[0], this.tgt2[1], this.tgt2[2]];
    this.cur3 = [this.tgt3[0], this.tgt3[1], this.tgt3[2]];
    this.cur4 = [this.tgt4[0], this.tgt4[1], this.tgt4[2]];
    this.curBright = this.tgtBright;
  }

  private initRenderer(): void {
    const canvas = this.canvasRef()?.nativeElement;
    if (!canvas) return;

    this.reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.pageHidden = document.visibilityState === 'hidden';

    // Tiny low-res render target: ~21k pixels = <0.15ms/frame; GPU bilinear filtering gives silky blur
    const glReady = this.setupWebGl(canvas);
    if (!glReady) {
      this.setupCanvas2d(canvas);
    }

    this.updateAspect(canvas);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updateAspect(canvas));
      this.resizeObserver.observe(canvas);
    }

    document.addEventListener('visibilitychange', this.onVisibilityChange);
    canvas.addEventListener('webglcontextlost', this.onContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);

    this.rendererReady = true;
    this.snapToTarget();
    this.drawFrame();
    this.syncLoopState(this.isActiveState);
  }

  private setupWebGl(canvas: HTMLCanvasElement): boolean {
    canvas.width = 192;
    canvas.height = 112;

    const opts: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    };

    const gl =
      (canvas.getContext('webgl', opts) as WebGLRenderingContext | null) ??
      (canvas.getContext('experimental-webgl', opts) as WebGLRenderingContext | null);
    if (!gl) return false;

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }

    const buffer = gl.createBuffer();
    if (!buffer) {
      gl.deleteProgram(program);
      return false;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program);
    gl.viewport(0, 0, canvas.width, canvas.height);

    this.glState = {
      gl,
      program,
      buffer,
      uTime: gl.getUniformLocation(program, 'uTime'),
      uAspect: gl.getUniformLocation(program, 'uAspect'),
      uBrightness: gl.getUniformLocation(program, 'uBrightness'),
      uBase: gl.getUniformLocation(program, 'uBase'),
      uC1: gl.getUniformLocation(program, 'uC1'),
      uC2: gl.getUniformLocation(program, 'uC2'),
      uC3: gl.getUniformLocation(program, 'uC3'),
      uC4: gl.getUniformLocation(program, 'uC4'),
    };
    this.ctx2d = null;
    return true;
  }

  private setupCanvas2d(canvas: HTMLCanvasElement): void {
    canvas.width = 72;
    canvas.height = 72;
    this.ctx2d = canvas.getContext('2d', {alpha: false});
    this.glState = null;
  }

  private compileShader(
    gl: WebGLRenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private updateAspect(canvas: HTMLCanvasElement): void {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w > 0 && h > 0) {
      this.aspect = w / h;
    }
  }

  private syncLoopState(open: boolean): void {
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }

    if (open) {
      if (!this.wasActive) {
        this.wasActive = true;
        this.snapToTarget();
        const canvas = this.canvasRef()?.nativeElement;
        if (canvas) this.updateAspect(canvas);
        this.drawFrame();
      }
      if (!this.reducedMotion && !this.pageHidden) {
        this.startLoop();
      }
      return;
    }

    this.wasActive = false;
    // Allow stage fade-out transition (280ms) to finish smoothly before halting GPU work
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (!this.isActiveState) {
        this.stopLoop();
      }
    }, 320);
  }

  private startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private readonly tick = (now: number): void => {
    this.rafId = null;
    if (this.pageHidden || this.reducedMotion) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameMs) / 1000));
    this.lastFrameMs = now;

    // Smoothly accelerate liquid flow when playing, relax into gentle drift when paused
    const targetSpeed = this.isPlayingState ? 0.58 : 0.16;
    const speedK = 1 - Math.exp(-dt * 3.2);
    this.currentSpeed += (targetSpeed - this.currentSpeed) * speedK;

    // Gentle swirl impulse when changing tracks decays smoothly back to 0
    this.flowBoost *= Math.exp(-dt * 2.8);
    if (this.flowBoost < 0.001) this.flowBoost = 0;

    this.simTime += dt * (this.currentSpeed + this.flowBoost * 0.9);

    // Exponential RGB interpolation (~350-450ms silky liquid color cross-morph, interruptible!)
    const colorK = 1 - Math.exp(-dt * 5.6);
    this.lerpTuple(this.curBase, this.tgtBase, colorK);
    this.lerpTuple(this.cur1, this.tgt1, colorK);
    this.lerpTuple(this.cur2, this.tgt2, colorK);
    this.lerpTuple(this.cur3, this.tgt3, colorK);
    this.lerpTuple(this.cur4, this.tgt4, colorK);
    this.curBright += (this.tgtBright - this.curBright) * colorK;

    this.drawFrame();

    if (this.isActiveState || this.stopTimer !== null) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private lerpTuple(cur: RgbTuple, tgt: RgbTuple, k: number): void {
    cur[0] += (tgt[0] - cur[0]) * k;
    cur[1] += (tgt[1] - cur[1]) * k;
    cur[2] += (tgt[2] - cur[2]) * k;
  }

  private drawFrame(): void {
    if (this.glState) {
      const s = this.glState;
      const gl = s.gl;
      if (gl.isContextLost()) return;
      gl.uniform1f(s.uTime, this.simTime);
      gl.uniform1f(s.uAspect, this.aspect);
      gl.uniform1f(s.uBrightness, this.curBright);
      gl.uniform3f(s.uBase, this.curBase[0], this.curBase[1], this.curBase[2]);
      gl.uniform3f(s.uC1, this.cur1[0], this.cur1[1], this.cur1[2]);
      gl.uniform3f(s.uC2, this.cur2[0], this.cur2[1], this.cur2[2]);
      gl.uniform3f(s.uC3, this.cur3[0], this.cur3[1], this.cur3[2]);
      gl.uniform3f(s.uC4, this.cur4[0], this.cur4[1], this.cur4[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      return;
    }

    if (this.ctx2d) {
      this.drawCanvas2dFallback(this.ctx2d);
    }
  }

  private drawCanvas2dFallback(ctx: CanvasRenderingContext2D): void {
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    const t = this.simTime;

    const toCss = (c: RgbTuple, a: number) =>
      `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`;

    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = toCss(this.curBase, 1);
    ctx.fillRect(0, 0, w, h);

    const masses: Array<{c: RgbTuple; x: number; y: number; r: number; a: number}> = [
      {
        c: this.cur1,
        x: (0.5 + Math.sin(t * 0.27 + 0.4) * 0.34) * w,
        y: (0.5 + Math.cos(t * 0.21 + 1.1) * 0.34) * h,
        r: w * 0.78,
        a: 0.84,
      },
      {
        c: this.cur2,
        x: (0.5 + Math.cos(t * 0.23 + 2.35) * 0.36) * w,
        y: (0.5 + Math.sin(t * 0.29 + 0.25) * 0.36) * h,
        r: w * 0.76,
        a: 0.78,
      },
      {
        c: this.cur3,
        x: (0.5 + Math.sin(t * 0.19 + 4.15) * 0.32) * w,
        y: (0.5 + Math.sin(t * 0.25 + 2.75) * 0.34) * h,
        r: w * 0.72,
        a: 0.72,
      },
      {
        c: this.cur4,
        x: (0.5 + Math.cos(t * 0.31 + 5.2) * 0.32) * w,
        y: (0.5 + Math.cos(t * 0.17 + 3.85) * 0.32) * h,
        r: w * 0.64,
        a: 0.66,
      },
    ];

    for (const m of masses) {
      const grad = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, m.r);
      grad.addColorStop(0, toCss(m.c, m.a));
      grad.addColorStop(0.55, toCss(m.c, m.a * 0.36));
      grad.addColorStop(1, toCss(m.c, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // Protective subtle legibility veil
    const veil = 0.08 + Math.max(0, Math.min(1, this.curBright)) * 0.18;
    const scrim = ctx.createLinearGradient(0, 0, 0, h);
    scrim.addColorStop(0, `rgba(0,0,0,${(veil * 0.7).toFixed(3)})`);
    scrim.addColorStop(0.55, `rgba(0,0,0,${veil.toFixed(3)})`);
    scrim.addColorStop(1, `rgba(0,0,0,${(veil + 0.22).toFixed(3)})`);
    ctx.fillStyle = scrim;
    ctx.fillRect(0, 0, w, h);
  }

  private readonly onVisibilityChange = (): void => {
    this.pageHidden = document.visibilityState === 'hidden';
    if (this.pageHidden) {
      this.stopLoop();
    } else if (this.isActiveState && !this.reducedMotion && this.rendererReady) {
      this.startLoop();
    }
  };

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    this.stopLoop();
  };

  private readonly onContextRestored = (): void => {
    const canvas = this.canvasRef()?.nativeElement;
    if (!canvas) return;
    if (!this.setupWebGl(canvas)) {
      this.setupCanvas2d(canvas);
    }
    this.drawFrame();
    if (this.isActiveState && !this.reducedMotion && !this.pageHidden) {
      this.startLoop();
    }
  };

  private teardown(): void {
    this.stopLoop();
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (isPlatformBrowser(this.platformId)) {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      const canvas = this.canvasRef()?.nativeElement;
      if (canvas) {
        canvas.removeEventListener('webglcontextlost', this.onContextLost);
        canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
      }
    }
    if (this.glState) {
      const {gl, program, buffer} = this.glState;
      if (!gl.isContextLost()) {
        gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
      }
      this.glState = null;
    }
    this.ctx2d = null;
    this.rendererReady = false;
  }
}
