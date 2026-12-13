// The file store behind screenshots (screenshots design §1.2). Three drivers: local disk, S3
// compatible, and off. Keys come only from `keys.ts`; every driver refuses any other key.

export type StorageDriver = "local" | "s3" | "off";

export interface StoredObject {
  body: ReadableStream<Uint8Array>;
  size: number;
}

export interface StorageState {
  driver: StorageDriver;
  state: "ok" | "error" | "off";
  /** Local: the folder. S3: "<bucket> at <endpoint host>". Never credentials. */
  location: string | null;
  /** ISO time of the last check. */
  checkedAt: string | null;
  /** A safe one-line reason (error class + HTTP status / errno), never a signed URL. */
  error: string | null;
}

export interface Storage {
  readonly driver: StorageDriver;
  /** Writes `body` at `key`; an existing object is replaced. */
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** null = no such key. */
  get(key: string): Promise<StoredObject | null>;
  /** Idempotent: a missing key is success. Rejects only when the backend refused or is down. */
  delete(key: string): Promise<void>;
  /** Writes, reads back and deletes a probe object; resolves to the new state. */
  check(): Promise<StorageState>;
  /** Last known state, synchronous. */
  state(): StorageState;
}

/** `STORAGE_DRIVER=off`: every operation. */
export class StorageOffError extends Error {
  constructor() {
    super("storage is off (STORAGE_DRIVER=off)");
    this.name = "StorageOffError";
  }
}

/** A backend refused or could not be reached. `message` is safe to log and show. */
export class StorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StorageError";
  }
}

/** A key that did not come from `keys.ts`. A programming error, thrown before any I/O. */
export class StorageKeyError extends Error {
  constructor() {
    super("refused a storage key outside the screenshot and logo key patterns");
    this.name = "StorageKeyError";
  }
}
