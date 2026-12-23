export interface LibraryAsset {
  hash: string;
  name: string;
  mime: string;
  size: number;
  lessons: { id: string; title: string }[];
  references: number;
}

export interface LibraryData {
  location: string;
  databaseBytes: number;
  imageBytes: number;
  otherAssetBytes: number;
  lastBackup: { title: string; createdAt: string; size: number } | null;
  assets: LibraryAsset[];
}

export function storageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
