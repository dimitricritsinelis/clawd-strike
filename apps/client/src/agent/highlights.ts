// One local canvas holds a rolling 1.5 seconds and a pinned highlight, including
// .75 seconds after the peak. Even a long overtime uses the same 48 cells.
const FPS = 12;
const LEAD = 18;
const TAIL = 9;
const WIDTH = 288;
const HEIGHT = 162;
const COLUMNS = 6;
const CLIP_SIZE = LEAD + 1 + TAIL;
// Always leave room for an incoming frame even when both sets are disjoint.
const CELLS = COLUMNS * Math.ceil((LEAD + 1 + CLIP_SIZE + 1) / COLUMNS);
const FRAME_MS = 1000 / 60;
const x = (cell: number) => cell % COLUMNS * WIDTH;
const y = (cell: number) => Math.floor(cell / COLUMNS) * HEIGHT;

type Frame = { cell: number; atS: number; kills: number; score: number; overtime: number };
type Moment = {
  priority: number;
  label: "World score passed" | "Personal best passed" | `Overtime ${number}` |
    `${number} kills` | "Low-health kill" | "Elimination";
};
type Clip = Moment & { peakS: number; frames: Frame[] };

// The replay describes what was on screen, independent of receipt verification.
function crossed(previous: number, score: number, target?: number | null) {
  return target != null && target > 0 && previous <= target && score > target;
}

function moment(first: Frame, last: Frame, frame: Frame, hp: number,
  worldRecord?: number | null, best?: number | null): Moment | null {
  if (crossed(last.score, frame.score, worldRecord)) return { priority: 400, label: "World score passed" };
  if (crossed(last.score, frame.score, best)) return { priority: 300, label: "Personal best passed" };
  if (frame.overtime > last.overtime) return { priority: 200 + frame.overtime, label: `Overtime ${frame.overtime}` };
  if (frame.kills <= last.kills) return null;
  const kills = frame.kills - first.kills;
  const low = hp > 0 && hp <= 25;
  return {
    priority: Math.min(kills, 99) + (low ? .5 : 0),
    label: kills > 1 ? `${kills} kills` : low ? "Low-health kill" : "Elimination",
  };
}

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) canvas.width = 0;
  return context;
}

/** Presentation only. No renderer, scoring, controller or network dependencies. */
export class AgentHighlights {
  private motion: MediaQueryList | null = null;
  private atlas: CanvasRenderingContext2D | null = null;
  private readonly recent: Frame[] = [];
  private peak: Clip | null = null;
  private cursor = 0;
  private failed = false;
  private figure: HTMLElement | null = null;
  private output: HTMLCanvasElement | null = null;
  private animation: number | null = null;
  private copyMs = 0;

  constructor(headless: boolean) {
    if (headless || typeof window === "undefined" || !window.matchMedia) return;
    this.motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.motion.addEventListener("change", this.visibility);
    document.addEventListener("visibilitychange", this.visibility);
  }

  private get disabled() {
    return !this.motion || this.motion.matches || document.hidden || this.failed;
  }

  private readonly visibility = () => {
    if (this.disabled) this.clear();
  };

  private readonly unavailable = () => {
    this.clear();
    this.failed = true;
  };

  /** Immediately after a live draw while the WebGL drawing buffer still exists. */
  capture(source: HTMLCanvasElement, elapsedS: number, kills: number, overtime: number, hp: number,
    score = 0, worldRecord?: number | null, best?: number | null): void {
    if (this.disabled || this.figure || !source.width || !source.height) return;
    const last = this.recent.at(-1);
    if (last) {
      const dt = elapsedS - last.atS;
      if (dt <= 0) return;
      // Preserve a last-instant score crossing even between ordinary samples.
      const interval = (this.copyMs >= FRAME_MS / 4 ? 2 : 1) / FPS;
      if (dt < interval - 1e-6 && overtime === last.overtime &&
          !crossed(last.score, score, worldRecord) && !crossed(last.score, score, best)) return;
      if (dt > .5) this.recent.length = 0;
    }
    while (this.recent.length > LEAD || (this.recent.length && elapsedS - this.recent[0]!.atS > LEAD / FPS)) {
      this.recent.shift();
    }
    // A new peak pins references, never a second copy of frame pixels.
    const pinned = this.peak?.frames;
    while (pinned?.some(f => f.cell === this.cursor) || this.recent.some(f => f.cell === this.cursor)) {
      this.cursor = (this.cursor + 1) % CELLS;
    }
    const frame = { cell: this.cursor, atS: elapsedS, kills, score, overtime };
    this.cursor = (this.cursor + 1) % CELLS;
    try {
      if (!this.atlas) {
        this.atlas = surface(COLUMNS * WIDTH, CELLS / COLUMNS * HEIGHT);
        if (!this.atlas) return this.unavailable();
        this.atlas.canvas.addEventListener("contextlost", this.unavailable);
      }
      // Crop around the crosshair. No full-size readback, bitmap conversion or encoding.
      const scale = Math.min(source.width / WIDTH, source.height / HEIGHT);
      const w = WIDTH * scale, h = HEIGHT * scale;
      const started = performance.now();
      this.atlas.drawImage(source, (source.width - w) / 2, (source.height - h) / 2, w, h,
        x(frame.cell), y(frame.cell), WIDTH, HEIGHT);
      // Back off to 6 Hz on costly drivers. Drop the recording for this run
      // if copies keep taking half a simulation frame, ignoring a lone stall.
      this.copyMs = .75 * this.copyMs + .25 * Math.min(FRAME_MS, performance.now() - started);
      if (this.copyMs >= FRAME_MS / 2) return this.unavailable();
    } catch {
      return this.unavailable();
    }
    const first = this.recent[0];
    this.recent.push(frame);
    const pick = first && last && moment(first, last, frame, hp, worldRecord, best);
    if (pick && pick.priority >= (this.peak?.priority ?? 0)) {
      this.peak = { ...pick, peakS: elapsedS, frames: this.recent.slice() };
    } else if (first && this.peak && elapsedS - this.peak.peakS <= TAIL / FPS && this.peak.frames.length < CLIP_SIZE) {
      this.peak.frames.push(frame);
    }
  }

  /** Plays once without waiting on the result countdown. Hold just the last thumbnail. */
  play(host: HTMLElement): boolean {
    const atlas = this.atlas;
    if (this.disabled || !atlas || this.figure) return false;
    const frames = this.peak?.frames ?? this.recent;
    if (frames.length < 3) { this.clear(); return false; }
    try {
      const screen = surface(WIDTH, HEIGHT);
      if (!screen) { this.unavailable(); return false; }
      this.output = screen.canvas;
      this.output.addEventListener("contextlost", this.unavailable);
      this.output.setAttribute("aria-hidden", "true");
      const figure = this.figure = document.createElement("figure");
      figure.className = "agent-replay";
      const caption = document.createElement("figcaption");
      const badge = document.createElement("b");
      badge.textContent = "Replay";
      const seconds = Math.floor(this.peak?.peakS ?? frames.at(-1)!.atS);
      const clock = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
      caption.append(badge, (this.peak?.label ?? "Final moments") + " · " + clock);
      const progress = document.createElement("i");
      figure.append(this.output, caption, progress);
      host.append(figure);
      const startMs = performance.now();
      let index = -1;
      const show = (now: number) => {
        if (this.figure !== figure) return;
        if (this.disabled || (index >= 0 && !figure.isConnected)) return this.clear();
        const time = frames[0]!.atS + (now - startMs) / 1000;
        const previous = index;
        while (index + 1 < frames.length && frames[index + 1]!.atS <= time) ++index;
        if (index !== previous) {
          const cell = frames[index]!.cell;
          try {
            screen.drawImage(atlas.canvas, x(cell), y(cell), WIDTH, HEIGHT, 0, 0, WIDTH, HEIGHT);
          } catch {
            return this.unavailable();
          }
          progress.style.transform = "scaleX(" + (index + 1) / frames.length + ")";
        }
        if (index < frames.length - 1) this.animation = window.requestAnimationFrame(show);
        else {
          this.animation = null;
          this.releaseAtlas();
        }
      };
      show(startMs);
      return this.figure !== null;
    } catch {
      this.unavailable();
      return false;
    }
  }

  private releaseAtlas(): void {
    if (this.atlas) {
      this.atlas.canvas.removeEventListener("contextlost", this.unavailable);
      this.atlas.canvas.width = 0;
      this.atlas = null;
    }
    this.recent.length = this.cursor = 0;
    this.peak = null;
  }

  clear(): void {
    if (this.animation !== null) window.cancelAnimationFrame(this.animation);
    this.animation = null;
    this.copyMs = 0;
    this.releaseAtlas();
    if (this.output) {
      this.output.removeEventListener("contextlost", this.unavailable);
      this.output.width = 0;
      this.output = null;
    }
    this.figure?.remove();
    this.figure = null;
    this.failed = false;
  }

  dispose(): void {
    this.clear();
    if (this.motion) {
      this.motion.removeEventListener("change", this.visibility);
      document.removeEventListener("visibilitychange", this.visibility);
      this.motion = null;
    }
  }
}
