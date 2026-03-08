import { contextBridge, ipcRenderer, IpcRendererEvent } from "electron";


contextBridge.exposeInMainWorld("electron", {
  ipcRenderer: {
    send_with_data: (channel: string, data: any ) => ipcRenderer.send(channel, data),
    send: (channel: string ) => ipcRenderer.send(channel),
    on: (channel: string, func: (...args: any[]) => any) => ipcRenderer.on(channel, (event: IpcRendererEvent, ...args: any[]) => func(...args))
  },
  startGame: () => ipcRenderer.send('start-game', undefined ),
  onGetStartGameResponse:  (callback : any) => ipcRenderer.on('start-game-response', callback),
});
