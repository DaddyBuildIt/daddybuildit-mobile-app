/**
 * Runs once when the server starts (not during the build). Reading the
 * settings here makes a missing or weak SESSION_SECRET, or a bad APP_URL,
 * stop the server at once with a clear message, instead of it starting and
 * failing on every request.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { checkSettingsOrStop } = await import("./server/startup");
  checkSettingsOrStop();
}
