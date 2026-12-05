import { startApp } from "./app";
import { findRemote } from "./platform";
import { Store, browserLocal } from "./store";
import { Syncer } from "./sync";

// The platform wraps this page without a language; screen readers need one.
if (!document.documentElement.lang) document.documentElement.lang = "en";

const store = new Store(browserLocal());
const syncer = new Syncer(store);
startApp({ store, syncer });

// The app works from this phone first. When the platform's database answers,
// the same data is mirrored there and anything not yet saved is sent.
let attachedAt = 0;
void findRemote().then((remote) => {
  if (!remote) return;
  attachedAt = Date.now();
  void syncer.attach(remote);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - attachedAt > 60_000) {
      attachedAt = Date.now();
      void syncer.attach(remote);
    }
  });
  window.addEventListener("online", () => void syncer.flush());
});
