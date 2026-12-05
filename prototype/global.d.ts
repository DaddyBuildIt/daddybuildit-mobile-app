// The page the platform wraps around benchbook.html may give it window.claude.
// Only `use` is ever read from it. The shapes below are the parts of the
// db, user and downloads capabilities this page calls.

interface BBDocSnapshot {
  id: string;
  exists: boolean;
  data(): Record<string, unknown> | undefined;
}
interface BBDocRef {
  get(): Promise<BBDocSnapshot>;
  set(data: Record<string, unknown>): Promise<void>;
  delete(): Promise<void>;
}
interface BBCollectionRef {
  get(): Promise<{ docs: BBDocSnapshot[] }>;
}
interface BBDb {
  doc(path: string): BBDocRef;
  collection(path: string): BBCollectionRef;
}
interface BBUser {
  id(): Promise<string | null>;
}
interface BBDownloads {
  save(request: { filename: string; data: string }): Promise<{ status: string }>;
}
interface BBClaude {
  use(name: "db"): Promise<BBDb | null>;
  use(name: "user"): Promise<BBUser | null>;
  use(name: "downloads"): Promise<BBDownloads | null>;
  use(name: string): Promise<unknown>;
}
interface Window {
  claude?: BBClaude;
}
