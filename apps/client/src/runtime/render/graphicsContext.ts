import { WebGLRenderer } from "three";
import { GRAPHICS_UNAVAILABLE, LaunchError } from "../bootstrap/launchError";

export type GraphicsContext = {
  canvas: HTMLCanvasElement;
  renderer: WebGLRenderer | null;
  rendererName: string;
  softwareRendering: boolean;
  reducedGraphics: boolean;
  dispose: () => void;
};

function release(context: WebGL2RenderingContext | null, renderer: WebGLRenderer | null): void {
  try {
    renderer?.dispose();
  } finally {
    // A discarded preparation must not consume a browser context until GC.
    if (context && !context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function openContext(attributes: WebGLContextAttributes, reducedGraphics: boolean): GraphicsContext {
  const canvas = document.createElement("canvas");
  let failure = "WebGL 2 unavailable";
  function onFailure(event: Event): void {
    failure = (event as WebGLContextEvent).statusMessage || failure;
  }
  let context: WebGL2RenderingContext | null = null;
  let renderer: WebGLRenderer | null = null;
  canvas.addEventListener("webglcontextcreationerror", onFailure);
  try {
    context = canvas.getContext("webgl2", attributes);
    if (!context || context.isContextLost()) throw new Error(failure);

    let rendererName = "unavailable";
    try {
      const info = context.getExtension("WEBGL_debug_renderer_info");
      rendererName = String(context.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : context.RENDERER));
    } catch {
      // Driver identification is optional.
    }
    const softwareRendering = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(rendererName);
    if (softwareRendering && attributes.antialias && context.getContextAttributes()?.antialias) {
      // Context attributes are immutable. Keep software GL single-sample.
      release(context, null);
      context = null;
      return openContext({ ...attributes, antialias: false }, reducedGraphics);
    }

    renderer = new WebGLRenderer({ canvas, context, alpha: false });
    if (context.isContextLost() || !context.drawingBufferWidth || !context.drawingBufferHeight
      || context.checkFramebufferStatus(context.FRAMEBUFFER) !== context.FRAMEBUFFER_COMPLETE) {
      throw new Error("WebGL 2 drawing buffer unavailable");
    }
    return {
      canvas, renderer, rendererName, softwareRendering, reducedGraphics,
      dispose: () => release(context, renderer),
    };
  } catch (error) {
    release(context, renderer);
    throw error;
  } finally {
    canvas.removeEventListener("webglcontextcreationerror", onFailure);
  }
}

export function headlessGraphics(): GraphicsContext {
  return {
    canvas: document.createElement("canvas"), renderer: null, rendererName: "unavailable",
    softwareRendering: false, reducedGraphics: false, dispose() {},
  };
}

/** Reserve the actual Three renderer before requesting the world or weapon. */
export function createGraphicsContext(antialias: boolean, allowHeadless: boolean): GraphicsContext {
  try {
    return openContext({ alpha: false, antialias, powerPreference: "high-performance", desynchronized: true }, false);
  } catch (primaryError) {
    try {
      // Three requires WebGL 2. Retry on a fresh canvas without GPU hints or MSAA.
      return openContext({ alpha: false, antialias: false }, true);
    } catch (fallbackError) {
      if (!allowHeadless) {
        throw new LaunchError(
          GRAPHICS_UNAVAILABLE,
          new AggregateError([primaryError, fallbackError]),
        );
      }
      // Local state-only QA and agent automation can operate without a GPU.
      return headlessGraphics();
    }
  }
}
