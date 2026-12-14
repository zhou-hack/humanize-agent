using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.NetworkInformation;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Program
{
    // 会话内仅有一个托盘宿主。重复启动只唤起已有窗口。
    internal const string Prefix = @"Local\EncoAgent3210.";
    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string command = args.Length == 0 ? "open" : args[0].TrimStart('-');
        bool first;
        using (var singleton = new Mutex(true, Prefix + "instance", out first))
        {
            if (!first)
            {
                if (command == "open" || command == "exit" || command == "restart")
                {
                    EventWaitHandle signal;
                    if (EventWaitHandle.TryOpenExisting(Prefix + command, out signal))
                        using (signal) signal.Set();
                }
                return;
            }
            if (command == "exit" || command == "restart") return;
            using (var tray = new Tray()) Application.Run(tray);
            GC.KeepAlive(singleton);
        }
    }
}

internal sealed class Tray : ApplicationContext
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string AppName = "Enco Agent";
    const string Url = "http://127.0.0.1:3210/";
    readonly string root = Directory.GetParent(Application.StartupPath).FullName;
    readonly NotifyIcon icon = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly ToolStripMenuItem status = new ToolStripMenuItem();
    readonly ToolStripMenuItem phone = new ToolStripMenuItem();
    readonly ToolStripMenuItem weixin = new ToolStripMenuItem();
    readonly ToolStripMenuItem auto = new ToolStripMenuItem("登录 Windows 时启动");
    readonly ToolStripMenuItem restart = new ToolStripMenuItem("重启后台服务");
    readonly ToolStripMenuItem quit = new ToolStripMenuItem("退出 enco");
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly EventWaitHandle showSignal = Signal("open");
    readonly EventWaitHandle stopSignal = Signal("exit");
    readonly EventWaitHandle restartSignal = Signal("restart");
    readonly object gate = new object();
    Process child;
    string pending, update;
    bool ready;
    int failures;
    DateTime retryAt = DateTime.MaxValue;
    DateTime started, lastSeen;

    static EventWaitHandle Signal(string name)
    {
        return new EventWaitHandle(false, EventResetMode.AutoReset, Program.Prefix + name);
    }

    public Tray()
    {
        icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        status.Enabled = phone.Enabled = weixin.Enabled = false;
        menu.Items.Add("打开 enco", null, delegate { Open(); }).Font = new Font(menu.Font, FontStyle.Bold);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.AddRange(new ToolStripItem[] { status, phone, weixin, new ToolStripSeparator(), auto });
        menu.Items.Add("查看运行日志", null, delegate { Shell(LogFile); });
        menu.Items.AddRange(new ToolStripItem[] { restart, quit });
        restart.Click += delegate { Request("restart"); };
        quit.Click += delegate { Request("exit"); };
        auto.Click += delegate { ToggleStartup(); };
        menu.Opening += delegate { auto.Checked = StartsWithWindows(); };
        icon.ContextMenuStrip = menu;
        icon.MouseClick += delegate(object sender, MouseEventArgs e) { if (e.Button == MouseButtons.Left) Open(); };
        icon.Visible = true;
        timer.Interval = 300;
        timer.Tick += delegate { Tick(); };
        timer.Start();
        Start();
    }

    string LogFile { get { return Path.Combine(root, "logs", "desktop.log"); } }

    // 只记录宿主事件，不落盘模型输出、配对码、二维码或用户内容。
    void Log(string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(LogFile));
            if (File.Exists(LogFile) && new FileInfo(LogFile).Length > 1024 * 1024)
            {
                File.Delete(LogFile + ".1");
                File.Move(LogFile, LogFile + ".1");
            }
            File.AppendAllText(LogFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + Environment.NewLine, Encoding.UTF8);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    void Notify(string text)
    {
        Log(text);
        icon.ShowBalloonTip(4000, AppName, text, ToolTipIcon.Info);
    }

    void Shell(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
        catch (Exception) { Notify("无法打开，请检查系统默认应用。"); }
    }

    void Open()
    {
        if (ready && child != null && !child.HasExited && pending == null) Shell(Url);
        else Notify(status.Text);
    }

    string StartupCommand { get { return "\"" + Application.ExecutablePath + "\" --background"; } }

    bool StartsWithWindows()
    {
        try { return (string)Registry.GetValue(@"HKEY_CURRENT_USER\" + RunKey, AppName, null) == StartupCommand; }
        catch (Exception) { return false; }
    }

    void ToggleStartup()
    {
        try
        {
            using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (StartsWithWindows()) key.DeleteValue(AppName, false);
                else key.SetValue(AppName, StartupCommand);
            }
            Notify(StartsWithWindows() ? "已开启登录时启动。" : "已关闭登录时启动。");
        }
        catch (Exception) { Notify("无法修改当前用户的启动设置。"); }
    }

    void State(string text)
    {
        status.Text = text;
        icon.Text = AppName + " · " + text;
        if (!ready)
        {
            phone.Text = "手机转交  —";
            weixin.Text = "微信  —";
        }
        restart.Enabled = quit.Enabled = pending == null;
    }

    void Start()
    {
        retryAt = DateTime.MaxValue;
        State("正在启动");
        try
        {
            foreach (var endpoint in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners())
                if (endpoint.Port == 3210 && (endpoint.Address.Equals(System.Net.IPAddress.Loopback) || endpoint.Address.Equals(System.Net.IPAddress.Any)))
                {
                    State("端口 3210 已被占用");
                    Notify("请先关闭原来的网页服务，再点击重启后台服务。");
                    return;
                }
            var node = File.ReadAllText(Path.Combine(Application.StartupPath, "node.path")).Trim();
            if (!Path.IsPathRooted(node) || !File.Exists(node) || !File.Exists(Path.Combine(root, "dist", "ui", "server", "index.js")))
                throw new FileNotFoundException();
            var p = new Process();
            p.StartInfo = new ProcessStartInfo(node, "dist/ui/server/index.js --tray")
            {
                WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            p.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                if (e.Data == null || !e.Data.StartsWith("@enco ")) return;
                lock (gate)
                {
                    if (child == p && (update == null || update.StartsWith("state "))) update = e.Data.Substring(6);
                }
            };
            p.ErrorDataReceived += delegate { };
            p.Start();
            child = p;
            started = lastSeen = DateTime.UtcNow;
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            Log("正在启动后台服务，PID " + p.Id);
        }
        catch (Exception e)
        {
            State("启动失败");
            Notify("启动失败，请重新运行 npm run desktop。" + e.GetType().Name);
        }
    }

    void Request(string command)
    {
        if (pending != null) return;
        pending = command;
        if (child == null) { Finish(); return; }
        State("正在等待服务退出");
        try { child.StandardInput.WriteLine("stop"); }
        catch (IOException) { }
        catch (InvalidOperationException) { }
    }

    void Finish()
    {
        var command = pending;
        pending = null;
        failures = 0;
        if (command == "exit") ExitThread();
        else Start();
    }

    static string Phase(string phase)
    {
        switch (phase)
        {
            case "online": return "已连接";
            case "pairing": return "连接或配对中";
            case "paused": case "retry": return "正在重连";
            case "stopped": case "error": return "已停止";
            case "off": case "idle": return "未开启";
            default: return "连接中";
        }
    }

    void Tick()
    {
        if (stopSignal.WaitOne(0)) { Request("exit"); return; }
        if (restartSignal.WaitOne(0)) { Request("restart"); return; }
        if (showSignal.WaitOne(0)) Open();
        var now = DateTime.UtcNow;
        if (child == null)
        {
            if (now >= retryAt) Start();
            return;
        }
        if (child.HasExited)
        {
            Log("后台服务退出，退出码 " + child.ExitCode);
            lock (gate) { child.Dispose(); child = null; update = null; }
            ready = false;
            if (pending != null) { Finish(); return; }
            if (++failures > 3)
            {
                State("连续启动失败");
                Notify("已暂停自动重启，请检查环境后手动重启。");
                return;
            }
            retryAt = now.AddSeconds(2 << (failures - 1));
            State("服务中断，等待重启");
            Log(status.Text);
            return;
        }
        string line;
        lock (gate) { line = update; update = null; }
        if (line == "busy")
        {
            pending = null;
            State("任务执行中");
            Notify("有任务正在运行，已取消退出或重启。");
        }
        else if (line == "retry") Log("手机桥接稍后重试");
        else if (line != null && line.StartsWith("state ") && pending == null)
        {
            var parts = line.Split(' ');
            if (parts.Length != 4) return;
            lastSeen = now;
            if ((now - started).TotalMinutes >= 1) failures = 0;
            if (!ready) Log("服务已就绪");
            ready = true;
            State(parts[1] == "busy" ? "任务执行中" : "服务运行中");
            phone.Text = "手机转交  " + Phase(parts[2]);
            weixin.Text = "微信  " + Phase(parts[3]);
        }
        else if (pending == null && (now - lastSeen).TotalSeconds > 30)
        {
            ready = false;
            State("等待后台响应");
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            timer.Dispose();
            icon.Visible = false;
            icon.Dispose();
            menu.Dispose();
            showSignal.Dispose();
            stopSignal.Dispose();
            restartSignal.Dispose();
            if (child != null) child.Dispose();
        }
        base.Dispose(disposing);
    }
}
