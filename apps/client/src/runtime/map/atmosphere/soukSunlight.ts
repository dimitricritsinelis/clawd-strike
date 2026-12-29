import { AdditiveBlending, BoxGeometry, Mesh, ShaderMaterial, Vector2, Vector3 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export const SOUK_ROOF = { x: 47, y: 5.789, z: 41.425, bank: 3.691, rise: 0.353, pitch: 0.293 };

// Leave the outer slats, crossbeams and lanterns clear. Shear each bank's
// volume along the scene sun. Keep the near plane below it at jump apex.
export function buildSoukSunlight(sun: { x: number; y: number; z: number }) {
  const { x, y, z, bank, rise, pitch } = SOUK_ROOF;
  const slope = new Vector2(sun.x / sun.y, sun.z / sun.y);
  const top = y + rise;
  const half = new Vector3(0.95, (top - 2.95) / 2, 5 * pitch);
  const volumes = [-1, 1].map(side => {
    const box = new BoxGeometry(2 * half.x, 2 * half.y, 2 * half.z);
    const p = box.getAttribute("position");
    box.setAttribute("localPoint", p.clone());
    box.deleteAttribute("normal");
    box.deleteAttribute("uv");
    for (let i = 0; i < p.count; i++) {
      const dy = p.getY(i) - half.y;
      p.setXYZ(i, x + side * (bank - 0.5) + p.getX(i) + dy * slope.x, top + dy, z - 2 * pitch + p.getZ(i) + dy * slope.y);
    }
    return box;
  });
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending,
    uniforms: {
      slope: { value: slope },
      extent: { value: half },
      frequency: { value: 2 * Math.PI / pitch },
    },
    vertexShader: `
      attribute vec3 localPoint;
      varying vec3 entry;
      varying vec3 viewRay;
      void main() {
        entry = localPoint;
        viewRay = position - cameraPosition;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }
    `,
    fragmentShader: `
      uniform vec2 slope;
      uniform vec3 extent;
      uniform float frequency;
      varying vec3 entry;
      varying vec3 viewRay;
      void main() {
        // In roof coordinates each shaft is vertical. Find the exit from
        // this bank once, then integrate all slat gaps along the sightline.
        vec3 ray = normalize(viewRay);
        vec3 d = ray;
        d.xz -= slope * ray.y;
        vec3 travel = (extent - sign(d) * entry) / max(abs(d), vec3(0.00001));
        float path = max(0., min(min(travel.x, travel.y), travel.z));
        vec3 mid = entry + 0.5 * path * d;
        // Concentrate dust in the central 15% of the segment. Averaging
        // the slat pattern over its full length washes out the streaks
        // from street level. The cosine integral still softens grazing views.
        float span = max(0.001, 0.075 * frequency * path * abs(d.z));
        float light = 1. - cos(frequency * mid.z) * sin(span) / span;
        vec3 edge = extent - abs(mid);
        float fade = smoothstep(0., 0.62, edge.x) * smoothstep(0., 0.58, edge.z)
                   * smoothstep(0., 1.85, mid.y + extent.y);
        float towardSun = max(0., dot(ray, normalize(vec3(slope.x, 1., slope.y))));
        float scatter = path * light * fade * (0.021 - 0.004 * towardSun * towardSun);
        gl_FragColor = vec4(vec3(1., 0.73, 0.44) * scatter, 1.);
      }
    `,
  });
  const mesh = new Mesh(mergeGeometries(volumes), material);
  mesh.name = "souk-sunlight";
  mesh.userData.renderOnly = true;
  mesh.userData.noBulletDecals = true;
  mesh.raycast = () => {}; // Light must never intercept agent perception.
  return mesh;
}
