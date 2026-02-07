const { app, BrowserWindow, ipcMain, systemPreferences, screen } = require("electron");
const path = require("path");

const { mouse, keyboard, Key, Point } = require("@nut-tree-fork/nut-js");
const openApp = require("open");
const loudness = require("loudness");

/* -------------------------------------------------
   BASIC ELECTRON WINDOW
-------------------------------------------------- */

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: "#0f1115",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  // CAMERA PERMISSION (important for Windows)
  const ses = win.webContents.session;

  ses.setPermissionCheckHandler((_wc, permission) => {
    if (permission === "camera" || permission === "media") return true;
    return false;
  });

  ses.setPermissionRequestHandler((_wc, permission, cb) => {
    if (permission === "camera" || permission === "media") cb(true);
    else cb(false);
  });

  win.loadFile("index.html");

  // uncomment while debugging
  // win.webContents.openDevTools({ mode: "detach" });
}

app.whenReady().then(async () => {
  if (process.platform === "darwin") {
    await systemPreferences.askForMediaAccess("camera");
  }
  createWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

/* -------------------------------------------------
   HELPERS
-------------------------------------------------- */

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

/* -------------------------------------------------
   MOUSE CONTROL
-------------------------------------------------- */

ipcMain.handle("sys:move", async (_e, { x, y }) => {
  try {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const px = Math.round(clamp01(x) * width);
    const py = Math.round(clamp01(y) * height);

    await mouse.setPosition(new Point(px, py));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle("sys:leftClick", async () => {
  await mouse.leftClick();
  return { ok: true };
});

ipcMain.handle("sys:rightClick", async () => {
  await mouse.rightClick();
  return { ok: true };
});

/* -------------------------------------------------
   KEYBOARD / WINDOW ACTIONS (NO C++ MODULES)
-------------------------------------------------- */

// ALT + TAB
ipcMain.handle("sys:altTab", async () => {
  await keyboard.pressKey(Key.Alt);
  await keyboard.tapKey(Key.Tab);
  await keyboard.releaseKey(Key.Alt);
  return { ok: true };
});

// CLOSE APP (ALT + F4)
ipcMain.handle("sys:closeApp", async () => {
  await keyboard.pressKey(Key.Alt);
  await keyboard.tapKey(Key.F4);
  await keyboard.releaseKey(Key.Alt);
  return { ok: true };
});

// SHOW DESKTOP (WIN + D)
ipcMain.handle("sys:showDesktop", async () => {
  await keyboard.pressKey(Key.LeftWin);
  await keyboard.tapKey(Key.D);
  await keyboard.releaseKey(Key.LeftWin);
  return { ok: true };
});

// MINIMIZE WINDOW (WIN + DOWN)
ipcMain.handle("sys:minimize", async () => {
  await keyboard.pressKey(Key.LeftWin);
  await keyboard.tapKey(Key.Down);
  await keyboard.releaseKey(Key.LeftWin);
  return { ok: true };
});

// TYPE TEXT
ipcMain.handle("sys:type", async (_e, { text }) => {
  await keyboard.type(text);
  return { ok: true };
});

// PRESS ENTER
ipcMain.handle("sys:enter", async () => {
  await keyboard.tapKey(Key.Enter);
  return { ok: true };
});

/* -------------------------------------------------
   SYSTEM CONTROL
-------------------------------------------------- */

// OPEN APP / URL
ipcMain.handle("sys:open", async (_e, { target }) => {
  await openApp(target);
  return { ok: true };
});

// SET VOLUME (0–100)
ipcMain.handle("sys:setVolume", async (_e, { value }) => {
  const v = Math.max(0, Math.min(100, value));
  await loudness.setVolume(v);
  return { ok: true };
});

// GET VOLUME
ipcMain.handle("sys:getVolume", async () => {
  const v = await loudness.getVolume();
  return { ok: true, value: v };
});
