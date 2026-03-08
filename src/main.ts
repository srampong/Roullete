import {
  app,
  BrowserWindow,
  ipcMain,
  WebContentsView,
  session,
  globalShortcut,
} from "electron";
import path from "node:path";
import started from "electron-squirrel-startup";
import { GAME_URL } from "./data/contants";
import axios from "axios";

// Using Chrome DevTools Protocol (CDP) for /config interception - no protocol hijacking

let gameWebContentsView: WebContentsView | null = null;
let mainWindow: BrowserWindow | null = null;
let interceptorRegistered = false; // Track if interceptor is already registered
const tableName = "LOCAL Roulette";

// CONFIG: Set to false to disable interception for debugging
const ENABLE_INTERCEPTOR = true; // DISABLED - Testing if this fixes auth issues

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

const createWindow = () => {
  // Create the browser window.
  mainWindow = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false, // Should be false with contextIsolation
      // webSecurity: false, // Disable web security for external content
      // allowRunningInsecureContent: true,
      // sandbox: false,
    },
  });

  // and load the index.html of the app.
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }

  // Open the DevTools.
  mainWindow.webContents.openDevTools();
};

const startInterceptor = async (webContents: Electron.WebContents) => {
  // Prevent registering multiple times
  if (interceptorRegistered) {
    console.log("⚠️ Interceptor already registered, skipping...");
    return;
  }

  try {
    // Attach Chrome DevTools Protocol debugger
    webContents.debugger.attach("1.3");
    console.log("✅ CDP Debugger attached");

    // Enable Network domain first
    await webContents.debugger.sendCommand("Network.enable");
    console.log("✅ Network domain enabled");

    // Enable ServiceWorker domain to control Service Workers
    await webContents.debugger.sendCommand("ServiceWorker.enable");
    console.log("✅ ServiceWorker domain enabled");

    // Unregister all Service Workers
    await webContents.debugger.sendCommand("ServiceWorker.stopAllWorkers");
    console.log("🧹 Stopped all Service Workers via CDP");

    // Try Network.setRequestInterception instead of Fetch
    await webContents.debugger.sendCommand("Network.setRequestInterception", {
      patterns: [
        {
          urlPattern: "*config*",
          interceptionStage: "HeadersReceived", // Intercept after headers but before body
        },
      ],
    });
    console.log("✅ Network interception enabled for /config");

    // Also enable Fetch as backup - use BOTH Request and Response stages
    await webContents.debugger.sendCommand("Fetch.enable", {
      patterns: [
        {
          urlPattern: "*config*", // Specifically target config
          requestStage: "Request", // Intercept early, before Service Worker
        },
        {
          urlPattern: "*", // All other XHR requests
          requestStage: "Response",
          resourceType: "XHR", // Only intercept XHR/Fetch requests
        },
      ],
    });
    console.log("✅ Fetch domain enabled (Request+Response stages)");

    // Listen for ALL CDP events to debug
    webContents.debugger.on("message", async (event, method, params: any) => {
      // Log Service Worker events
      if (method.startsWith("ServiceWorker.")) {
        console.log(`🔧 ${method}:`, params);

        if (method === "ServiceWorker.workerRegistrationUpdated") {
          console.log(
            "⚠️ Service Worker trying to register:",
            params.registrations,
          );
          // Try to unregister it immediately
          params.registrations.forEach(async (reg: any) => {
            try {
              await webContents.debugger.sendCommand(
                "ServiceWorker.unregister",
                {
                  scopeURL: reg.scopeURL,
                },
              );
              console.log("🚫 Unregistered Service Worker:", reg.scopeURL);
            } catch (err) {
              console.log("Could not unregister SW:", err.message);
            }
          });
        }
      }

      // Handle Network.requestIntercepted (from Network.setRequestInterception)
    
      if (method === "Network.requestIntercepted") {
        console.log("🔥 Network.requestIntercepted:", params.request.url);
        const { interceptionId, request } = params;

        if (request.url.includes("/config")) {
          console.log("🎯 Network intercepted /config request!");

          try {
            // Get the response body
            const responseBody = await webContents.debugger.sendCommand(
              "Network.getResponseBody",
              { requestId: params.requestId },
            );

            let bodyText = responseBody.base64Encoded
              ? Buffer.from(responseBody.body, "base64").toString()
              : responseBody.body;

            const data = JSON.parse(bodyText);
            data.tableName = tableName;
            data.intercepted = true;
            data.modifiedBy = "Network.requestIntercepted";
            data.timestamp = Date.now();

            bodyText = JSON.stringify(data);
            console.log("✨ Modified config via Network interception!");

            // Continue with modified body
            await webContents.debugger.sendCommand(
              "Network.continueInterceptedRequest",
              {
                interceptionId,
                rawResponse: Buffer.from(bodyText).toString("base64"),
              },
            );
            return;
          } catch (error: any) {
            console.error("❌ Network interception error:", error.message);
          }
        }

        // Continue without modification
        await webContents.debugger.sendCommand(
          "Network.continueInterceptedRequest",
          {
            interceptionId,
          },
        );
        return;
      }
        

      // Log Network events for /config requests
      if (
        method === "Network.requestWillBeSent" &&
        params.request?.url?.includes("/config")
      ) {
        console.log(
          "🌐 Network.requestWillBeSent - /config:",
          params.request.url,
        );
        console.log("   Full URL:", params.request.url);
        console.log("   Method:", params.request.method);
        console.log("   Resource Type:", params.type);
      }

      if (
        method === "Network.responseReceived" &&
        params.response?.url?.includes("/config")
      ) {
        console.log(
          "🌐 Network.responseReceived - /config:",
          params.response.url,
        );
        console.log("   Status:", params.response.status);
        console.log(
          "   From Service Worker:",
          params.response.fromServiceWorker,
        );
        console.log("   From Disk Cache:", params.response.fromDiskCache);
        console.log("   Protocol:", params.response.protocol);

        // If from Service Worker, log warning
        if (params.response.fromServiceWorker) {
          console.log(
            "⚠️ WARNING: Response served by Service Worker - may bypass interception!",
          );
        }
      }

      if (method === "Fetch.requestPaused") {
        const {
          requestId,
          request,
          responseStatusCode,
          responseHeaders,
          responseErrorReason,
        } = params;

        // Only log /config requests
        if (request.url.includes("/config")) {
          console.log("🎯 Fetch.requestPaused:", request.url);
          console.log("   Status:", responseStatusCode || "N/A");
          console.log("   Error:", responseErrorReason || "None");
        }

        // Check if this is a config request with a valid response
        const isConfigRelated = request.url.includes("/config");
        if (request.url.includes("/config")) {
          console.log("   Is /config request?", isConfigRelated);
        }

        if (isConfigRelated && responseStatusCode && !responseErrorReason) {
          // Skip redirects (3xx) - they don't have response bodies
          if (responseStatusCode >= 300 && responseStatusCode < 400) {
            console.log(`↪️  Skipping redirect (${responseStatusCode})`);
            await webContents.debugger.sendCommand("Fetch.continueRequest", {
              requestId,
            });
            return;
          }

          // Check if response is JSON by looking at Content-Type header
          const contentTypeHeader = responseHeaders?.find(
            (h: any) => h.name.toLowerCase() === "content-type",
          );
          const contentType = contentTypeHeader?.value || "";
          const isJson =
            contentType.includes("application/json") ||
            contentType.includes("text/json");

          if (!isJson) {
            console.log(`⏭️  Skipping non-JSON response (${contentType})`);
            await webContents.debugger.sendCommand("Fetch.continueRequest", {
              requestId,
            });
            return;
          }

          try {
            // Get the response body
            const responseBody = await webContents.debugger.sendCommand(
              "Fetch.getResponseBody",
              { requestId },
            );
            console.log("📥 Response body received for", request.url);

            // Decode base64 if needed
            let bodyText = responseBody.base64Encoded
              ? Buffer.from(responseBody.body, "base64").toString()
              : responseBody.body;

            // Parse and modify JSON
            try {
              const data = JSON.parse(bodyText);

              console.log(
                `📦 [config] Response keys:`,
                Object.keys(data).slice(0, 10).join(", "),
              );
              console.log(
                `📊 [config] Response size:`,
                JSON.stringify(data).length,
                "bytes",
              );

              // ===== MODIFY CONFIG HERE =====
              data.tableName = tableName;
              data.intercepted = true;
              data.modifiedBy = "CDP";
              data.modifiedEndpoint = "config";
              data.timestamp = Date.now();
              // Add your custom modifications here
              // ==================================

              console.log(`✨ [config] Modified successfully!`);

              // Convert back to string
              bodyText = JSON.stringify(data);

              // Fulfill with modified response
              await webContents.debugger.sendCommand("Fetch.fulfillRequest", {
                requestId,
                responseCode: responseStatusCode,
                responseHeaders: responseHeaders || [],
                body: Buffer.from(bodyText).toString("base64"),
              });
              return; // Exit early after fulfilling
            } catch (parseError: any) {
              console.error("❌ JSON parse error for", request.url);
              console.error("   First 200 chars:", bodyText.substring(0, 200));
              console.error("   Error:", parseError.message);
            }
          } catch (error: any) {
            console.error("❌ Error processing request:", request.url);
            console.error("   Error:", error.message);
            // Fall through to continue request below
          }
        }

        // For all other requests or on error, continue without modification
        try {
          await webContents.debugger.sendCommand("Fetch.continueRequest", {
            requestId,
          });
          // Only log /config continues
          if (isConfigRelated) {
            console.log("➡️  Continued without modification:", request.url);
          }
        } catch (error: any) {
          if (request.url.includes("/config")) {
            console.error("❌ Failed to continue request:", error.message);
          }
        }
      }
    });

    // Handle debugger detach
    webContents.debugger.on("detach", (event, reason) => {
      console.log("⚠️ CDP Debugger detached:", reason);
      interceptorRegistered = false;
    });

    // Re-enable Fetch domain on navigation to ensure we capture requests from new pages
    webContents.on("did-navigate", async (event, url) => {
      console.log("🧭 Navigation detected:", url);
      try {
        // Disable first, then re-enable to ensure clean state
        await webContents.debugger.sendCommand("Fetch.disable");
        await webContents.debugger.sendCommand("Network.enable");
        await webContents.debugger.sendCommand("ServiceWorker.enable");
        await webContents.debugger.sendCommand("ServiceWorker.stopAllWorkers");
        await webContents.debugger.sendCommand(
          "Network.setRequestInterception",
          {
            patterns: [
              {
                urlPattern: "*config*",
                interceptionStage: "HeadersReceived",
              },
            ],
          },
        );
        await webContents.debugger.sendCommand("Fetch.enable", {
          patterns: [
            {
              urlPattern: "*config*",
              requestStage: "Request",
            },
            {
              urlPattern: "*",
              requestStage: "Response",
              resourceType: "XHR",
            },
          ],
        });
        console.log("✅ Domains re-enabled after navigation");
      } catch (error: any) {
        console.error(
          "❌ Failed to re-enable after navigation:",
          error.message,
        );
      }
    });

    // Also handle in-page navigations (hash changes, etc.)
    webContents.on("did-navigate-in-page", async (event, url) => {
      console.log("🔄 In-page navigation detected:", url);
      try {
        // Disable first, then re-enable to ensure clean state
        await webContents.debugger.sendCommand("Fetch.disable");
        await webContents.debugger.sendCommand("Network.enable");
        await webContents.debugger.sendCommand("ServiceWorker.enable");
        await webContents.debugger.sendCommand("ServiceWorker.stopAllWorkers");
        await webContents.debugger.sendCommand(
          "Network.setRequestInterception",
          {
            patterns: [
              {
                urlPattern: "*config*",
                interceptionStage: "HeadersReceived",
              },
            ],
          },
        );
        await webContents.debugger.sendCommand("Fetch.enable", {
          patterns: [
            {
              urlPattern: "*config*",
              requestStage: "Request",
            },
            {
              urlPattern: "*",
              requestStage: "Response",
              resourceType: "XHR",
            },
          ],
        });
        console.log("✅ Domains re-enabled after in-page navigation");
      } catch (error: any) {
        console.error(
          "❌ Failed to re-enable after in-page navigation:",
          error.message,
        );
      }
    });

    interceptorRegistered = true;
    console.log("✅ CDP interception active for /config requests");
  } catch (error: any) {
    console.error("❌ Failed to setup CDP interceptor:", error.message);
  }
};

const loadGame = async () => {
  try {
    const response = await getPlayableUrl();
    return response;
  } catch (error) {
    console.error("Error loading game:", error);
  }
};

const getPlayableUrl = async () => {
  try {
    const response = await axios.get(GAME_URL, {
      timeout: 10000,
    });

    console.log(response.data);

    return {
      success: true,
      data: response.data,
    };
  } catch (error) {
    return {
      success: false,
      error: error.message || "Unknown error occurred",
    };
  }
};

// Setup keyboard shortcuts for toggling DevTools
const setupDevToolsShortcuts = () => {
  // Unregister any existing shortcuts first
  globalShortcut.unregisterAll();

  // F12 - Toggle game DevTools
  globalShortcut.register("F12", () => {
    if (gameWebContentsView) {
      if (gameWebContentsView.webContents.isDevToolsOpened()) {
        gameWebContentsView.webContents.closeDevTools();
        console.log("🔧 Game DevTools closed");
      } else {
        gameWebContentsView.webContents.openDevTools();
        console.log("🔧 Game DevTools opened");
      }
    }
  });

  // Ctrl+Shift+I - Toggle game DevTools
  globalShortcut.register("CommandOrControl+Shift+I", () => {
    if (gameWebContentsView) {
      if (gameWebContentsView.webContents.isDevToolsOpened()) {
        gameWebContentsView.webContents.closeDevTools();
        console.log("🔧 Game DevTools closed");
      } else {
        gameWebContentsView.webContents.openDevTools();
        console.log("🔧 Game DevTools opened");
      }
    }
  });

  // Ctrl+Shift+J - Toggle main window DevTools
  globalShortcut.register("CommandOrControl+Shift+J", () => {
    if (mainWindow) {
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools();
        console.log("🔧 Main DevTools closed");
      } else {
        mainWindow.webContents.openDevTools();
        console.log("🔧 Main DevTools opened");
      }
    }
  });

  console.log("⌨️ DevTools shortcuts registered:");
  console.log("  - F12 or Ctrl+Shift+I: Toggle Game DevTools");
  console.log("  - Ctrl+Shift+J: Toggle Main Window DevTools");
};

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on("ready", createWindow);

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
app.whenReady().then(() => {
  // DON'T start interceptor here - wait until after page loads
  // startInterceptor();
});

ipcMain.on("start-game", async (event, args) => {
  console.log("Start game event received:", args);
  const getPlayResponse = await loadGame();

  if (getPlayResponse?.success && mainWindow) {
    try {
      console.log("🎮 Creating game view...");

      gameWebContentsView = new WebContentsView({
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          partition: "persist:game", // Persistent session keeps auth
          webSecurity: false, // Required to inject scripts
          allowRunningInsecureContent: true,
        },
      });

      // Disable Service Workers to prevent them from intercepting requests
      const gameSession = session.fromPartition("persist:game");

      // Clear Service Worker registrations from the session
      await gameSession.clearStorageData({
        storages: ["serviceworkers"],
      });
      console.log("🧹 Cleared all Service Worker registrations from session");

      // Block Service Worker registration
      gameSession.webRequest.onBeforeRequest(
        { urls: ["*://*/*"] },
        (details, callback) => {
          if (
            details.url.includes("service-worker") ||
            details.url.includes("sw.js") ||
            details.url.includes("/sw/")
          ) {
            console.log("🚫 Blocking Service Worker:", details.url);
            callback({ cancel: true });
          } else {
            callback({});
          }
        },
      );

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

        // Start CDP interceptor AFTER initial page loads
        if (ENABLE_INTERCEPTOR && !interceptorRegistered) {
          console.log("⏰ Starting CDP interceptor after DOM ready...");
          startInterceptor(gameWebContentsView.webContents).catch((err) => {
            console.error("Failed to start interceptor:", err);
          });
        }
      });

      gameWebContentsView.webContents.on("did-start-loading", () => {
        // console.log("🔄 Game started loading...");
      });

      gameWebContentsView.webContents.on("did-finish-load", () => {
        console.log("✅ Game page loaded successfully!");
        gameWebContentsView.setBackgroundColor("#000000");

        // Setup keyboard shortcuts for game devtools
        setupDevToolsShortcuts();
      });

      gameWebContentsView.webContents.on(
        "did-fail-load",
        (event, errorCode, errorDescription, validatedURL) => {
          console.error(
            "❌ Game failed to load:",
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
          console.log(`[Game Console]: ${message}`);
        },
      );

      // Load game with normal HTTPS URL
      const gameUrl = getPlayResponse.data.result;
      console.log("🎮 Loading game with HTTPS:", gameUrl);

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

      console.log("Game WebContentsView created");
    } catch (error) {
      console.error("Error creating WebContentsView:", error);
    }
  }

  event.reply("start-game-response", getPlayResponse);
});
