// Runtime asset manifests. The map generator and the Python asset tools keep
// their own copies of these paths.
export const FLOOR_MANIFEST_URL = "/assets/textures/environment/bazaar/floors/bazaar_floor_textures_pack_v4/materials.json";
export const WALL_MANIFEST_URL = "/assets/textures/environment/bazaar/walls/bazaar_wall_textures_pack_v5/materials.json";
export const PROP_MANIFEST_URL = "/assets/models/environment/bazaar/props/models.json";
const FACADES = "/assets/models/environment/bazaar/facades/";
export const FACADE_MANIFEST_URL = `${FACADES}models.json`;
export const FACADE_TEXTURES = `${FACADES}textures/`;
// This directory is cached immutably. Bump v1 if the resize or encoding recipe changes.
export const MOBILE_TEXTURE_SIZE = 512;
export const MOBILE_FACADE_TEXTURES = `${FACADE_TEXTURES}mobile-${MOBILE_TEXTURE_SIZE}-v1/`;
export const FACADE_TEXTURE_NAME = /^[a-f0-9]{32}\.(?:jpg|png|webp)$/;
export const AK47_MODEL_URL = "/assets/models/weapons/ak47-next/ak47.glb";
export const RAIDER_MODEL_URL = "/assets/models/characters/enemy_raider_next/raider.glb";
export const HEADSHOT_BANNER_URL = "/assets/ui/headshot-notification.png";
export const MARKET_AMBIENCE_URL = "/assets/audio/ambient/market-chatter.wav";
