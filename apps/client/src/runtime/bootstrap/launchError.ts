/** Only controlled copy reaches the lobby. Driver and loader details stay local. */
export class LaunchError extends Error {
  constructor(readonly banner: string, cause?: unknown) {
    super(banner, { cause });
  }
}

export const GRAPHICS_LOST = "Graphics connection lost. Select Enter game to restart.";
export const GRAPHICS_FAILED = "Could not draw the game. Close other games or tabs and retry.";
export const GRAPHICS_UNAVAILABLE = "WebGL 2 unavailable. Enable graphics acceleration or try another browser.";
export const STARTUP_TIMEOUT = "Game loading timed out. Check your connection and retry.";
