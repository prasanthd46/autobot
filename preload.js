const { contextBridge, ipcRenderer } = require("electron");

/**
 * Expose a SAFE, LIMITED API to the renderer.
 * No Node access in the UI, only these controlled actions.
 */
contextBridge.exposeInMainWorld("sys", {
  // ---- Mouse ----
  move: (coords) => ipcRenderer.invoke("sys:move", coords),
  leftClick: () => ipcRenderer.invoke("sys:leftClick"),
  rightClick: () => ipcRenderer.invoke("sys:rightClick"),

  // ---- Window / Keyboard ----
  altTab: () => ipcRenderer.invoke("sys:altTab"),
  closeApp: () => ipcRenderer.invoke("sys:closeApp"),
  minimize: () => ipcRenderer.invoke("sys:minimize"),
  showDesktop: () => ipcRenderer.invoke("sys:showDesktop"),
  type: (text) => ipcRenderer.invoke("sys:type", { text }),
  enter: () => ipcRenderer.invoke("sys:enter"),

  // ---- System ----
  open: (target) => ipcRenderer.invoke("sys:open", { target }),
  setVolume: (value) => ipcRenderer.invoke("sys:setVolume", { value }),
  getVolume: () => ipcRenderer.invoke("sys:getVolume"),

  // ---- Debug ----
  log: (msg) => ipcRenderer.send("renderer-log", msg)
});
