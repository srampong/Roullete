/**
 * This file will automatically be loaded by vite and run in the "renderer" context.
 * To learn more about the differences between the "main" and the "renderer" context in
 * Electron, visit:
 *
 * https://electronjs.org/docs/tutorial/process-model
 *
 * By default, Node.js integration in this file is disabled. When enabling Node.js integration
 * in a renderer process, please be aware of potential security implications. You can read
 * more about security risks here:
 *
 * https://electronjs.org/docs/tutorial/security
 *
 * To enable Node.js integration in this file, open up `main.ts` and enable the `nodeIntegration`
 * flag:
 *
 * ```
 *  // Create the browser window.
 *  mainWindow = new BrowserWindow({
 *    width: 800,
 *    height: 600,
 *    webPreferences: {
 *      nodeIntegration: true
 *    }
 *  });
 * ```
 */

import "./index.css";

document.addEventListener("DOMContentLoaded", async () => {

  const iframe =  document.getElementById("game-iframe") as HTMLIFrameElement;
  const loader = document.getElementById("loader") as HTMLParagraphElement;

  //(window as any).electron.removeAllListeners("start-game-response");
  (window as any).electron.onGetStartGameResponse((event, response) => {
    console.log("Received response from main process:", response);
    if (response.success) {
      loader.style.display = "none";
      iframe.style.display = "block";
      iframe.src = response.data;
    } else {
      loader.textContent = "Failed to load game. Please try again.";
    }
  });

  await (window as any).electron.startGame();

});


