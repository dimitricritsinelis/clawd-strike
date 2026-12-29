export function resizeMobileFacade(source: string | Buffer, size: number): Promise<Buffer>;

export function packScene(
  dir: string,
  cache: string,
  paths: {
    facades: string;
    props: string;
    walls: string;
    floors: string;
    directFolders: string[];
    banner: string;
    characters: string[];
    market?: string;
    mobile?: { folder: string; size: number };
  },
  emit: (url: string, bytes: Buffer) => void,
): Promise<Record<string, string>>;
