// Native frame; only the local dashboard may request a scan or change the theme.
using System;
using System.IO;
using System.Drawing;
using System.Diagnostics;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class DashboardWindow : Form
{
    // Language of the native frame only (title, message boxes). The page picks
    // its own language; this is set once in Main before the window is created.
    static bool UseEn;
    static string L(string zh, string en) { return UseEn ? en : zh; }

    readonly string root;
    readonly Uri page;
    readonly WebView2 view = new WebView2();
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly string themeFile;
    bool dark = true;
    bool scanning;
    AppUpdates appUpdates;
    System.Threading.CancellationTokenSource updateCancel;
    bool updating;
    readonly System.Windows.Forms.Timer updateRequests = new System.Windows.Forms.Timer();
    bool openingUpdatePanel;
    string updateBootScript;
    AppUpdates.Result updateState;
    Color surface = Color.FromArgb(20, 22, 26);
    Color foreground = Color.FromArgb(223, 228, 236);
    Color border = Color.FromArgb(47, 53, 63);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadLibrary(string path);
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);

    DashboardWindow(string baseDir)
    {
        root = baseDir;
        // The fragment is how the page learns the native frame's language; a
        // saved explicit choice in the page settings still takes priority.
        // Do NOT use a query here: .NET Framework's Uri escapes '?' in a file
        // URI into the path ("index.html%3F..."), which fails to load at all.
        page = new Uri(new Uri(Path.Combine(root, "index.html")).AbsoluteUri
            + "#lang=" + (UseEn ? "en" : "zh"));
        themeFile = Path.Combine(root, "data", "desktop-theme.json");
        // Fixed in both languages: the launcher finds this window by this title
        // and index.html carries the same <title>.
        Text = "WowAltBoard";
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1440, 900);
        MinimumSize = new Size(640, 420);
        AutoScaleMode = AutoScaleMode.Dpi;
        try { Icon = Icon.ExtractAssociatedIcon(Path.Combine(root, "\u9b54\u517d\u770b\u677f.exe")); } catch { }
        try { ApplyTheme(File.ReadAllText(themeFile), false); } catch { }
        BackColor = surface;
        view.DefaultBackgroundColor = surface;
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        new DesktopWindowState(this, root);
        updateRequests.Interval = 1000;
        updateRequests.Tick += async delegate {
            if (openingUpdatePanel || IsDisposed || view.CoreWebView2 == null || view.Source == null || !IsDashboard(view.Source.AbsoluteUri)) return;
            openingUpdatePanel = true;
            try {
                string request = AppUpdates.Safe(root, "data/app-update/show.request");
                if (File.Exists(request)) {
                    string opened = await view.CoreWebView2.ExecuteScriptAsync("Boolean(window.AE && AE.AppUpdates && AE.AppUpdates.open())");
                    if (opened == "true") File.Delete(request);
                }
            } catch { } finally { openingUpdatePanel = false; }
        };
        updateRequests.Start();
        Shown += async delegate {
            try {
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, "data", "webview2"));
                await view.EnsureCoreWebView2Async(env);
                view.CoreWebView2.Settings.AreHostObjectsAllowed = false;
                view.CoreWebView2.Settings.IsStatusBarEnabled = false;
                view.CoreWebView2.Settings.IsWebMessageEnabled = true;
                view.CoreWebView2.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e) {
                    if (IsDashboard(e.Uri)) return;
                    e.Cancel = true;
                    OpenExternal(e.Uri);
                };
                view.CoreWebView2.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e) {
                    e.Handled = true;
                    OpenExternal(e.Uri);
                };
                view.CoreWebView2.WebMessageReceived += delegate(object s, CoreWebView2WebMessageReceivedEventArgs e) {
                    if (!IsDashboard(e.Source)) return;
                    HandleWebMessage(e.WebMessageAsJson);
                };
                // A failed updater must never prevent opening the dashboard.
                try {
                    appUpdates = await System.Threading.Tasks.Task.Run(() => new AppUpdates(root));
                    await SetUpdateBoot(appUpdates.Current());
                } catch { appUpdates = null; }
                view.Source = page;
            } catch (Exception ex) {
                try { File.WriteAllText(Path.Combine(root, "data", "desktop-error.log"), ex.ToString()); } catch { }
                MessageBox.Show(L("\u684c\u9762\u7a97\u53e3\u521d\u59cb\u5316\u5931\u8d25\uff0c\u8bf7\u7528\u6d4f\u89c8\u5668\u6253\u5f00 index.html\u3002",
                    "The desktop window could not start. Open index.html in a browser instead."), Text);
                // Do not open a normal browser tab here: the tray owns this window
                // and must never accidentally close the user's unrelated browser tabs.
                Close();
            }
        };
    }
    async void HandleWebMessage(string text)
    {
        if (text.Length > 1024) return;
        try
        {
            var data = json.Deserialize<Dictionary<string, object>>(text);
            object type, request;
            if (data == null || !data.TryGetValue("type", out type) || !(type is string)) return;
            if ((string)type == "app-update") { await HandleUpdateMessage(data); return; }
            if ((string)type != "scan") { ApplyTheme(text, true); return; }
            if (!data.TryGetValue("id", out request) || !(request is string) ||
                !System.Text.RegularExpressions.Regex.IsMatch((string)request, "^[a-zA-Z0-9-]{1,80}$")) return;
            string id = (string)request;
            object sourceValue, fingerprintValue;
            data.TryGetValue("acceptSource", out sourceValue);
            data.TryGetValue("acceptFingerprint", out fingerprintValue);
            string acceptSource = sourceValue as string, acceptFingerprint = fingerprintValue as string;
            if ((sourceValue != null || fingerprintValue != null) &&
                (!System.Text.RegularExpressions.Regex.IsMatch(acceptSource ?? "", "^[a-f0-9]{64}$") ||
                 !System.Text.RegularExpressions.Regex.IsMatch(acceptFingerprint ?? "", "^[a-f0-9]{64}$")))
            { SendScanResult(id, "ACCEPT_CHANGED"); return; }
            if (updating) { SendScanResult(id, "SCAN_BUSY"); return; }
            if (scanning) { SendScanResult(id, "SCAN_BUSY"); return; }
            scanning = true;
            string error;
            try { error = await System.Threading.Tasks.Task.Run(() => DesktopScanner.Run(root, 120000, acceptSource, acceptFingerprint)); }
            finally { scanning = false; }
            SendScanResult(id, error);
        }
        catch { /* malformed messages must not escape an async UI callback */ }
    }
    async System.Threading.Tasks.Task SetUpdateBoot(AppUpdates.Result state)
    {
        updateState = state;
        if (updateBootScript != null) view.CoreWebView2.RemoveScriptToExecuteOnDocumentCreated(updateBootScript);
        updateBootScript = await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
            "window.AE_APP_UPDATE_BOOT=" + json.Serialize(state) + ";");
    }
    async System.Threading.Tasks.Task HandleUpdateMessage(Dictionary<string, object> data)
    {
        object request, action, auto;
        if (appUpdates == null || !data.TryGetValue("id", out request) || !(request is string) ||
            !System.Text.RegularExpressions.Regex.IsMatch((string)request, "^[a-zA-Z0-9-]{1,80}$") ||
            !data.TryGetValue("action", out action) || !(action is string)) return;
        string id = (string)request, command = (string)action;
        if (command == "cancel") { if (updateCancel != null) updateCancel.Cancel(); return; }
        if (Array.IndexOf(new[] { "status", "check", "download", "preferences", "auto", "apply", "rollback" }, command) < 0) return;
        if (updating) {
            SendUpdateResult(id, UpdateError("BUSY"), true);
            return;
        }
        if (command == "apply" || command == "rollback") {
            if (scanning) { SendUpdateResult(id, UpdateError("SCAN_BUSY"), true); return; }
            if (MessageBox.Show(this, command == "rollback"
                ? L("\u9000\u51fa\u5e76\u6062\u590d\u4e0a\u4e00\u6b21\u5e94\u7528\u7248\u672c\uff1f\u89d2\u8272\u6570\u636e\u4e0e\u8bbe\u7f6e\u4f1a\u4fdd\u7559\uff0c\u81ea\u52a8\u4e0b\u8f7d\u5c06\u5173\u95ed\u3002",
                    "Exit and restore the previous app version? Character data and settings are kept; automatic downloads will be turned off.")
                : L("\u9000\u51fa\u770b\u677f\u5e76\u5b89\u88c5\u5df2\u4e0b\u8f7d\u7684\u65b0\u7248\u672c\uff1f\u89d2\u8272\u6570\u636e\u4e0e\u8bbe\u7f6e\u4f1a\u4fdd\u7559\uff0c\u5b8c\u6210\u540e\u81ea\u52a8\u91cd\u5f00\u3002",
                    "Exit the board and install the downloaded update? Character data and settings are kept; the board reopens automatically when done."),
                L("\u5e94\u7528\u66f4\u65b0", "Apply update"), MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) {
                SendUpdateResult(id, appUpdates.Current(), true); return;
            }
            updating = true;
            try { await System.Threading.Tasks.Task.Run(() => appUpdates.LaunchWorker(command == "rollback")); Close(); }
            catch { SendUpdateResult(id, UpdateError("INSTALL_FAILED"), true); }
            finally { updating = false; }
            return;
        }
        bool automatic = data.TryGetValue("automatic", out auto) && auto is bool && (bool)auto;
        updating = true;
        updateCancel = new System.Threading.CancellationTokenSource();
        try {
            var result = await System.Threading.Tasks.Task.Run(() => appUpdates.Run(command, automatic, updateCancel.Token,
                progress => {
                    if (!IsDisposed && IsHandleCreated) BeginInvoke(new Action(() => SendUpdateResult(id, progress, false)));
                }));
            if (!IsDisposed && view.CoreWebView2 != null) {
                await SetUpdateBoot(result);
                SendUpdateResult(id, result, true);
            }
        } finally { updating = false; updateCancel.Dispose(); updateCancel = null; }
    }
    AppUpdates.Result UpdateError(string error) {
        var result = updateState == null ? new AppUpdates.Result() : json.Deserialize<AppUpdates.Result>(json.Serialize(updateState));
        result.phase = "error"; result.error = error; return result;
    }
    void SendUpdateResult(string id, AppUpdates.Result state, bool done)
    {
        updateState = state;
        if (IsDisposed || Disposing || view.CoreWebView2 == null || view.Source == null || !IsDashboard(view.Source.AbsoluteUri)) return;
        view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new { type = "app-update-result", id = id, state = state, done = done }));
    }
    void SendScanResult(string id, string error)
    {
        if (IsDisposed || Disposing || view.CoreWebView2 == null || view.Source == null || !IsDashboard(view.Source.AbsoluteUri)) return;
        view.CoreWebView2.PostWebMessageAsJson(json.Serialize(new {
            type = "scan-result", id = id, ok = error == null, error = error
        }));
    }
    bool IsDashboard(string value)
    {
        Uri uri;
        return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.IsFile &&
            String.Equals(uri.LocalPath, page.LocalPath, StringComparison.OrdinalIgnoreCase);
    }
    static void OpenExternal(string value)
    {
        Uri uri;
        if (!Uri.TryCreate(value, UriKind.Absolute, out uri) || (uri.Scheme != "https" && uri.Scheme != "http")) return;
        try { Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true }); } catch { }
    }
    static Color ReadColor(Dictionary<string, object> data, string key)
    {
        object value;
        if (!data.TryGetValue(key, out value) || !(value is string) ||
            !System.Text.RegularExpressions.Regex.IsMatch((string)value, "^#[0-9a-fA-F]{6}$")) throw new FormatException();
        return ColorTranslator.FromHtml((string)value);
    }
    void ApplyTheme(string text, bool persist)
    {
        if (text.Length > 1024) return;
        var data = json.Deserialize<Dictionary<string, object>>(text);
        if (!data.ContainsKey("type") || (string)data["type"] != "theme") return;
        Color bg = ReadColor(data, "background"), fg = ReadColor(data, "foreground"), line = ReadColor(data, "border");
        bool isDark = data.ContainsKey("dark") && data["dark"] is bool && (bool)data["dark"];
        surface = bg; foreground = fg; border = line; dark = isDark;
        BackColor = surface;
        view.DefaultBackgroundColor = surface;
        if (IsHandleCreated) PaintFrame();
        if (persist) { try { Directory.CreateDirectory(Path.GetDirectoryName(themeFile)); File.WriteAllText(themeFile, text); } catch { } }
    }
    void PaintFrame()
    {
        // Unsupported attributes return HRESULTs: Win10 retains native colors.
        int mode = dark ? 1 : 0;
        DwmSetWindowAttribute(Handle, 20, ref mode, 4);
        int bg = ColorTranslator.ToWin32(surface), fg = ColorTranslator.ToWin32(foreground), line = ColorTranslator.ToWin32(border);
        DwmSetWindowAttribute(Handle, 34, ref line, 4);
        DwmSetWindowAttribute(Handle, 35, ref bg, 4);
        DwmSetWindowAttribute(Handle, 36, ref fg, 4);
    }
    protected override void OnFormClosed(FormClosedEventArgs e) { updateRequests.Stop(); updateRequests.Dispose(); if (updateCancel != null) updateCancel.Cancel(); base.OnFormClosed(e); }
    protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); PaintFrame(); }

    // --lang=... beats the saved config, which beats the OS language.
    static bool DetectUseEn(string[] args, string root)
    {
        foreach (string a in args)
        {
            if (a == null) continue;
            string s = a.Trim().ToLowerInvariant();
            if (s == "--lang=zh" || s == "--lang=zh-cn") return false;
            if (s == "--lang=en" || s == "--lang=en-us") return true;
        }
        try
        {
            string cfg = Path.Combine(root, "tools", "config.json");
            if (File.Exists(cfg))
            {
                System.Text.RegularExpressions.Match m = System.Text.RegularExpressions.Regex.Match(
                    File.ReadAllText(cfg), "\"uiLang\"\\s*:\\s*\"(zh|en)\"");
                if (m.Success) return m.Groups[1].Value == "en";
            }
        }
        catch { /* unreadable config: follow the OS */ }
        return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName != "zh";
    }

    [STAThread] static int Main(string[] args)
    {
        string architecture = IntPtr.Size == 8 ? "x64" : "x86";
        LoadLibrary(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, architecture, "WebView2Loader.dll"));
        try { CoreWebView2Environment.GetAvailableBrowserVersionString(); } catch { return 2; }
        if (Array.IndexOf(args, "--check-runtime") >= 0) return 0;
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", ".."));
        UseEn = DetectUseEn(args, root);
        if (File.Exists(Path.Combine(root, "data", "app-update", "recovery.required"))) {
            MessageBox.Show(L("\u5e94\u7528\u66f4\u65b0\u9700\u8981\u6062\u590d\uff0c\u8bf7\u4ece\u300c\u9b54\u517d\u770b\u677f.exe\u300d\u542f\u52a8\u3002",
                "The app update needs recovery. Start it again from \u9b54\u517d\u770b\u677f.exe."),
                L("\u5e94\u7528\u66f4\u65b0", "Application update")); return 4;
        }
        if (!File.Exists(Path.Combine(root, "index.html"))) return 3;
        Application.Run(new DashboardWindow(root));
        return 0;
    }
}
