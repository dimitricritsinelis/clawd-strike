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
  },
  emit: (url: string, bytes: Buffer) => void,
): Promise<Record<string, string>>;
