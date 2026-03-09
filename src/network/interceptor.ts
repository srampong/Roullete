import { WebContentsView } from "electron";
import { TABLENAME } from "../data/contants";

export class Interceptor {
    webcontensView : WebContentsView
    interceptorRegistered = false;
    constructor(view: WebContentsView) {
        this.webcontensView = view
    }

startInterceptor = async (webContents: Electron.WebContents) => {

  if (this.interceptorRegistered) {
    return;
  }

  try {

    webContents.debugger.attach("1.3");

    await webContents.debugger.sendCommand("Network.enable");

    await webContents.debugger.sendCommand("ServiceWorker.enable");

    await webContents.debugger.sendCommand("ServiceWorker.stopAllWorkers");

    await webContents.debugger.sendCommand("Network.setRequestInterception", {
      patterns: [
        {
          urlPattern: "*config*",
          interceptionStage: "HeadersReceived",
        },
      ],
    });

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

    webContents.debugger.on("message", async (event, method, params: any) => {
      if (method.startsWith("ServiceWorker.")) {
        if (method === "ServiceWorker.workerRegistrationUpdated") {
          params.registrations.forEach(async (reg: any) => {
            try {
              await webContents.debugger.sendCommand(
                "ServiceWorker.unregister",
                {
                  scopeURL: reg.scopeURL,
                },
              );
            } catch (err) {
              console.log("Could not unregister SW:", err.message);
            }
          });
        }
      }

      if (method === "Network.requestIntercepted") {
        const { interceptionId, request } = params;

        if (request.url.includes("/config")) {
          console.log("Network intercepted /config request!");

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
            data.tableName = TABLENAME;
            data.intercepted = true;
            data.modifiedBy = "Network.requestIntercepted";
            data.timestamp = Date.now();

            bodyText = JSON.stringify(data);
            console.log("Modified config via Network interception!");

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
            console.error(" Network interception error:", error.message);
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
          "Network.requestWillBeSent - /config:",
          params.request.url,
        );
      }

      if (
        method === "Network.responseReceived" &&
        params.response?.url?.includes("/config")
      ) {
        console.log(
          "Network.responseReceived - /config:",
          params.response.url,
        );
        if (params.response.fromServiceWorker) {
          console.log(
            "WARNING: Response served by Service Worker - may bypass interception!",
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

        if (request.url.includes("/config")) {
          console.log("Fetch.requestPaused:", request.url);
          console.log("Status:", responseStatusCode || "N/A");
          console.log("Error:", responseErrorReason || "None");
        }

        const isConfigRelated = request.url.includes("/config");
        if (request.url.includes("/config")) {
          console.log("Is /config request?", isConfigRelated);
        }

        if (isConfigRelated && responseStatusCode && !responseErrorReason) {
          if (responseStatusCode >= 300 && responseStatusCode < 400) {
            console.log(`Skipping redirect (${responseStatusCode})`);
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
            console.log(`Skipping non-JSON response (${contentType})`);
            await webContents.debugger.sendCommand("Fetch.continueRequest", {
              requestId,
            });
            return;
          }

          try {
    
            const responseBody = await webContents.debugger.sendCommand(
              "Fetch.getResponseBody",
              { requestId },
            );

            let bodyText = responseBody.base64Encoded
              ? Buffer.from(responseBody.body, "base64").toString()
              : responseBody.body;

            try {
              const data = JSON.parse(bodyText);

              console.log(
                `[config] Response size:`,
                JSON.stringify(data).length,
                "bytes",
              );

              data.tableName = TABLENAME;
              data.intercepted = true;
              data.timestamp = Date.now();

              bodyText = JSON.stringify(data);

              await webContents.debugger.sendCommand("Fetch.fulfillRequest", {
                requestId,
                responseCode: responseStatusCode,
                responseHeaders: responseHeaders || [],
                body: Buffer.from(bodyText).toString("base64"),
              });
              return;

            } catch (parseError: any) {
              console.error("JSON parse error for", request.url);
              console.error("Error:", parseError.message);
            }
          } catch (error: any) {
            console.error("Error processing request:", request.url);
            console.error("Error:", error.message);
          }
        }

        // For all other requests or on error, continue without modification
        try {
          await webContents.debugger.sendCommand("Fetch.continueRequest", {
            requestId,
          });
          // Only log /config continues
          if (isConfigRelated) {
            console.log("Continued without modification:", request.url);
          }
        } catch (error: any) {
          if (request.url.includes("/config")) {
            console.error("Failed to continue request:", error.message);
          }
        }
      }
    });

    // Handle debugger detach
    webContents.debugger.on("detach", (event, reason) => {
      console.log("CDP Debugger detached:", reason);
      this.interceptorRegistered = false;
    });

    // Re-enable Fetch domain on navigation to ensure we capture requests from new pages
    webContents.on("did-navigate", async (event, url) => {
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
      } catch (error: any) {
        console.error(
          "Failed to re-enable after navigation:",
          error.message,
        );
      }
    });

    // Also handle in-page navigations (hash changes, etc.)
    webContents.on("did-navigate-in-page", async (event, url) => {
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
      } catch (error: any) {
        console.error(
          "Failed to re-enable after in-page navigation:",
          error.message,
        );
      }
    });

    this.interceptorRegistered = true;
  } catch (error: any) {
    console.error("Failed to setup CDP interceptor:", error.message);
  }
};
}