import { CanvasTexture, Sprite, SpriteMaterial, SRGBColorSpace, Vector3, type Object3D, type PerspectiveCamera } from "three";

// Cache the faces once. A raider always uses one sprite and one draw call.
const EM = 64;
const HEIGHT = 130;
// Reserve space for the widest stroke, measured from the bottom anchor.
const V_TOP = 54;
const V_BOTTOM = 16;
const V_HALF_WIDTH = 30;

type Style = "exposed" | "covered" | "radio";

function drawLabel(name: string | undefined, style: Style): CanvasTexture {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const font = `650 ${EM}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`;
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
      ctx.fillStyle = style === "radio" ? "#ffe269" : style === "covered" ? "#d1ccca" : "#ffffff";
      ctx.fillText(name, x, 58);
    }

    const y = canvas.height - 50;
    ctx.beginPath();
    ctx.moveTo(x - 26, y);
    ctx.lineTo(x, y + 15);
    ctx.lineTo(x + 26, y);
    ctx.lineTo(x + 26, y + 14);
    ctx.lineTo(x, y + 30);
    ctx.lineTo(x - 26, y + 14);
    ctx.closePath();
    ctx.lineWidth = style === "covered" ? 8 : 4;
    ctx.strokeStyle = style === "covered" ? "#281b19" : "rgba(35,22,19,0.8)";
    ctx.stroke();
    if (style === "covered") {
      // Keep the centre transparent, even when the V is all that fits.
      ctx.strokeStyle = "#ff9384";
      ctx.lineWidth = 4;
      ctx.stroke();
    } else {
      ctx.fillStyle = style === "radio" ? "#ffdc4a" : "#ff4237";
      ctx.fill();
    }
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  return map;
}

const point = new Vector3();
export type OverlapsHud = (x: number, y: number, halfWidth: number, halfHeight: number) => boolean;

export class EnemyNameplate extends Sprite {
  private readonly names: Partial<Record<Style, CanvasTexture>> = {};
  private readonly markers: Partial<Record<Style, CanvasTexture>> = {};
  private style: Style = "covered";
  private x = 0;
  private crownX = 0;
  private crownY = 0;
  private headRadius = 0;
  private px = 0;
  private halfWidth = 0;
  private height = 0;
  depth = 0;

  constructor(private callsign: string, public head: Object3D, public crownOffset: number) {
    const map = drawLabel(callsign, "covered");
    // Names intentionally show through cover so players can find fights quickly.
    super(new SpriteMaterial({ map, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
    this.names.covered = map;
    this.center.set(0.5, 0);
    this.visible = false;
  }

  get actorName(): string {
    return this.callsign;
  }

  get exposed(): boolean {
    return this.style !== "covered";
  }

  private get labelMap(): CanvasTexture {
    return this.names[this.style] ??= drawLabel(this.style === "radio" ? "RADIO" : this.callsign, this.style);
  }

  get nameVisible(): boolean {
    return this.visible && this.material.map === this.labelMap;
  }

  // Called between projection and collision layout. Only an exposed witness
  // may advertise the call, including when only the marker fits.
  setExposure(exposed: boolean, calling: boolean): void {
    const style = exposed ? (calling ? "radio" : "exposed") : "covered";
    this.material.opacity = exposed ? 1 : .45;
    if (this.style === style) return;
    this.style = style;
    const width = this.labelMap.image.width;
    this.scale.x = this.scale.y * width / HEIGHT;
    this.halfWidth = width * this.px / 2;
  }

  rename(name: string): void {
    this.style = "covered";
    this.callsign = name;
    this.names.exposed?.dispose();
    this.names.covered?.dispose();
    delete this.names.exposed;
    delete this.names.covered;
    this.material.map = this.labelMap;
    this.center.x = 0.5;
  }

  disposeTextures(): void {
    for (const texture of Object.values(this.names)) texture.dispose();
    for (const texture of Object.values(this.markers)) texture.dispose();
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
    const em = Math.max(11, screenScale * Math.min(18, 11 + 26 / depth));
    const unitsPerPx = 2 * depth / (height * camera.projectionMatrix.elements[5]);
    this.px = em / EM;
    this.halfWidth = this.labelMap.image.width * this.px / 2;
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
      if (other === this || (this.exposed && !other.exposed)) continue;
      if (other.visible && top < other.crownY && this.crownY > other.crownY - other.height
        && Math.abs(this.x - other.x) < this.halfWidth + other.halfWidth + 2) named = false;
      if (top < other.crownY + 2 * other.headRadius && this.crownY - V_BOTTOM * this.px > other.crownY
        && Math.abs(this.x - other.crownX) < this.halfWidth + other.headRadius) named = false;
    }

    this.visible = true;
    this.material.map = named ? this.labelMap : (this.markers[this.style] ??= drawLabel(undefined, this.style));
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
        if (other === this || (this.exposed && !other.exposed)) continue;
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
