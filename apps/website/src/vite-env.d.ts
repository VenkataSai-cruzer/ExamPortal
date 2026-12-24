/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Deployed Faculty Portal URL. Defaults to the "/faculty" placeholder. */
  readonly VITE_FACULTY_PORTAL_URL?: string;
  readonly VITE_ANALYTICS_SRC?: string;
  readonly VITE_ANALYTICS_DOMAIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
