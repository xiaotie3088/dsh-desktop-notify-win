param([switch]$Quiet, [switch]$Diagnose)

$ErrorActionPreference = 'Stop'

$title = if ($env:DSH_NOTIFY_TITLE) { $env:DSH_NOTIFY_TITLE } else { 'DeepSeek Harness' }
$body = if ($env:DSH_NOTIFY_BODY) { $env:DSH_NOTIFY_BODY } else { '' }
$timeoutMs = 20000
if ($env:DSH_NOTIFY_MS) { [int]::TryParse($env:DSH_NOTIFY_MS, [ref]$timeoutMs) | Out-Null }
$logPath = if ($env:DSH_NOTIFY_LOG) { $env:DSH_NOTIFY_LOG } else { Join-Path $env:TEMP 'dsh-notify-click.log' }

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class DshActions
{
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lp);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, IntPtr pid);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(int idAttach, int idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] static extern int GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr hmon, int type, out uint dpiX, out uint dpiY);
    [DllImport("user32.dll")] static extern uint GetDpiForSystem();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    public delegate bool EnumProc(IntPtr h, IntPtr lp);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X, Y; public POINT(int x, int y) { X = x; Y = y; } }

    [ComImport, Guid("A5CD92FF-29BE-454C-8D04-D82879FB3F1B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IVirtualDesktopManager
    {
        [return: MarshalAs(UnmanagedType.Bool)]
        bool IsWindowOnCurrentVirtualDesktop(IntPtr topLevelWindow);
        Guid GetWindowDesktopId(IntPtr topLevelWindow);
        void MoveWindowToDesktop(IntPtr topLevelWindow, ref Guid desktopId);
    }

    [ComImport, Guid("AA509086-5CA9-4C25-8F95-589D3C07B48A")]
    class VirtualDesktopManagerClass { }

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IServiceProvider { void QueryService(ref Guid service, ref Guid riid, out IntPtr ppv); }

    [ComImport, Guid("C2F03A33-21F5-47FA-B4BB-156362A2F239")]
    class ImmersiveShell { }

    [ComImport, Guid("3F07F4BE-B107-441A-AF0F-39D82529072C"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IVirtualDesktop
    {
        bool IsViewVisible(IntPtr view);
        Guid GetId();
    }

    [ComImport, Guid("92CA9DCD-5622-4bba-A805-5E9F541BD8C9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IObjectArray
    {
        uint GetCount();
        void GetAt(uint index, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
    }

    // Vtable order matters: GetCount, MoveViewToDesktop, CanViewMoveDesktops,
    // GetCurrentDesktop, GetDesktops, GetAdjacentDesktop, SwitchDesktop.
    [ComImport, Guid("53F5CA0B-158F-4124-900C-057158060B27"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IVirtualDesktopManagerInternal
    {
        int GetCount();
        void MoveViewToDesktop(IntPtr view, IVirtualDesktop desktop);
        bool CanViewMoveDesktops(IntPtr view);
        IVirtualDesktop GetCurrentDesktop();
        void GetDesktops(out IObjectArray desktops);
        [PreserveSig] int GetAdjacentDesktop(IVirtualDesktop from, int direction, out IVirtualDesktop desktop);
        void SwitchDesktop(IVirtualDesktop desktop);
    }

    public static string LogPath = "";

    public static void Log(string message)
    {
        try
        {
            if (String.IsNullOrEmpty(LogPath)) return;
            System.IO.File.AppendAllText(LogPath, DateTime.Now.ToString("o") + " " + message + Environment.NewLine);
        }
        catch { }
    }

    public static void EnableDpiAwareness()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch { }
        try { SetProcessDPIAware(); } catch { }
    }

    public static int DpiAt(Point p)
    {
        try
        {
            IntPtr monitor = MonitorFromPoint(new POINT(p.X, p.Y), 2);
            uint dx, dy;
            if (GetDpiForMonitor(monitor, 0, out dx, out dy) == 0 && dx > 0) return (int)dx;
        }
        catch { }
        try { return (int)GetDpiForSystem(); } catch { return 96; }
    }

    public static void KeepTop(IntPtr h)
    {
        try { SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); } catch { }
    }

    // Older builds marked the DSH window HWND_TOPMOST and never cleared it.
    // Only a process at the same integrity level can undo that, which is why
    // this runs from the popup (spawned by the host) rather than from the agent shell.
    public static void ClearTopmost()
    {
        try
        {
            IntPtr t = FindDshWindow(Process.GetCurrentProcess().Id);
            if (t != IntPtr.Zero)
                SetWindowPos(t, new IntPtr(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
        }
        catch { }
    }

    static IVirtualDesktopManager Vdm()
    {
        return (IVirtualDesktopManager)new VirtualDesktopManagerClass();
    }

    static string ProcName(int pid)
    {
        try { return Process.GetProcessById(pid).ProcessName; } catch { return "?"; }
    }

    static long Area(IntPtr h)
    {
        RECT r;
        if (!GetWindowRect(h, out r)) return 0;
        return (long)(r.Right - r.Left) * (r.Bottom - r.Top);
    }

    public static string[] DumpWindows()
    {
        var lines = new List<string>();
        EnumWindows((h, lp) =>
        {
            if (!IsWindowVisible(h)) return true;
            int pid;
            GetWindowThreadProcessId(h, out pid);
            long area = Area(h);
            if (area < 100 * 100) return true;
            var sb = new StringBuilder(256);
            GetClassName(h, sb, 256);
            var tb = new StringBuilder(256);
            GetWindowText(h, tb, 256);
            lines.Add("win hwnd=" + h + " pid=" + pid + " proc=" + ProcName(pid) + " class=" + sb + " title=" + tb + " area=" + area);
            return true;
        }, IntPtr.Zero);
        return lines.ToArray();
    }

    public static IntPtr FindDshWindow(int selfPid)
    {
        IntPtr best = IntPtr.Zero;
        long bestScore = 0;
        long bestArea = 0;
        EnumWindows((h, lp) =>
        {
            if (!IsWindowVisible(h)) return true;
            int pid;
            GetWindowThreadProcessId(h, out pid);
            if (pid == 0 || pid == selfPid) return true;
            string name = ProcName(pid);
            var sb = new StringBuilder(256);
            GetClassName(h, sb, 256);
            string cls = sb.ToString();
            var tb = new StringBuilder(256);
            GetWindowText(h, tb, 256);
            string title = tb.ToString();
            long area = Area(h);
            if (area < 200 * 200) return true;

            long score = 0;
            if (title.IndexOf("deepseek", StringComparison.OrdinalIgnoreCase) >= 0) score += 5;
            if (title.IndexOf("harness", StringComparison.OrdinalIgnoreCase) >= 0) score += 4;
            if (title.IndexOf("dsh", StringComparison.OrdinalIgnoreCase) >= 0) score += 2;
            if (cls.IndexOf("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase) >= 0) score += 1;
            if (name.IndexOf("deepseek", StringComparison.OrdinalIgnoreCase) >= 0) score += 3;
            if (score == 0) return true;

            Log("candidate hwnd=" + h + " proc=" + name + " class=" + cls + " title=" + title + " area=" + area + " score=" + score);
            if (score > bestScore || (score == bestScore && area > bestArea))
            {
                bestScore = score;
                bestArea = area;
                best = h;
            }
            return true;
        }, IntPtr.Zero);
        return best;
    }

    static void Chord(byte vk)
    {
        keybd_event(0x5B, 0, 0, UIntPtr.Zero);
        keybd_event(0x11, 0, 0, UIntPtr.Zero);
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        keybd_event(vk, 0, 2, UIntPtr.Zero);
        keybd_event(0x11, 0, 2, UIntPtr.Zero);
        keybd_event(0x5B, 0, 2, UIntPtr.Zero);
        Thread.Sleep(450);
    }

    static bool OnCurrent(IVirtualDesktopManager vdm, IntPtr h)
    {
        try { return vdm.IsWindowOnCurrentVirtualDesktop(h); } catch { return true; }
    }

    static IVirtualDesktopManagerInternal Manager()
    {
        var sp = (IServiceProvider)new ImmersiveShell();
        var svc = new Guid("C5E0CDCA-7B6E-41B2-9FC4-D93975CC467B");
        var riid = new Guid("53F5CA0B-158F-4124-900C-057158060B27");
        IntPtr p;
        sp.QueryService(ref svc, ref riid, out p);
        return (IVirtualDesktopManagerInternal)Marshal.GetObjectForIUnknown(p);
    }

    static bool DirectSwitch(Guid targetDesktop)
    {
        try
        {
            var mgr = Manager();
            IObjectArray arr;
            mgr.GetDesktops(out arr);
            uint n = arr.GetCount();
            var iid = new Guid("3F07F4BE-B107-441A-AF0F-39D82529072C");
            for (uint i = 0; i < n; i++)
            {
                object o;
                arr.GetAt(i, ref iid, out o);
                var d = (IVirtualDesktop)o;
                if (d.GetId() == targetDesktop)
                {
                    mgr.SwitchDesktop(d);
                    Log("com-switch ok index=" + i);
                    return true;
                }
            }
            Log("com-desktop-not-found count=" + n);
        }
        catch (Exception e)
        {
            Log("com-failed " + e.GetType().Name + " " + e.Message);
        }
        return false;
    }

    public static string FocusDsh(IntPtr self)
    {
        Log("clicked; foreground=" + GetForegroundWindow());
        IntPtr target = FindDshWindow(Process.GetCurrentProcess().Id);
        if (target == IntPtr.Zero) { Log("no-dsh-window"); return "no-dsh-window"; }

        var vdm = Vdm();
        bool onCurrent = OnCurrent(vdm, target);
        Log("target=" + target + " onCurrent=" + onCurrent);

        bool switched = onCurrent;
        if (!onCurrent)
        {
            try
            {
                Guid targetDesktop = vdm.GetWindowDesktopId(target);
                switched = DirectSwitch(targetDesktop);
            }
            catch (Exception e) { Log("desktop-id-failed " + e.Message); }
        }
        if (!switched)
        {
            try
            {
                Guid current = vdm.GetWindowDesktopId(self);
                vdm.MoveWindowToDesktop(target, ref current);
                switched = true;
                Log("moved-window-to-current");
            }
            catch (Exception e) { Log("move-failed " + e.Message); }
        }

        // Only un-minimize. Never SW_RESTORE a normal/maximized window.
        if (IsIconic(target)) ShowWindow(target, 9);
        // Clean up any stale always-on-top left by older builds; keep size/position.
        SetWindowPos(target, new IntPtr(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);

        int targetThread = GetWindowThreadProcessId(target, IntPtr.Zero);
        int selfThread = GetCurrentThreadId();
        AttachThreadInput(selfThread, targetThread, true);
        bool ok = SetForegroundWindow(target);
        BringWindowToTop(target);
        AttachThreadInput(selfThread, targetThread, false);
        Log("setForeground=" + ok + " finalForeground=" + GetForegroundWindow());
        return switched ? "switched" : "focus-only";
    }

    // The popup answers an approval through the Host's local HTTP bridge, which
    // forwards the click to the open Web GUI. The GUI owns the pending approval
    // waterfall, so it is the only place that can settle it.
    public static string PostConfirm(string url, string token, string id)
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(url);
            request.Method = "POST";
            request.ContentType = "application/json";
            request.Headers.Add("x-dsh-notify-token", token);
            request.Timeout = 7000;
            request.ReadWriteTimeout = 7000;
            request.KeepAlive = false;
            byte[] data = Encoding.UTF8.GetBytes("{\"id\":\"" + id.Replace("\"", "") + "\"}");
            request.ContentLength = data.Length;
            using (Stream stream = request.GetRequestStream())
                stream.Write(data, 0, data.Length);
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                return reader.ReadToEnd();
        }
        catch (Exception e)
        {
            return "{\"ok\":false,\"confirmed\":false,\"reason\":\"error\",\"message\":\"" + e.Message.Replace("\"", "'") + "\"}";
        }
    }
}

public class DshToast : Form
{
    private System.Windows.Forms.Timer timer;
    private System.Windows.Forms.Timer entranceTimer;
    private System.Windows.Forms.Timer keepTimer;
    private Stopwatch clock = new Stopwatch();
    private string screenName = "";
    private Rectangle screenBounds;
    private Rectangle cardRect;
    private Point windowOrigin;
    private int totalW, totalH, cardW, cardH, pad, radiusPx;
    private float scale = 1f;
    private bool glass, approval, previewMode;
    private bool entranceDone, closing, hovered, hoverButton, pressButton;
    private int animationMs, slideSign, slideFrom, currentOffset, currentAlpha;
    private string buttonState = "idle";
    private string confirmUrl = "", confirmToken = "", approvalId = "";
    private string labelAllow = "Allow once", labelWorking = "Working...", labelAllowed = "Allowed", labelFail = "Confirm in app";
    private Bitmap baseBitmap, frame;
    private Color bg, accent, fg, sub, buttonText;
    private Font titleFont, bodyFont, buttonFont;
    private string titleText, bodyText;
    private int timeoutMs;
    private System.Media.SoundPlayer soundPlayer;

    static string Env(string name, string fallback)
    {
        var v = Environment.GetEnvironmentVariable(name);
        return String.IsNullOrEmpty(v) ? fallback : v;
    }

    static int EnvInt(string name, int fallback)
    {
        int v;
        return Int32.TryParse(Env(name, ""), out v) ? v : fallback;
    }

    static double EnvDouble(string name, double fallback)
    {
        double v;
        return Double.TryParse(Env(name, ""), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out v) ? v : fallback;
    }

    static Color EnvColor(string name, Color fallback)
    {
        try { return ColorTranslator.FromHtml(Env(name, "")); } catch { return fallback; }
    }

    static int Luminance(Color c) { return (c.R * 299 + c.G * 587 + c.B * 114) / 1000; }

    static int Clamp(int v, int lo, int hi) { return Math.Min(hi, Math.Max(lo, v)); }

    static int DpiScale(float s, double dip) { return (int)Math.Round(dip * s); }

    static GraphicsPath RoundRect(Rectangle r, int radius)
    {
        var path = new GraphicsPath();
        int d = Math.Max(0, Math.Min(radius, Math.Min(r.Width, r.Height) / 2)) * 2;
        if (d <= 0) { path.AddRectangle(r); return path; }
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    static Color Mix(Color c, double towardWhite, int alpha)
    {
        int r = (int)Math.Round(c.R + (255 - c.R) * towardWhite);
        int g = (int)Math.Round(c.G + (255 - c.G) * towardWhite);
        int b = (int)Math.Round(c.B + (255 - c.B) * towardWhite);
        return Color.FromArgb(Clamp(alpha, 0, 255), Clamp(r, 0, 255), Clamp(g, 0, 255), Clamp(b, 0, 255));
    }

    static Color MixDark(Color c, double towardBlack, int alpha)
    {
        int r = (int)Math.Round(c.R * (1 - towardBlack));
        int g = (int)Math.Round(c.G * (1 - towardBlack));
        int b = (int)Math.Round(c.B * (1 - towardBlack));
        return Color.FromArgb(Clamp(alpha, 0, 255), Clamp(r, 0, 255), Clamp(g, 0, 255), Clamp(b, 0, 255));
    }

    public DshToast(string title, string body, int timeoutMs)
    {
        titleText = title;
        bodyText = body;
        this.timeoutMs = timeoutMs;

        glass = Env("DSH_NOTIFY_STYLE", "solid").ToLowerInvariant() == "glass";
        approval = Env("DSH_NOTIFY_APPROVAL", "0") == "1";
        previewMode = Env("DSH_NOTIFY_PREVIEW", "0") == "1";
        confirmUrl = Env("DSH_NOTIFY_CONFIRM_URL", "");
        confirmToken = Env("DSH_NOTIFY_TOKEN", "");
        approvalId = Env("DSH_NOTIFY_APPROVAL_ID", "");
        labelAllow = Env("DSH_NOTIFY_LABEL_ALLOW", labelAllow);
        labelWorking = Env("DSH_NOTIFY_LABEL_WORKING", labelWorking);
        labelAllowed = Env("DSH_NOTIFY_LABEL_ALLOWED", labelAllowed);
        labelFail = Env("DSH_NOTIFY_LABEL_FAIL", labelFail);

        int widthDip = Clamp(EnvInt("DSH_NOTIFY_WIDTH", 400), 240, 720);
        int heightDip = 112;
        int radiusDip = Clamp(EnvInt("DSH_NOTIFY_RADIUS", 12), 0, 24);
        animationMs = Clamp(EnvInt("DSH_NOTIFY_ANIM_MS", 260), 0, 600);
        bg = EnvColor("DSH_NOTIFY_BG", Color.FromArgb(32, 32, 32));
        accent = EnvColor("DSH_NOTIFY_ACCENT", Color.FromArgb(31, 111, 235));
        fg = EnvColor("DSH_NOTIFY_TEXT", Color.White);
        sub = Luminance(bg) > 140 ? Color.FromArgb(60, 60, 60) : glass ? Color.FromArgb(226, 226, 226) : Color.FromArgb(205, 205, 205);
        double opacity = Math.Max(0.4, Math.Min(1.0, EnvDouble("DSH_NOTIFY_OPACITY", 0.97)));
        string corner = Env("DSH_NOTIFY_CORNER", "br");
        int mx = Math.Max(0, EnvInt("DSH_NOTIFY_MX", 16));
        int my = Math.Max(0, EnvInt("DSH_NOTIFY_MY", 16));

        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        AutoScaleMode = AutoScaleMode.None;
        BackColor = Color.Black;
        SetStyle(ControlStyles.Opaque | ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint, true);

        // Follow the monitor the mouse is on, not the primary monitor.
        Screen screen = Screen.FromPoint(Cursor.Position);
        screenName = screen.DeviceName;
        screenBounds = screen.Bounds;
        var wa = screen.WorkingArea;
        int dpi = DshActions.DpiAt(Cursor.Position);
        scale = dpi / 96f;

        cardW = DpiScale(scale, widthDip);
        cardH = DpiScale(scale, heightDip);
        radiusPx = DpiScale(scale, radiusDip);
        pad = DpiScale(scale, 18);
        totalW = cardW + pad * 2;
        totalH = cardH + pad * 2;

        int x, y;
        switch (corner)
        {
            case "bl": x = wa.Left + DpiScale(scale, mx); y = wa.Bottom - cardH - DpiScale(scale, my); break;
            case "tr": x = wa.Right - cardW - DpiScale(scale, mx); y = wa.Top + DpiScale(scale, my); break;
            case "tl": x = wa.Left + DpiScale(scale, mx); y = wa.Top + DpiScale(scale, my); break;
            default: x = wa.Right - cardW - DpiScale(scale, mx); y = wa.Bottom - cardH - DpiScale(scale, my); break;
        }
        cardRect = new Rectangle(pad, pad, cardW, cardH);
        windowOrigin = new Point(x - pad, y - pad);
        slideSign = corner.EndsWith("r") ? 1 : -1;
        slideFrom = DpiScale(scale, 64) * slideSign;

        titleFont = new Font("Microsoft YaHei UI", 15f * scale, FontStyle.Bold, GraphicsUnit.Pixel);
        bodyFont = new Font("Microsoft YaHei UI", 13f * scale, FontStyle.Regular, GraphicsUnit.Pixel);
        buttonFont = new Font("Microsoft YaHei UI", 12.5f * scale, FontStyle.Bold, GraphicsUnit.Pixel);
        buttonText = Luminance(accent) > 165 ? Color.FromArgb(20, 20, 20) : Color.White;

        Location = windowOrigin;
        Size = new Size(totalW, totalH);
        BuildBase(opacity);
        ComposeFrame();

        DshActions.Log("popup screen=" + screenName + " bounds=" + screenBounds + " work=" + wa + " cursor=" + Cursor.Position
            + " corner=" + corner + " pos=" + new Point(x, y) + " size=" + cardW + "x" + cardH
            + " dip=" + dpi + " style=" + (glass ? "glass" : "solid") + " anim=" + animationMs
            + " approval=" + (approval ? 1 : 0) + " button=" + (HasButton ? 1 : 0));

        timer = new System.Windows.Forms.Timer { Interval = Math.Max(1000, timeoutMs) };
        timer.Tick += (s, e) => { timer.Stop(); BeginClose(); };

        entranceTimer = new System.Windows.Forms.Timer { Interval = 15 };
        entranceTimer.Tick += OnAnimationTick;

        keepTimer = new System.Windows.Forms.Timer { Interval = 1000 };
        keepTimer.Tick += (s, e) => DshActions.KeepTop(Handle);

        MouseEnter += (s, e) =>
        {
            hovered = true;
            timer.Stop();
        };
        MouseLeave += (s, e) =>
        {
            hovered = false;
            if (entranceDone && !closing) timer.Start();
            if (hoverButton)
            {
                hoverButton = false;
                Cursor = Cursors.Default;
                ComposeFrame();
                PushFrame(currentOffset, currentAlpha);
            }
        };
    }

    private bool HasButton { get { return approval && (previewMode || (confirmUrl.Length > 0 && confirmToken.Length > 0 && approvalId.Length > 0)); } }

    private Rectangle ButtonRect()
    {
        int w = DpiScale(scale, 88);
        int h = DpiScale(scale, 30);
        return new Rectangle(cardRect.Right - DpiScale(scale, 16) - w, cardRect.Bottom - DpiScale(scale, 14) - h, w, h);
    }

    private string ButtonLabel()
    {
        switch (buttonState)
        {
            case "working": return labelWorking;
            case "ok": return labelAllowed;
            case "fail": return labelFail;
            default: return labelAllow;
        }
    }

    private void BuildBase(double opacity)
    {
        baseBitmap = new Bitmap(totalW, totalH, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(baseBitmap))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            g.Clear(Color.Transparent);

            using (GraphicsPath cardPath = RoundRect(cardRect, radiusPx))
            {
                // The drop shadow is painted only outside the card, so a
                // translucent (glass) card never gets darkened from underneath.
                var state = g.Save();
                g.SetClip(new Rectangle(0, 0, totalW, totalH));
                using (var cardRegion = new Region(cardPath))
                    g.ExcludeClip(cardRegion);
                DrawShadow(g);
                g.Restore(state);

                if (glass) DrawBackdrop(g, cardPath);

                int tintAlpha = (int)Math.Round(255 * opacity);
                using (var tint = new SolidBrush(Color.FromArgb(tintAlpha, bg)))
                    g.FillPath(tint, cardPath);

                if (glass)
                {
                    state = g.Save();
                    g.SetClip(cardPath);
                    var blend = new ColorBlend(3);
                    blend.Colors = new Color[] { Color.FromArgb(44, 255, 255, 255), Color.FromArgb(12, 255, 255, 255), Color.FromArgb(0, 255, 255, 255) };
                    blend.Positions = new float[] { 0f, 0.38f, 1f };
                    var bounds = new Rectangle(cardRect.X, cardRect.Y, cardRect.Width, cardRect.Height);
                    using (var sheen = new LinearGradientBrush(bounds, Color.White, Color.Transparent, 90f))
                    {
                        sheen.InterpolationColors = blend;
                        g.FillRectangle(sheen, bounds);
                    }
                    // A warm highlight in the top-left corner sells the glass edge.
                    using (var glow = new LinearGradientBrush(bounds, Color.FromArgb(20, 190, 220, 255), Color.FromArgb(0, 190, 220, 255), 45f))
                        g.FillRectangle(glow, bounds);
                    g.Restore(state);
                }

                // Accent bar, clipped by the card's rounded corners.
                state = g.Save();
                g.SetClip(cardPath);
                using (var bar = new SolidBrush(accent))
                    g.FillRectangle(bar, new Rectangle(cardRect.X, cardRect.Y, DpiScale(scale, 4), cardRect.Height));
                g.Restore(state);

                var borderRect = new Rectangle(cardRect.X, cardRect.Y, cardRect.Width - 1, cardRect.Height - 1);
                using (GraphicsPath borderPath = RoundRect(borderRect, radiusPx))
                using (var borderBrush = new LinearGradientBrush(borderRect,
                    Color.FromArgb(glass ? 96 : 46, 255, 255, 255),
                    Color.FromArgb(glass ? 20 : 16, 255, 255, 255), 45f))
                using (var pen = new Pen(borderBrush, Math.Max(1f, scale)))
                    g.DrawPath(pen, borderPath);
            }

            DrawTexts(g);
        }
    }

    private void DrawShadow(Graphics g)
    {
        int sw = Math.Max(8, totalW / 4);
        int sh = Math.Max(8, totalH / 4);
        using (var small = new Bitmap(sw, sh, PixelFormat.Format32bppArgb))
        {
            using (Graphics sg = Graphics.FromImage(small))
            {
                sg.SmoothingMode = SmoothingMode.AntiAlias;
                sg.Clear(Color.Transparent);
                var sr = new Rectangle(
                    (int)Math.Round(pad / 4.0),
                    (int)Math.Round(pad / 4.0 + scale * 1.5),
                    Math.Max(4, cardW / 4),
                    Math.Max(4, cardH / 4));
                using (GraphicsPath p = RoundRect(sr, Math.Max(1, radiusPx / 4)))
                using (var b = new SolidBrush(Color.FromArgb(175, 0, 0, 0)))
                    sg.FillPath(b, p);
            }
            BlurAlpha(small, 2);
            using (var big = new Bitmap(totalW, totalH, PixelFormat.Format32bppArgb))
            {
                using (Graphics bg = Graphics.FromImage(big))
                {
                    bg.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    bg.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    bg.DrawImage(small, new Rectangle(0, 0, totalW, totalH));
                }
                g.DrawImageUnscaled(big, 0, 0);
            }
        }
    }

    private void DrawBackdrop(Graphics g, GraphicsPath cardPath)
    {
        try
        {
            using (var shot = new Bitmap(cardW, cardH, PixelFormat.Format32bppArgb))
            {
                using (Graphics sg = Graphics.FromImage(shot))
                    sg.CopyFromScreen(windowOrigin.X + pad, windowOrigin.Y + pad, 0, 0, new Size(cardW, cardH), CopyPixelOperation.SourceCopy);

                int sw = Math.Max(8, cardW / 8);
                int sh = Math.Max(8, cardH / 8);
                using (var small = new Bitmap(sw, sh, PixelFormat.Format32bppArgb))
                {
                    using (Graphics sg = Graphics.FromImage(small))
                    {
                        sg.InterpolationMode = InterpolationMode.HighQualityBilinear;
                        sg.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        sg.DrawImage(shot, new Rectangle(0, 0, sw, sh));
                    }
                    BlurRgb(small, 2);
                    using (var big = new Bitmap(cardW, cardH, PixelFormat.Format32bppArgb))
                    {
                        using (Graphics bg = Graphics.FromImage(big))
                        {
                            bg.InterpolationMode = InterpolationMode.HighQualityBilinear;
                            bg.PixelOffsetMode = PixelOffsetMode.HighQuality;
                            bg.DrawImage(small, new Rectangle(0, 0, cardW, cardH));
                        }
                        var state = g.Save();
                        g.SetClip(cardPath, CombineMode.Replace);
                        g.DrawImageUnscaled(big, cardRect.X, cardRect.Y);
                        g.Restore(state);
                    }
                }
            }
        }
        catch
        {
            // Lock screen / secure desktop: keep the tinted glass without a backdrop.
        }
    }

    private static void BlurAlpha(Bitmap bmp, int radius)
    {
        int w = bmp.Width, h = bmp.Height;
        var rect = new Rectangle(0, 0, w, h);
        BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        try
        {
            int stride = data.Stride;
            var bytes = new byte[stride * h];
            Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
            var alpha = new byte[w * h];
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                    alpha[y * w + x] = bytes[y * stride + x * 4 + 3];
            var tmp = new byte[w * h];
            var dst = new byte[w * h];
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int sum = 0, n = 0;
                    for (int dx = -radius; dx <= radius; dx++)
                    {
                        int xx = Clamp(x + dx, 0, w - 1);
                        sum += alpha[y * w + xx]; n++;
                    }
                    tmp[y * w + x] = (byte)(sum / n);
                }
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int sum = 0, n = 0;
                    for (int dy = -radius; dy <= radius; dy++)
                    {
                        int yy = Clamp(y + dy, 0, h - 1);
                        sum += tmp[yy * w + x]; n++;
                    }
                    dst[y * w + x] = (byte)(sum / n);
                }
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int i = y * stride + x * 4;
                    bytes[i] = 0; bytes[i + 1] = 0; bytes[i + 2] = 0;
                    bytes[i + 3] = dst[y * w + x];
                }
            Marshal.Copy(bytes, 0, data.Scan0, bytes.Length);
        }
        finally
        {
            bmp.UnlockBits(data);
        }
    }

    private static void BlurRgb(Bitmap bmp, int radius)
    {
        int w = bmp.Width, h = bmp.Height;
        var rect = new Rectangle(0, 0, w, h);
        BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        try
        {
            int stride = data.Stride;
            var bytes = new byte[stride * h];
            Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
            var src = new byte[w * h * 3];
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int i = y * stride + x * 4, o = (y * w + x) * 3;
                    src[o] = bytes[i]; src[o + 1] = bytes[i + 1]; src[o + 2] = bytes[i + 2];
                }
            var tmp = new byte[w * h * 3];
            var dst = new byte[w * h * 3];
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int r = 0, gg = 0, b = 0, n = 0;
                    for (int dx = -radius; dx <= radius; dx++)
                    {
                        int xx = Clamp(x + dx, 0, w - 1);
                        int o = (y * w + xx) * 3;
                        r += src[o]; gg += src[o + 1]; b += src[o + 2]; n++;
                    }
                    int t = (y * w + x) * 3;
                    tmp[t] = (byte)(r / n); tmp[t + 1] = (byte)(gg / n); tmp[t + 2] = (byte)(b / n);
                }
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int r = 0, gg = 0, b = 0, n = 0;
                    for (int dy = -radius; dy <= radius; dy++)
                    {
                        int yy = Clamp(y + dy, 0, h - 1);
                        int o = (yy * w + x) * 3;
                        r += tmp[o]; gg += tmp[o + 1]; b += tmp[o + 2]; n++;
                    }
                    int t = (y * w + x) * 3;
                    dst[t] = (byte)(r / n); dst[t + 1] = (byte)(gg / n); dst[t + 2] = (byte)(b / n);
                }
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++)
                {
                    int i = y * stride + x * 4, o = (y * w + x) * 3;
                    bytes[i] = dst[o]; bytes[i + 1] = dst[o + 1]; bytes[i + 2] = dst[o + 2]; bytes[i + 3] = 255;
                }
            Marshal.Copy(bytes, 0, data.Scan0, bytes.Length);
        }
        finally
        {
            bmp.UnlockBits(data);
        }
    }

    private List<string> WrapText(Graphics g, string text, Font font, float maxWidth, int maxLines)
    {
        var lines = new List<string>();
        bool truncated = false;
        string[] paragraphs = text.Replace("\r", "").Split('\n');
        for (int p = 0; p < paragraphs.Length; p++)
        {
            if (lines.Count >= maxLines) { truncated = true; break; }
            string line = "";
            string para = paragraphs[p];
            for (int i = 0; i < para.Length; i++)
            {
                string test = line + para[i];
                if (line.Length > 0 && g.MeasureString(test, font).Width > maxWidth)
                {
                    lines.Add(line);
                    line = para[i].ToString();
                    if (lines.Count >= maxLines) { truncated = i < para.Length - 1; break; }
                }
                else line = test;
            }
            if (lines.Count >= maxLines) { truncated = truncated || p < paragraphs.Length - 1; break; }
            lines.Add(line);
        }
        if (lines.Count > maxLines) lines.RemoveRange(maxLines, lines.Count - maxLines);
        if (truncated && lines.Count > 0)
        {
            string last = lines[lines.Count - 1] + "\u2026";
            while (last.Length > 1 && g.MeasureString(last, font).Width > maxWidth)
                last = last.Substring(0, last.Length - 2) + "\u2026";
            lines[lines.Count - 1] = last;
        }
        return lines;
    }

    private void DrawTexts(Graphics g)
    {
        float left = cardRect.X + DpiScale(scale, 20);
        float titleTop = cardRect.Y + DpiScale(scale, 14);
        float titleWidth = cardRect.Width - DpiScale(scale, 40);

        using (var titleBrush = new SolidBrush(fg))
        using (var bodyBrush = new SolidBrush(sub))
        using (var titleFormat = new StringFormat(StringFormatFlags.NoWrap))
        {
            titleFormat.Trimming = StringTrimming.EllipsisCharacter;
            titleFormat.FormatFlags |= StringFormatFlags.NoClip;
            float shadowOffset = Math.Max(1f, scale);
            if (glass)
            {
                using (var shadowBrush = new SolidBrush(Color.FromArgb(110, 0, 0, 0)))
                    g.DrawString(titleText, titleFont, shadowBrush,
                        new RectangleF(left, titleTop + shadowOffset, titleWidth, titleFont.Height + DpiScale(scale, 2)), titleFormat);
            }
            g.DrawString(titleText, titleFont, titleBrush,
                new RectangleF(left, titleTop, titleWidth, titleFont.Height + DpiScale(scale, 2)), titleFormat);

            float bodyTop = cardRect.Y + DpiScale(scale, 42);
            float bodyRight = HasButton ? ButtonRect().X - DpiScale(scale, 12) : cardRect.Right - DpiScale(scale, 20);
            float bodyWidth = Math.Max(DpiScale(scale, 60), bodyRight - left);
            float lineHeight = DpiScale(scale, 19);
            List<string> lines = WrapText(g, bodyText, bodyFont, bodyWidth, 2);
            for (int i = 0; i < lines.Count; i++)
            {
                if (glass)
                {
                    using (var shadowBrush = new SolidBrush(Color.FromArgb(110, 0, 0, 0)))
                        g.DrawString(lines[i], bodyFont, shadowBrush, new PointF(left, bodyTop + i * lineHeight + shadowOffset));
                }
                g.DrawString(lines[i], bodyFont, bodyBrush, new PointF(left, bodyTop + i * lineHeight));
            }
        }
    }

    private void DrawButton(Graphics g)
    {
        Rectangle r = ButtonRect();
        int radius = r.Height / 2;
        Color fill = accent;
        int alpha = 255;
        if (previewMode && buttonState == "idle") fill = accent;
        else if (buttonState == "ok") fill = Color.FromArgb(31, 157, 99);
        else if (buttonState == "fail") fill = Color.FromArgb(104, 112, 128);
        else if (buttonState == "working") alpha = 190;

        if (buttonState == "idle" || previewMode)
        {
            if (pressButton) fill = MixDark(fill, 0.18, alpha);
            else if (hoverButton) fill = Mix(fill, 0.16, alpha);
            else fill = Color.FromArgb(alpha, fill);
        }
        else fill = Color.FromArgb(alpha, fill);

        using (GraphicsPath path = RoundRect(r, radius))
        {
            using (var brush = new SolidBrush(fill))
                g.FillPath(brush, path);
            using (var pen = new Pen(Color.FromArgb(48, 255, 255, 255), Math.Max(1f, scale)))
                g.DrawPath(pen, path);
        }

        string label = ButtonLabel();
        using (var brush = new SolidBrush(buttonText))
        using (var format = new StringFormat())
        {
            format.Alignment = StringAlignment.Center;
            format.LineAlignment = StringAlignment.Center;
            format.FormatFlags = StringFormatFlags.NoWrap;
            format.Trimming = StringTrimming.EllipsisCharacter;
            g.DrawString(label, buttonFont, brush, r, format);
        }
    }

    private void ComposeFrame()
    {
        if (baseBitmap == null) return;
        if (frame != null) frame.Dispose();
        frame = new Bitmap(totalW, totalH, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(frame))
        {
            g.Clear(Color.Transparent);
            g.DrawImageUnscaled(baseBitmap, 0, 0);
            if (HasButton) DrawButton(g);
        }
    }

    private void PushFrame(int offset, int alpha)
    {
        if (!IsHandleCreated || frame == null) return;
        currentOffset = offset;
        currentAlpha = alpha;
        IntPtr screenDc = IntPtr.Zero, memDc = IntPtr.Zero, hBitmap = IntPtr.Zero, oldBitmap = IntPtr.Zero;
        try
        {
            screenDc = DshPaint.GetDC(IntPtr.Zero);
            memDc = DshPaint.CreateCompatibleDC(screenDc);
            hBitmap = frame.GetHbitmap(Color.FromArgb(0));
            oldBitmap = DshPaint.SelectObject(memDc, hBitmap);
            var dst = new DshPaint.POINT(windowOrigin.X + offset, windowOrigin.Y);
            var size = new DshPaint.SIZE(totalW, totalH);
            var src = new DshPaint.POINT(0, 0);
            byte a = (byte)Clamp(alpha, 0, 255);
            var blend = new DshPaint.BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = a, AlphaFormat = 1 };
            DshPaint.UpdateLayeredWindow(Handle, IntPtr.Zero, ref dst, ref size, memDc, ref src, 0, ref blend, 2);
        }
        catch { }
        finally
        {
            if (memDc != IntPtr.Zero && oldBitmap != IntPtr.Zero) DshPaint.SelectObject(memDc, oldBitmap);
            if (hBitmap != IntPtr.Zero) DshPaint.DeleteObject(hBitmap);
            if (memDc != IntPtr.Zero) DshPaint.DeleteDC(memDc);
            if (screenDc != IntPtr.Zero) DshPaint.ReleaseDC(IntPtr.Zero, screenDc);
        }
    }

    private static class DshPaint
    {
        [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hdc);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("user32.dll")] public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT { public int X, Y; public POINT(int x, int y) { X = x; Y = y; } }

        [StructLayout(LayoutKind.Sequential)]
        public struct SIZE { public int cx, cy; public SIZE(int x, int y) { cx = x; cy = y; } }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        public struct BLENDFUNCTION
        {
            public byte BlendOp;
            public byte BlendFlags;
            public byte SourceConstantAlpha;
            public byte AlphaFormat;
        }
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
            cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW
            cp.ExStyle |= 0x00080000; // WS_EX_LAYERED (required by UpdateLayeredWindow)
            return cp;
        }
    }

    protected override void OnPaintBackground(PaintEventArgs e) { }
    protected override void OnPaint(PaintEventArgs e) { }

    protected override void WndProc(ref Message m)
    {
        // The layered bitmap is the only painted surface.
        if (m.Msg == 0x0014) { m.Result = (IntPtr)1; return; } // WM_ERASEBKGND
        base.WndProc(ref m);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        PushFrame(slideFrom, 0);
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        DshActions.ClearTopmost();
        if (Env("DSH_NOTIFY_SOUND", "1") != "0")
        {
            bool played = false;
            string soundFile = Env("DSH_NOTIFY_SOUND_FILE", "");
            if (soundFile.Length > 0 && File.Exists(soundFile))
            {
                try
                {
                    // Load() pulls the whole clip into memory and Play() returns
                    // immediately; the field keeps it alive while the card is up.
                    soundPlayer = new System.Media.SoundPlayer(soundFile);
                    soundPlayer.Load();
                    soundPlayer.Play();
                    DshActions.Log("sound=file " + Path.GetFileName(soundFile));
                    played = true;
                }
                catch { played = false; }
            }
            if (!played)
            {
                try { System.Media.SystemSounds.Asterisk.Play(); DshActions.Log("sound=system"); } catch { }
            }
        }
        keepTimer.Start();
        if (animationMs > 0)
        {
            clock.Start();
            entranceTimer.Start();
        }
        else
        {
            entranceDone = true;
            PushFrame(0, 255);
            if (!hovered) timer.Start();
        }
    }

    private void OnAnimationTick(object sender, EventArgs e)
    {
        if (closing) return;
        double progress = Math.Min(1.0, clock.Elapsed.TotalMilliseconds / Math.Max(1.0, animationMs));
        double eased = 1.0 - Math.Pow(1.0 - progress, 3.0);
        int offset = (int)Math.Round(slideFrom * (1.0 - eased));
        int alpha = (int)Math.Round(255 * (0.05 + 0.95 * eased));
        PushFrame(offset, alpha);
        if (progress >= 1.0)
        {
            entranceTimer.Stop();
            entranceDone = true;
            PushFrame(0, 255);
            if (!hovered) timer.Start();
        }
    }

    private void BeginClose()
    {
        if (closing) return;
        closing = true;
        timer.Stop();
        entranceTimer.Stop();
        keepTimer.Stop();
        if (animationMs <= 0)
        {
            Close();
            return;
        }
        clock.Restart();
        entranceTimer.Interval = 15;
        entranceTimer.Tick -= OnAnimationTick;
        entranceTimer.Tick += OnCloseTick;
        entranceTimer.Start();
    }

    private void OnCloseTick(object sender, EventArgs e)
    {
        double progress = Math.Min(1.0, clock.Elapsed.TotalMilliseconds / 170.0);
        double eased = progress * progress;
        int offset = (int)Math.Round(slideSign * DpiScale(scale, 40) * eased);
        int alpha = (int)Math.Round(255 * (1.0 - progress));
        PushFrame(offset, alpha);
        if (progress >= 1.0)
        {
            entranceTimer.Stop();
            Close();
        }
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (HasButton)
        {
            bool over = ButtonRect().Contains(e.Location);
            if (over != hoverButton)
            {
                hoverButton = over;
                Cursor = over ? Cursors.Hand : Cursors.Default;
                ComposeFrame();
                PushFrame(currentOffset, currentAlpha);
            }
        }
        base.OnMouseMove(e);
    }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (HasButton && ButtonRect().Contains(e.Location) && buttonState == "idle")
        {
            pressButton = true;
            hoverButton = true;
            Cursor = Cursors.Hand;
            ComposeFrame();
            PushFrame(currentOffset, currentAlpha);
        }
        base.OnMouseDown(e);
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        bool onButton = HasButton && ButtonRect().Contains(e.Location);
        if (pressButton)
        {
            pressButton = false;
            if (onButton) StartConfirm();
            else ComposeFrame();
            PushFrame(currentOffset, currentAlpha);
        }
        else if (!onButton)
        {
            ClickCard();
        }
        base.OnMouseUp(e);
    }

    private void ClickCard()
    {
        try
        {
            DshActions.Log("click handler");
            DshActions.FocusDsh(Handle);
        }
        catch (Exception ex) { DshActions.Log("click-error " + ex.Message); }
        try { timer.Stop(); Close(); } catch { }
    }

    private void StartConfirm()
    {
        if (previewMode)
        {
            DshActions.Log("confirm-preview");
            buttonState = "ok";
            ComposeFrame();
            PushFrame(currentOffset, currentAlpha);
            var done = new System.Windows.Forms.Timer { Interval = 800 };
            done.Tick += (s, e) => { done.Stop(); done.Dispose(); BeginClose(); };
            done.Start();
            return;
        }
        DshActions.Log("confirm-click id=" + approvalId);
        buttonState = "working";
        ComposeFrame();
        PushFrame(currentOffset, currentAlpha);
        ThreadPool.QueueUserWorkItem(delegate
        {
            string json = DshActions.PostConfirm(confirmUrl, confirmToken, approvalId);
            try { BeginInvoke(new Action(delegate { OnConfirmResult(json); })); } catch { }
        });
    }

    private void OnConfirmResult(string json)
    {
        bool confirmed = json.IndexOf("\"confirmed\":true", StringComparison.OrdinalIgnoreCase) >= 0;
        bool alreadyHandled = json.IndexOf("\"reason\":\"stale\"", StringComparison.OrdinalIgnoreCase) >= 0
            || json.IndexOf("\"reason\":\"not-pending\"", StringComparison.OrdinalIgnoreCase) >= 0;
        DshActions.Log("confirm-result " + (confirmed ? "ok" : "fail") + " " + json);
        try
        {
            buttonState = confirmed ? "ok" : "fail";
            ComposeFrame();
            PushFrame(currentOffset, currentAlpha);
            timer.Stop();
            var done = new System.Windows.Forms.Timer { Interval = confirmed ? 700 : 1100 };
            done.Tick += (s, e) =>
            {
                done.Stop();
                done.Dispose();
                if (!confirmed && !alreadyHandled)
                {
                    try { DshActions.FocusDsh(Handle); } catch { }
                }
                BeginClose();
            };
            done.Start();
        }
        catch { }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        try { entranceTimer.Stop(); timer.Stop(); keepTimer.Stop(); } catch { }
        try { entranceTimer.Dispose(); timer.Dispose(); keepTimer.Dispose(); } catch { }
        try { if (frame != null) frame.Dispose(); if (baseBitmap != null) baseBitmap.Dispose(); } catch { }
        try { titleFont.Dispose(); bodyFont.Dispose(); buttonFont.Dispose(); } catch { }
        base.OnFormClosing(e);
    }
}
'@

[DshActions]::LogPath = $logPath
[DshActions]::EnableDpiAwareness()

if ($Diagnose) {
    foreach ($line in [DshActions]::DumpWindows()) { [DshActions]::Log($line) }
    exit 0
}

if (-not $Quiet) {
    $form = New-Object DshToast($title, $body, $timeoutMs)
    [System.Windows.Forms.Application]::Run($form)
}
