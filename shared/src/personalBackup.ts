/** Personal backups contain the committed library and its referenced assets. */
export interface PersonalBackupPreview {
  title: string;
  createdAt: string;
  lessonCount: number;
  fingerprint: string;
}

export interface SavedPersonalBackup extends PersonalBackupPreview {
  path: string;
}

export interface RestoredLibrary {
  title: string;
  restoredAt: string;
  dataDir: string;
}
