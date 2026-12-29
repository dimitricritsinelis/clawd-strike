import { CanvasTexture, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, type Object3D, type PerspectiveCamera } from "three";

// Cache both faces once. A raider always uses one sprite and one draw call.
const EM = 64;
const HEIGHT = 130;
// V bounds including the two-pixel stroke, measured from the bottom anchor.
const V_TOP = 52;
const V_BOTTOM = 18;
const V_HALF_WIDTH = 28;

function drawLabel(name?: string, calling = false): CanvasTexture {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const font = `740 ${EM}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
    ctx.font = font;
    canvas.width = name ? Math.ceil(ctx.measureText(name).width) + 24 : EM;
    canvas.height = name ? HEIGHT : EM;
    const x = canvas.width / 2;
    ctx.lineJoin = "round";
    if (name) {
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.lineWidth = EM * 0.145;
      ctx.strokeStyle = "#251c19";
      ctx.shadowColor = "#171311";
      ctx.shadowOffsetY = 3;
      ctx.shadowBlur = 7;
      ctx.strokeText(name, x, 58);
      ctx.shadowColor = "transparent";
      ctx.fillStyle = calling ? "#ffe269" : "#ffffff";
      ctx.fillText(name, x, 58);
    }

    const y = canvas.height - V_TOP + 2;
    ctx.beginPath();
    ctx.moveTo(x - 26, y);
    ctx.lineTo(x, y + 15);
    ctx.lineTo(x + 26, y);
    ctx.lineTo(x + 26, y + 14);
    ctx.lineTo(x, y + 30);
    ctx.lineTo(x - 26, y + 14);
    ctx.closePath();
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(35,22,19,0.8)";
    ctx.stroke();
    ctx.fillStyle = calling ? "#ffdc4a" : "#ff4237";
    ctx.fill();
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  return map;
}

const point = new Vector3();
export type OverlapsHud = (x: number, y: number, halfWidth: number, halfHeight: number) => boolean;

export class EnemyNameplate extends Sprite {
  private full: CanvasTexture;
  private readonly marker = drawLabel();
  private callLabel?: CanvasTexture;
  private callMarker?: CanvasTexture;
  private calling = false;
  private x = 0;
  private crownX = 0;
  private crownY = 0;
  private headRadius = 0;
  private px = 0;
  private halfWidth = 0;
  private height = 0;
  depth = 0;

  constructor(name: string, public head: Object3D, public crownOffset: number) {
    const map = drawLabel(name);
    // Names intentionally show through cover so players can find fights quickly.
    super(new SpriteMaterial({ map, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
    this.full = map;
    this.center.set(0.5, 0);
    this.visible = false;
  }

  get nameVisible(): boolean {
    return this.visible && this.material.map === (this.calling ? this.callLabel : this.full);
  }

  // Only a visible witness may advertise the call. The marker remains gold
  // when the overlap pass suppresses the text. Reuse the same sprite.
  setCallingBackup(calling: boolean): void {
    if (this.calling === calling) return;
    this.calling = calling;
    if (calling) {
      this.callLabel ??= drawLabel("RADIO", true);
      this.callMarker ??= drawLabel(undefined, true);
    }
    // Called between projection and collision layout.
    const width = (calling ? this.callLabel! : this.full).image.width;
    this.scale.x = this.scale.y * width / HEIGHT;
    this.halfWidth = width * this.px / 2;
  }

  rename(name: string): void {
    this.calling = false;
    const previous = this.full;
    this.full = drawLabel(name);
    this.material.map = this.full;
    this.center.x = 0.5;
    previous.dispose();
  }

  disposeTextures(): void {
    this.full.dispose();
    this.marker.dispose();
    this.callLabel?.dispose();
    this.callMarker?.dispose();
  }

  // Project every living head before resolving collisions, in CSS pixels.
  projectLabel(camera: PerspectiveCamera, height: number): boolean {
    this.visible = false;
    if (!this.parent?.visible || height <= 0) return false;
    this.head.getWorldPosition(point);
    point.y += this.crownOffset;
    this.parent.worldToLocal(this.position.copy(point));
    const depth = -point.applyMatrix4(camera.matrixWorldInverse).z;
    if (depth <= camera.near || depth >= camera.far) return false;
    point.applyMatrix4(camera.projectionMatrix);
    if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1) return false;

    this.depth = depth;
    const width = height * camera.aspect;
    const screenScale = Math.min(1, Math.max(0.68, Math.min(width / 1120, height / 630)));
    const em = Math.max(11, screenScale * Math.min(24, 12 + 36 / depth));
    const unitsPerPx = 2 * depth / (height * camera.projectionMatrix.elements[5]);
    this.px = em / EM;
    this.halfWidth = (this.calling ? this.callLabel! : this.full).image.width * this.px / 2;
    this.height = HEIGHT * this.px;
    this.crownX = (point.x + 1) * width / 2;
    this.crownY = (1 - point.y) * height / 2;
    this.headRadius = this.crownOffset / unitsPerPx;
    this.scale.set(2 * this.halfWidth * unitsPerPx, this.height * unitsPerPx, 1);
    return this.crownY >= V_TOP * this.px;
  }

  place(labels: readonly EnemyNameplate[], width: number, overlapsHud?: OverlapsHud): void {
    this.x = this.crownX;
    const top = this.crownY - this.height;
    let named = top >= 0 && this.x >= this.halfWidth && this.x + this.halfWidth <= width;
    // The name occupies the top EM of the texture. Keep the red V when
    // damage text crosses the name, just as for overlapping raiders.
    const halfEm = EM * this.px / 2;
    if (named && overlapsHud?.(this.x, top + halfEm, this.halfWidth, halfEm)) named = false;
    for (const other of labels) {
      if (!named) break;
      if (other === this) continue;
      if (other.visible && top < other.crownY && this.crownY > other.crownY - other.height
        && Math.abs(this.x - other.x) < this.halfWidth + other.halfWidth + 2) named = false;
      if (top < other.crownY + 2 * other.headRadius && this.crownY - V_BOTTOM * this.px > other.crownY
        && Math.abs(this.x - other.crownX) < this.halfWidth + other.headRadius) named = false;
    }

    this.visible = true;
    this.material.map = this.calling ? (named ? this.callLabel! : this.callMarker!) : (named ? this.full : this.marker);
    if (named) {
      this.center.x = 0.5;
      return;
    }

    // Preserve the V's exact size and height. Only nudge it sideways if the
    // actual ink would touch another V, text or a head, never a whole plate.
    this.halfWidth = EM * this.px / 2;
    this.height = EM * this.px;
    const size = this.scale.y * EM / HEIGHT;
    this.scale.set(size, size, 1);
    this.x = Math.max(this.halfWidth, Math.min(width - this.halfWidth, this.crownX));
    const left = this.freeX(labels, -1);
    const right = this.freeX(labels, 1);
    // Prefer the previous side in a near-tie so head sway doesn't swap
    // markers back and forth when two raiders have the same bearing.
    const bias = Math.sign(this.center.x - 0.5) * 4;
    const preferLeft = this.x - left < right - this.x + bias;
    this.x = left >= this.halfWidth && (right > width - this.halfWidth || preferLeft) ? left : right;
    this.center.x = 0.5 + (this.crownX - this.x) / this.height;
  }

  private freeX(labels: readonly EnemyNameplate[], direction: number): number {
    const top = this.crownY - V_TOP * this.px;
    const bottom = this.crownY - V_BOTTOM * this.px;
    let x = this.x;
    // Each pass clears at least one more occupied interval, even for
    // several raiders lined up exactly behind one another.
    for (let i = 0; i < labels.length; i++) {
      const before = x;
      for (const other of labels) {
        if (other === this) continue;
        if (other.visible && top < other.crownY - V_BOTTOM * other.px && bottom > other.crownY - other.height) {
          const radius = other.nameVisible && top < other.crownY - EM * other.px ? other.halfWidth : V_HALF_WIDTH * other.px;
          const clearance = radius + this.halfWidth + 1;
          if (Math.abs(x - other.x) < clearance) x = other.x + direction * clearance;
        }
        if (top < other.crownY + 2 * other.headRadius && bottom > other.crownY) {
          const clearance = other.headRadius + this.halfWidth;
          if (Math.abs(x - other.crownX) < clearance) x = other.crownX + direction * clearance;
        }
      }
      if (x === before) break;
    }
    return x;
  }
}
