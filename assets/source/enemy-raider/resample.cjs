// Use the same Lanczos reconstruction and restrained local contrast as the HD
// review. The raw tiles are temporary, so there is no intermediate JPEG encode.
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const client = createRequire(path.resolve(__dirname, "../../../apps/client/package.json"));
const sharp = client("sharp");

async function resample(folder) {
  for (const channel of ["albedo", "normal"]) {
    const image = sharp(path.join(folder, channel + ".jpg")).resize(8192, 8192, { kernel: "lanczos3" });
    if (channel === "albedo") {
      image.sharpen({ sigma: 2.4, m1: 0.66, m2: 1.22, x1: 6, y2: 14, y3: 12 });
    }
    fs.writeFileSync(path.join(folder, channel + ".raw"), await image.raw().toBuffer());
  }
}

resample(process.argv[2]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
