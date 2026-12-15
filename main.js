// Processo principal do Electron: cria a janela e oferece ao app
// salvar/abrir arquivos e "sempre no topo".
const { app, BrowserWindow, ipcMain, dialog, session, Menu } = require('electron');
const path = require('path');
const fs = require('fs/promises');

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#0d0f12',
    title: 'Deadlock Minimapa Tático',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
}

app.whenReady().then(() => {
  // As imagens do mapa/heróis vêm de um CDN sem cabeçalho CORS. Sem ele o
  // canvas fica "contaminado" e não dá pra exportar PNG. Adicionamos o
  // cabeçalho só para esse host de assets.
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: ['https://assets-bucket.deadlock-api.com/*'] },
    (details, callback) => {
      const headers = details.responseHeaders || {};
      headers['Access-Control-Allow-Origin'] = ['*'];
      callback({ responseHeaders: headers });
    }
  );

  Menu.setApplicationMenu(null);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---- IPC ----

ipcMain.handle('save-file', async (_e, { defaultName, data, encoding, filters }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: defaultName,
    filters: filters || [{ name: 'Todos', extensions: ['*'] }],
  });
  if (canceled || !filePath) return null;
  if (encoding === 'dataurl') {
    const base64 = data.split(',')[1];
    await fs.writeFile(filePath, Buffer.from(base64, 'base64'));
  } else if (encoding === 'binary') {
    // Uint8Array vindo da interface (ex.: o zip dos momentos)
    await fs.writeFile(filePath, Buffer.from(data));
  } else {
    await fs.writeFile(filePath, data, 'utf8');
  }
  return filePath;
});

ipcMain.handle('open-file', async (_e, { filters }) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: filters || [{ name: 'Todos', extensions: ['*'] }],
  });
  if (canceled || !filePaths.length) return null;
  return fs.readFile(filePaths[0], 'utf8');
});

ipcMain.handle('toggle-always-on-top', () => {
  const next = !win.isAlwaysOnTop();
  win.setAlwaysOnTop(next, 'floating');
  return next;
});

ipcMain.handle('toggle-fullscreen', () => {
  win.setFullScreen(!win.isFullScreen());
  return win.isFullScreen();
});
