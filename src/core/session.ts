import { session } from "electron";

export class GameSession {
  persistType = "persist:game";
  constructor(persistType: string) {
    this.persistType = persistType;
  }

  startSession = async () => {
    const gameSession = session.fromPartition("persist:game");

    await gameSession.clearStorageData({
      storages: ["serviceworkers"],
    });

    console.log("Cleared all Service Worker registrations from session");

    gameSession.webRequest.onBeforeRequest(
      { urls: ["*://*/*"] },
      (details, callback) => {
        if (
          details.url.includes("service-worker") ||
          details.url.includes("sw.js") ||
          details.url.includes("/sw/")
        ) {
          console.log("Blocking Service Worker:", details.url);
          callback({ cancel: true });
        } else {
          callback({});
        }
      },
    );
  };
}