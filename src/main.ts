import {
  app,
  BrowserWindow,
  ipcMain,
  WebContentsView,
  globalShortcut,
} from "electron";
import path from "node:path";
import started from "electron-squirrel-startup";

import { Game } from "./core/game";
import { GameSession } from "./core/session";
import { Interceptor } from "./network/interceptor";


let gameWebContentsView: WebContentsView | null = null;
let mainWindow: BrowserWindow | null = null;


if (started) {
  app.quit();
}

const createWindow = () => {
  mainWindow = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }
};

const setupDevToolsShortcuts = () => {
  // Unregister any existing shortcuts first
  globalShortcut.unregisterAll();

  // F12 - Toggle game DevTools
  globalShortcut.register("F12", () => {
    if (gameWebContentsView) {
      if (gameWebContentsView.webContents.isDevToolsOpened()) {
        gameWebContentsView.webContents.closeDevTools();
      } else {
        gameWebContentsView.webContents.openDevTools();
      }
    }
  });

  // Ctrl+Shift+I - Toggle game DevTools
  globalShortcut.register("CommandOrControl+Shift+I", () => {
    if (gameWebContentsView) {
      if (gameWebContentsView.webContents.isDevToolsOpened()) {
        gameWebContentsView.webContents.closeDevTools();
      } else {
        gameWebContentsView.webContents.openDevTools();
      }
    }
  });

  // Ctrl+Shift+J/I - Toggle main window DevTools
  globalShortcut.register("CommandOrControl+Shift+J", () => {
    if (mainWindow) {
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools();
      } else {
        mainWindow.webContents.openDevTools();
      }
    }
  });
};

app.on("ready", createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});


ipcMain.on("start-game", async (event, args) => {
  const game = new Game(true)
  const getLoadUrl = await game.getloadUrl()

  if (getLoadUrl?.success && mainWindow) {
    try {

      gameWebContentsView = new WebContentsView({
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          partition: "persist:game",
        },
      });


      const gameSession = new GameSession("persist:game")
      gameSession.startSession()

      const interceptor = new Interceptor(gameWebContentsView);

      mainWindow.contentView.addChildView(gameWebContentsView);

      const { width, height } = mainWindow.getContentBounds();
      gameWebContentsView.setBounds({
        x: 0,
        y: 0,
        width: width,
        height: height,
      });

      // Forcefully unregister ALL Service Workers from the page after DOM loads
      gameWebContentsView.webContents.on("dom-ready", () => {
        gameWebContentsView.webContents
          .executeJavaScript(
            `
          (async () => {
            if ('serviceWorker' in navigator) {
              const registrations = await navigator.serviceWorker.getRegistrations();
              console.log('[SW Check] Found ' + registrations.length + ' Service Worker registrations');
              
              for (const reg of registrations) {
                console.log('[SW Unregister] Unregistering:', reg.scope);
                await reg.unregister();
                console.log('[SW Unregister] Successfully unregistered:', reg.scope);
              }
              
              const remaining = await navigator.serviceWorker.getRegistrations();
              console.log('[SW Check] Remaining Service Workers:', remaining.length);
            }
          })();
        `,
          )
          .catch((err) =>
            console.log("Could not unregister Service Workers:", err),
          );

        if (game.enable_interceptor && !interceptor.interceptorRegistered) {
          interceptor.startInterceptor(gameWebContentsView.webContents).catch((err) => {
            console.error("Failed to start interceptor:", err);
          });
        }
      });

      gameWebContentsView.webContents.on("did-start-loading", () => {
         console.log("Game started loading...");
      });

      gameWebContentsView.webContents.on("did-finish-load", () => {
        gameWebContentsView.setBackgroundColor("#000000");
        setupDevToolsShortcuts();
      });

      gameWebContentsView.webContents.on(
        "did-fail-load",
        (event, errorCode, errorDescription, validatedURL) => {
          console.error(
            "Game failed to load:",
            errorCode,
            errorDescription,
            validatedURL,
          );
        },
      );

      gameWebContentsView.webContents.on(
        "console-message",
        (event, level, message, line, sourceId) => {
          // Log all game console messages to see if our injection is working
          console.log(`[Game Console]: ${message},${sourceId}:${line}`);
        },
      );

      // Load game with normal HTTPS URL
      const gameUrl = getLoadUrl.data.result;

      gameWebContentsView.webContents.loadURL(gameUrl);

      mainWindow.on("resize", () => {
        if (gameWebContentsView && mainWindow) {
          const { width, height } = mainWindow.getContentBounds();
          gameWebContentsView.setBounds({
            x: 0,
            y: 0,
            width: width,
            height: height,
          });
        }
      });

    } catch (error) {
      console.error("Error creating WebContentsView:", error);
    }
  }

  event.reply("start-game-response", getLoadUrl);
});
