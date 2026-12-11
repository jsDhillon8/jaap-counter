/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" to use the local Firebase emulator (`npm run dev:emulator`). */
  readonly VITE_FIREBASE_EMULATOR?: string;
  readonly VITE_EMULATOR_DB_PORT?: string;
  readonly VITE_EMULATOR_AUTH_PORT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
