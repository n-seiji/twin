/**
 * 検証用の twin を、本人の作業の邪魔をせずに動かす。twin.mjs が NODE_OPTIONS で Electron に読ませる。
 * 窓は「表示中」のまま透明にし、クリックも受けない（隠すと、画面の描画と撮影が止まる）
 */
const Module = require('node:module');

if (process.versions.electron && process.type === 'browser') {
  const load = Module._load;
  let patched;
  Module._load = function (request, ...rest) {
    const electron = load.call(this, request, ...rest);
    if (request !== 'electron') return electron;
    if (patched) return patched;
    const { app, BrowserWindow } = electron;
    app.setActivationPolicy('accessory'); // Dock に出さず、前面のアプリを変えない
    app.focus = () => {};
    class BackgroundWindow extends BrowserWindow {
      constructor(options = {}) {
        super({ ...options, show: false, focusable: false, opacity: 0 });
        this.setIgnoreMouseEvents(true);
        if (options.show !== false) this.showInactive();
      }
      show() {
        this.showInactive();
      }
      focus() {}
    }
    patched = new Proxy(
      {},
      {
        get: (_, key) =>
          key === 'BrowserWindow' ? BackgroundWindow : electron[key],
        has: (_, key) => key in electron,
      },
    );
    return patched;
  };
}
