import "server-only";
import { getConfig } from "./config";

/** Reads the settings; on a problem, says which ones and stops the server. Node only. */
export function checkSettingsOrStop(): void {
  try {
    getConfig();
  } catch (error) {
    // The message lists setting names only, never their values.
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
