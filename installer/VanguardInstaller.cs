using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;

static class InstallerProgram
{
    public const string ProductName = "CUST CTF";
    public const string ExeName = "CUSTCTF.exe";
    public const string LegacyExeName = "VanguardCTF.exe";
    public const string FolderName = "CUSTCTF";
    public const string ProductVersion = "0.5.2";

    [STAThread]
    static int Main(string[] args)
    {
        bool silent = false;
        bool noShortcut = false;
        string dirArg = "";
        string previewPath = "";
        foreach (var raw in args)
        {
            string a = raw ?? "";
            if (a.Equals("/S", StringComparison.OrdinalIgnoreCase) || a.Equals("/silent", StringComparison.OrdinalIgnoreCase)) silent = true;
            else if (a.Equals("/NOSHORTCUT", StringComparison.OrdinalIgnoreCase)) noShortcut = true;
            else if (a.StartsWith("/DIR=", StringComparison.OrdinalIgnoreCase)) dirArg = a.Substring(5).Trim('"');
            else if (a.StartsWith("/PREVIEW=", StringComparison.OrdinalIgnoreCase)) previewPath = a.Substring(9).Trim('"');
        }
        string defaultTarget = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            FolderName);
        string target = ResolveInstallDir(string.IsNullOrEmpty(dirArg) ? defaultTarget : dirArg);

        if (!string.IsNullOrEmpty(previewPath))
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var form = new InstallForm(target))
            {
                form.RenderPreview(previewPath);
            }
            return 0;
        }

        if (silent)
        {
            try
            {
                Install(target, !noShortcut, !noShortcut, false, null, !noShortcut);
                return 0;
            }
            catch (Exception ex)
            {
                try
                {
                    File.WriteAllText(
                        Path.Combine(Path.GetTempPath(), "cust-ctf-installer-error.txt"),
                        ex.ToString());
                }
                catch { }
                return 1;
            }
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new InstallForm(target));
        return 0;
    }

    /// <summary>
    /// Never install into an arbitrary non-empty user folder. If the chosen folder already
    /// contains other data, install into a CUSTCTF subfolder instead of touching it.
    /// </summary>
    public static string ResolveInstallDir(string chosen)
    {
        string path = Path.GetFullPath(chosen);
        string trimmed = path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        if (trimmed.Length > 0) path = trimmed;
        try
        {
            if (Directory.Exists(path))
            {
                bool hasEntries = Directory.GetFileSystemEntries(path).Length > 0;
                bool hasHost = File.Exists(Path.Combine(path, "resources", "app", "host", "server.mjs"));
                bool isExistingInstall = hasHost && (
                    File.Exists(Path.Combine(path, ExeName)) ||
                    File.Exists(Path.Combine(path, LegacyExeName)));
                string leaf = Path.GetFileName(path);
                bool namedProduct = leaf.Equals(FolderName, StringComparison.OrdinalIgnoreCase)
                    || leaf.Equals("CUST CTF", StringComparison.OrdinalIgnoreCase);
                if (hasEntries && !isExistingInstall && !namedProduct)
                {
                    path = Path.Combine(path, FolderName);
                }
            }
        }
        catch { }
        return path;
    }

    static void EnsureNotRunning(string exePath)
    {
        if (!File.Exists(exePath)) return;
        try
        {
            using (var check = new FileStream(exePath, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
        }
        catch (IOException)
        {
            throw new Exception("检测到 CUST CTF 正在运行，请先完全退出程序后再安装。\n不会删除或修改任何已有文件。");
        }
    }

    public static void Install(
        string targetDir,
        bool desktopShortcut,
        bool startMenuShortcut,
        bool launch,
        Action<string, int> progress,
        bool createShortcuts)
    {
        string zipPath = Path.Combine(Path.GetTempPath(), "cust-ctf-payload-" + Guid.NewGuid().ToString("N") + ".zip");
        string staging = Path.Combine(Path.GetTempPath(), "cust-ctf-stage-" + Guid.NewGuid().ToString("N"));
        try
        {
            EnsureNotRunning(Path.Combine(targetDir, ExeName));
            EnsureNotRunning(Path.Combine(targetDir, LegacyExeName));

            using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            {
                if (resource == null) throw new Exception("安装包缺少内嵌 payload.zip");
                using (var file = File.Create(zipPath))
                {
                    byte[] buffer = new byte[1 << 20];
                    long done = 0;
                    long total = resource.Length;
                    int lastPercent = -1;
                    int read;
                    while ((read = resource.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        file.Write(buffer, 0, read);
                        done += read;
                        int percent = total > 0 ? (int)(done * 58 / total) : 58;
                        if (percent != lastPercent)
                        {
                            lastPercent = percent;
                            if (progress != null) progress("正在校验并准备安装载荷...", percent);
                        }
                    }
                }
            }

            if (progress != null) progress("正在解压运行环境与离线沙盒组件（约 450 MB）...", -1);
            Directory.CreateDirectory(staging);
            ZipFile.ExtractToDirectory(zipPath, staging);

            if (progress != null) progress("正在写入目标目录：" + targetDir, 82);
            Directory.CreateDirectory(targetDir);
            // IMPORTANT: never Directory.Delete the target directory. It may be a user-chosen
            // folder containing unrelated data. Only overwrite files that belong to this app.
            CopyDirectory(staging, targetDir);

            try { Directory.Delete(staging, true); } catch { }

            string exe = Path.Combine(targetDir, ExeName);
            if (!File.Exists(exe)) throw new Exception("安装完成但未找到主程序 " + ExeName);

            string iconFile = Path.Combine(targetDir, "resources", "app", "host", "assets", "cust-emblem.ico");
            if (!File.Exists(iconFile)) iconFile = exe;

            if (createShortcuts && (desktopShortcut || startMenuShortcut))
            {
                if (progress != null) progress("正在创建 CUST CTF 快捷方式...", 95);
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                if (desktopShortcut) CreateShortcut(Path.Combine(desktop, "CUST CTF.lnk"), exe, targetDir, iconFile);
                if (startMenuShortcut) CreateShortcut(Path.Combine(programs, "CUST CTF.lnk"), exe, targetDir, iconFile);
            }

            if (progress != null) progress("CUST CTF 安装完成", 100);
            if (launch)
            {
                LaunchApp(exe, targetDir);
            }
        }
        finally
        {
            try { if (File.Exists(zipPath)) File.Delete(zipPath); } catch { }
            try { if (Directory.Exists(staging)) Directory.Delete(staging, true); } catch { }
        }
    }

    public static void LaunchApp(string exePath, string workDir)
    {
        try
        {
            Process.Start(new ProcessStartInfo(exePath) { WorkingDirectory = workDir, UseShellExecute = true });
        }
        catch { }
    }

    static void CopyDirectory(string source, string destination)
    {
        Directory.CreateDirectory(destination);
        foreach (string file in Directory.GetFiles(source))
        {
            try
            {
                File.Copy(file, Path.Combine(destination, Path.GetFileName(file)), true);
            }
            catch (Exception ex)
            {
                throw new Exception("无法写入 " + file + "\n请确认 CUST CTF 已经退出，或更换安装目录。\n" + ex.Message);
            }
        }
        foreach (string dir in Directory.GetDirectories(source))
        {
            CopyDirectory(dir, Path.Combine(destination, Path.GetFileName(dir)));
        }
    }

    static void CreateShortcut(string linkPath, string targetExe, string workDir, string iconPath)
    {
        try
        {
            string folder = Path.GetDirectoryName(linkPath);
            if (!string.IsNullOrEmpty(folder)) Directory.CreateDirectory(folder);
            string script =
                "$ws = New-Object -ComObject WScript.Shell; " +
                "$s = $ws.CreateShortcut('" + linkPath.Replace("'", "''") + "'); " +
                "$s.TargetPath = '" + targetExe.Replace("'", "''") + "'; " +
                "$s.WorkingDirectory = '" + workDir.Replace("'", "''") + "'; " +
                "$s.IconLocation = '" + iconPath.Replace("'", "''") + ",0'; " +
                "$s.Description = 'CUST CTF 解题工作台'; " +
                "$s.Save()";
            var psi = new ProcessStartInfo(
                "powershell.exe",
                "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command \"" + script + "\"");
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            using (var process = Process.Start(psi))
            {
                if (process != null) process.WaitForExit(20000);
            }
        }
        catch { }
    }
}

static class UiDraw
{
    public static GraphicsPath RoundedRect(Rectangle bounds, int radius)
    {
        int d = radius * 2;
        var path = new GraphicsPath();
        if (radius <= 0)
        {
            path.AddRectangle(bounds);
            return path;
        }
        path.AddArc(bounds.Left, bounds.Top, d, d, 180, 90);
        path.AddArc(bounds.Right - d, bounds.Top, d, d, 270, 90);
        path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
        path.AddArc(bounds.Left, bounds.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
}

sealed class HeroBanner : Panel
{
    readonly Image emblem;

    public HeroBanner(Image emblemImage)
    {
        emblem = emblemImage;
        DoubleBuffered = true;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
        var rect = ClientRectangle;

        using (var bg = new LinearGradientBrush(rect, Color.FromArgb(19, 26, 38), Color.FromArgb(14, 18, 25), LinearGradientMode.Vertical))
        {
            g.FillRectangle(bg, rect);
        }

        // Subtle ambient sapphire glow at top-left
        using (var glowPath = new GraphicsPath())
        {
            glowPath.AddEllipse(-60, -70, 340, 220);
            using (var pgb = new PathGradientBrush(glowPath))
            {
                pgb.CenterColor = Color.FromArgb(36, 77, 163, 255);
                pgb.SurroundColors = new Color[] { Color.FromArgb(0, 77, 163, 255) };
                g.FillPath(pgb, glowPath);
            }
        }

        // Emblem rounded card
        var badgeRect = new Rectangle(24, 21, 74, 74);
        using (var badgePath = UiDraw.RoundedRect(badgeRect, 18))
        using (var badgeFill = new SolidBrush(Color.FromArgb(24, 32, 45)))
        using (var badgePen = new Pen(Color.FromArgb(52, 74, 106), 1f))
        {
            g.FillPath(badgeFill, badgePath);
            g.DrawPath(badgePen, badgePath);
        }

        if (emblem != null)
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(emblem, new Rectangle(30, 27, 62, 62));
        }

        // Brand title: CUST + smaller CTF badge
        using (var custFont = new Font("Microsoft YaHei UI", 18.5f, FontStyle.Bold))
        using (var ctfFont = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold))
        using (var subFont = new Font("Microsoft YaHei UI", 9.2f, FontStyle.Regular))
        using (var chipFont = new Font("Microsoft YaHei UI", 8.2f, FontStyle.Regular))
        using (var whiteBrush = new SolidBrush(Color.FromArgb(241, 245, 249)))
        using (var accentBrush = new SolidBrush(Color.FromArgb(96, 174, 255)))
        using (var subBrush = new SolidBrush(Color.FromArgb(146, 160, 180)))
        {
            float titleX = 112f;
            float titleY = 19f;
            g.DrawString("CUST", custFont, whiteBrush, titleX, titleY);
            SizeF custSize = g.MeasureString("CUST", custFont);

            // Smaller CTF pill next to CUST
            var pillRect = new Rectangle((int)(titleX + custSize.Width + 2), 25, 44, 22);
            using (var pillPath = UiDraw.RoundedRect(pillRect, 6))
            using (var pillFill = new SolidBrush(Color.FromArgb(22, 44, 74)))
            using (var pillPen = new Pen(Color.FromArgb(48, 98, 164), 1f))
            {
                g.FillPath(pillFill, pillPath);
                g.DrawPath(pillPen, pillPath);
            }
            var sfCenter = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString("CTF", ctfFont, accentBrush, pillRect, sfCenter);

            // Version pill on far right
            var verRect = new Rectangle(rect.Width - 82, 24, 58, 22);
            using (var verPath = UiDraw.RoundedRect(verRect, 6))
            using (var verFill = new SolidBrush(Color.FromArgb(25, 33, 46)))
            using (var verPen = new Pen(Color.FromArgb(44, 56, 76), 1f))
            {
                g.FillPath(verFill, verPath);
                g.DrawPath(verPen, verPath);
            }
            g.DrawString("v" + InstallerProgram.ProductVersion, chipFont, subBrush, verRect, sfCenter);

            g.DrawString("长春理工大学 · 独立 CTF 智能解题工作台", subFont, subBrush, 114f, 54f);

            // Feature tags row
            string[] tags = new string[] { "内置离线沙盒", "28 项专精工具", "本地凭据加密" };
            int tx = 114;
            foreach (string tag in tags)
            {
                SizeF ts = g.MeasureString(tag, chipFont);
                var tr = new Rectangle(tx, 79, (int)ts.Width + 14, 20);
                using (var tp = UiDraw.RoundedRect(tr, 5))
                using (var tf = new SolidBrush(Color.FromArgb(24, 32, 44)))
                using (var tpen = new Pen(Color.FromArgb(39, 51, 70), 1f))
                using (var tb = new SolidBrush(Color.FromArgb(165, 179, 198)))
                {
                    g.FillPath(tf, tp);
                    g.DrawPath(tpen, tp);
                    g.DrawString(tag, chipFont, tb, tr, sfCenter);
                }
                tx += tr.Width + 8;
            }
        }

        using (var bottomPen = new Pen(Color.FromArgb(34, 45, 62), 1f))
        {
            g.DrawLine(bottomPen, 0, rect.Height - 1, rect.Width, rect.Height - 1);
        }
    }
}

sealed class CardPanel : Panel
{
    public CardPanel()
    {
        DoubleBuffered = true;
        BackColor = Color.FromArgb(22, 29, 40);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var r = new Rectangle(0, 0, Width - 1, Height - 1);
        using (var path = UiDraw.RoundedRect(r, 10))
        using (var pen = new Pen(Color.FromArgb(40, 52, 72), 1f))
        {
            g.DrawPath(pen, path);
        }
    }
}

sealed class ModernProgressBar : Control
{
    int value;
    bool indeterminate;
    bool completed;
    int pulseOffset;
    readonly Timer pulseTimer;

    public ModernProgressBar()
    {
        DoubleBuffered = true;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
        Height = 10;
        pulseTimer = new Timer { Interval = 45 };
        pulseTimer.Tick += delegate
        {
            pulseOffset = (pulseOffset + 12) % Math.Max(120, Width + 120);
            Invalidate();
        };
    }

    public void SetState(int percent, bool done)
    {
        completed = done;
        if (percent < 0)
        {
            indeterminate = true;
            if (!pulseTimer.Enabled) pulseTimer.Start();
        }
        else
        {
            indeterminate = false;
            if (pulseTimer.Enabled) pulseTimer.Stop();
            value = Math.Max(0, Math.Min(100, percent));
        }
        Invalidate();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) pulseTimer.Dispose();
        base.Dispose(disposing);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var track = new Rectangle(0, 0, Width - 1, Height - 1);
        using (var trackPath = UiDraw.RoundedRect(track, 5))
        using (var trackFill = new SolidBrush(Color.FromArgb(26, 34, 48)))
        using (var trackPen = new Pen(Color.FromArgb(39, 51, 70), 1f))
        {
            g.FillPath(trackFill, trackPath);
            g.DrawPath(trackPen, trackPath);

            if (indeterminate)
            {
                int segW = Math.Max(90, Width / 3);
                int x = pulseOffset - segW / 2;
                var seg = new Rectangle(x, 0, segW, Height - 1);
                g.SetClip(trackPath);
                using (var br = new LinearGradientBrush(seg, Color.FromArgb(31, 116, 218), Color.FromArgb(95, 176, 255), LinearGradientMode.Horizontal))
                {
                    g.FillRectangle(br, seg);
                }
                g.ResetClip();
            }
            else if (value > 0)
            {
                int fillW = Math.Max(10, (Width - 1) * value / 100);
                var fillRect = new Rectangle(0, 0, fillW, Height - 1);
                Color c1 = completed ? Color.FromArgb(22, 163, 108) : Color.FromArgb(31, 116, 218);
                Color c2 = completed ? Color.FromArgb(63, 210, 152) : Color.FromArgb(88, 170, 255);
                g.SetClip(trackPath);
                using (var br = new LinearGradientBrush(fillRect, c1, c2, LinearGradientMode.Horizontal))
                {
                    g.FillRectangle(br, fillRect);
                }
                g.ResetClip();
            }
        }
    }
}

sealed class InstallForm : Form
{
    readonly TextBox pathBox;
    readonly Button browseButton;
    readonly Button installButton;
    readonly Button closeButton;
    readonly CheckBox desktopCheck;
    readonly CheckBox startMenuCheck;
    readonly CheckBox launchCheck;
    readonly ModernProgressBar bar;
    readonly Label statusLabel;
    readonly Label percentLabel;
    readonly Image emblemImage;
    bool finished;
    string installedTarget = "";

    static Image LoadEmbeddedEmblem()
    {
        try
        {
            var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("cust-emblem.png");
            if (stream != null) return Image.FromStream(stream);
        }
        catch { }
        return null;
    }

    static Icon LoadEmbeddedIcon()
    {
        try
        {
            var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("cust-emblem.ico");
            if (stream != null) return new Icon(stream);
        }
        catch { }
        return null;
    }

    public InstallForm(string targetDir)
    {
        DoubleBuffered = true;
        AutoScaleMode = AutoScaleMode.None;
        Text = "CUST CTF 安装程序";
        ClientSize = new Size(640, 444);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        MinimizeBox = true;
        BackColor = Color.FromArgb(14, 17, 22);
        ForeColor = Color.FromArgb(241, 245, 249);
        Font = new Font("Microsoft YaHei UI", 9.2f, FontStyle.Regular);

        var icon = LoadEmbeddedIcon();
        if (icon != null) Icon = icon;
        emblemImage = LoadEmbeddedEmblem();

        var hero = new HeroBanner(emblemImage)
        {
            Left = 0, Top = 0, Width = 640, Height = 118,
        };

        var card = new CardPanel
        {
            Left = 24, Top = 134, Width = 592, Height = 166,
        };

        var pathTitle = new Label
        {
            Text = "安装目录",
            Left = 18, Top = 15, Width = 140, Height = 20,
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
            ForeColor = Color.FromArgb(226, 232, 240),
            BackColor = Color.Transparent,
        };

        var inputWrap = new Panel
        {
            Left = 18, Top = 40, Width = 460, Height = 32,
            BackColor = Color.FromArgb(14, 19, 27),
        };
        inputWrap.Paint += delegate(object s, PaintEventArgs pe)
        {
            using (var pen = new Pen(Color.FromArgb(46, 60, 82), 1f))
            {
                pe.Graphics.DrawRectangle(pen, 0, 0, inputWrap.Width - 1, inputWrap.Height - 1);
            }
        };

        pathBox = new TextBox
        {
            Left = 10, Top = 7, Width = 440,
            Text = targetDir,
            BorderStyle = BorderStyle.None,
            BackColor = Color.FromArgb(14, 19, 27),
            ForeColor = Color.FromArgb(241, 245, 249),
            Font = new Font("Consolas", 9.8f, FontStyle.Regular),
        };
        inputWrap.Controls.Add(pathBox);

        browseButton = new Button
        {
            Left = 486, Top = 40, Width = 88, Height = 32,
            Text = "浏览目录…",
            BackColor = Color.FromArgb(32, 42, 57),
            ForeColor = Color.FromArgb(226, 232, 240),
            FlatStyle = FlatStyle.Flat,
            Cursor = Cursors.Hand,
        };
        browseButton.FlatAppearance.BorderColor = Color.FromArgb(52, 67, 90);
        browseButton.FlatAppearance.BorderSize = 1;
        browseButton.FlatAppearance.MouseOverBackColor = Color.FromArgb(42, 55, 74);
        browseButton.Click += OnBrowse;

        var hint = new Label
        {
            Left = 18, Top = 80, Width = 556, Height = 20,
            Text = "安全保护：若选择非空文件夹，会自动安装到其下 CUSTCTF 子目录，绝不删除或覆盖其他文件。",
            Font = new Font("Microsoft YaHei UI", 8.4f, FontStyle.Regular),
            ForeColor = Color.FromArgb(128, 142, 163),
            BackColor = Color.Transparent,
        };

        var divider = new Panel
        {
            Left = 18, Top = 108, Width = 556, Height = 1,
            BackColor = Color.FromArgb(34, 45, 62),
        };

        desktopCheck = new CheckBox
        {
            Left = 18, Top = 122, Width = 172, Height = 26,
            Text = "创建桌面快捷方式",
            Checked = true,
            ForeColor = Color.FromArgb(215, 224, 236),
            BackColor = Color.Transparent,
            Cursor = Cursors.Hand,
        };
        startMenuCheck = new CheckBox
        {
            Left = 198, Top = 122, Width = 166, Height = 26,
            Text = "添加到开始菜单",
            Checked = true,
            ForeColor = Color.FromArgb(215, 224, 236),
            BackColor = Color.Transparent,
            Cursor = Cursors.Hand,
        };
        launchCheck = new CheckBox
        {
            Left = 372, Top = 122, Width = 206, Height = 26,
            Text = "安装完成后启动 CUST CTF",
            Checked = true,
            ForeColor = Color.FromArgb(215, 224, 236),
            BackColor = Color.Transparent,
            Cursor = Cursors.Hand,
        };

        card.Controls.AddRange(new Control[] {
            pathTitle, inputWrap, browseButton, hint, divider, desktopCheck, startMenuCheck, launchCheck,
        });

        statusLabel = new Label
        {
            Left = 24, Top = 316, Width = 490, Height = 22,
            Text = "准备就绪，点击「立即安装」开始部署 CUST CTF。",
            ForeColor = Color.FromArgb(160, 174, 194),
        };
        percentLabel = new Label
        {
            Left = 520, Top = 316, Width = 96, Height = 22,
            Text = "待安装",
            TextAlign = ContentAlignment.TopRight,
            Font = new Font("Consolas", 9.5f, FontStyle.Bold),
            ForeColor = Color.FromArgb(96, 174, 255),
        };
        bar = new ModernProgressBar
        {
            Left = 24, Top = 344, Width = 592, Height = 10,
        };

        var footer = new Panel
        {
            Left = 0, Top = 382, Width = 640, Height = 62,
            BackColor = Color.FromArgb(17, 22, 30),
        };
        footer.Paint += delegate(object s, PaintEventArgs pe)
        {
            using (var pen = new Pen(Color.FromArgb(32, 42, 58), 1f))
            {
                pe.Graphics.DrawLine(pen, 0, 0, footer.Width, 0);
            }
        };

        var footerNote = new Label
        {
            Left = 24, Top = 21, Width = 320, Height = 22,
            Text = "无需管理员权限 · 本地数据独立存储",
            Font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Regular),
            ForeColor = Color.FromArgb(110, 124, 145),
            BackColor = Color.Transparent,
        };

        closeButton = new Button
        {
            Text = "退出",
            Left = 362, Top = 14, Width = 90, Height = 34,
            BackColor = Color.FromArgb(28, 36, 49),
            ForeColor = Color.FromArgb(203, 213, 225),
            FlatStyle = FlatStyle.Flat,
            Cursor = Cursors.Hand,
        };
        closeButton.FlatAppearance.BorderColor = Color.FromArgb(46, 59, 80);
        closeButton.FlatAppearance.BorderSize = 1;
        closeButton.FlatAppearance.MouseOverBackColor = Color.FromArgb(38, 49, 66);
        closeButton.Click += delegate { Close(); };

        installButton = new Button
        {
            Text = "立即安装",
            Left = 462, Top = 14, Width = 154, Height = 34,
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
            BackColor = Color.FromArgb(31, 116, 218),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
            Cursor = Cursors.Hand,
        };
        installButton.FlatAppearance.BorderSize = 0;
        installButton.FlatAppearance.MouseOverBackColor = Color.FromArgb(45, 132, 236);
        installButton.Click += OnInstall;

        footer.Controls.AddRange(new Control[] { footerNote, closeButton, installButton });

        Controls.AddRange(new Control[] {
            hero, card, statusLabel, percentLabel, bar, footer,
        });
    }

    public void RenderPreview(string outputPath)
    {
        string full = Path.GetFullPath(outputPath);
        string dir = Path.GetDirectoryName(full);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        StartPosition = FormStartPosition.Manual;
        Location = new Point(-3200, -3200);
        ShowInTaskbar = false;
        Show();
        PerformLayout();
        Refresh();
        Application.DoEvents();
        using (var bmp = new Bitmap(Width, Height))
        {
            DrawToBitmap(bmp, new Rectangle(0, 0, Width, Height));
            bmp.Save(full, System.Drawing.Imaging.ImageFormat.Png);
        }
        Hide();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && emblemImage != null) emblemImage.Dispose();
        base.Dispose(disposing);
    }

    void OnBrowse(object sender, EventArgs e)
    {
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.Description = "选择 CUST CTF 安装位置";
            dialog.SelectedPath = pathBox.Text;
            if (dialog.ShowDialog(this) == DialogResult.OK)
            {
                pathBox.Text = InstallerProgram.ResolveInstallDir(dialog.SelectedPath);
            }
        }
    }

    void Report(string message, int percent)
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke((Action)(delegate { Report(message, percent); })); } catch { }
            return;
        }
        bar.SetState(percent, percent >= 100);
        statusLabel.Text = message;
        percentLabel.Text = percent >= 0 ? (percent.ToString() + "%") : "解压中…";
    }

    void SetInputsEnabled(bool enabled)
    {
        installButton.Enabled = enabled;
        browseButton.Enabled = enabled;
        closeButton.Enabled = enabled;
        pathBox.Enabled = enabled;
        desktopCheck.Enabled = enabled;
        startMenuCheck.Enabled = enabled;
        launchCheck.Enabled = enabled;
    }

    async void OnInstall(object sender, EventArgs e)
    {
        if (finished)
        {
            string exe = Path.Combine(installedTarget, InstallerProgram.ExeName);
            if (File.Exists(exe)) InstallerProgram.LaunchApp(exe, installedTarget);
            Close();
            return;
        }

        string requested = pathBox.Text.Trim();
        if (string.IsNullOrEmpty(requested))
        {
            MessageBox.Show(this, "请填写有效的安装目录。", "CUST CTF 安装程序");
            return;
        }

        string target = InstallerProgram.ResolveInstallDir(requested);
        pathBox.Text = target;
        SetInputsEnabled(false);
        bar.SetState(2, false);
        statusLabel.ForeColor = Color.FromArgb(160, 174, 194);
        statusLabel.Text = "正在初始化安装目录：" + target;
        percentLabel.Text = "2%";
        Action<string, int> progress = delegate(string message, int percent) { Report(message, percent); };

        try
        {
            bool makeDesktop = desktopCheck.Checked;
            bool makeStartMenu = startMenuCheck.Checked;
            bool autoLaunch = launchCheck.Checked;
            await Task.Run(delegate
            {
                InstallerProgram.Install(
                    target,
                    makeDesktop,
                    makeStartMenu,
                    autoLaunch,
                    progress,
                    makeDesktop || makeStartMenu);
            });

            installedTarget = target;
            finished = true;
            bar.SetState(100, true);
            percentLabel.ForeColor = Color.FromArgb(63, 210, 152);
            percentLabel.Text = "100%";
            statusLabel.ForeColor = Color.FromArgb(63, 210, 152);

            if (launchCheck.Checked)
            {
                statusLabel.Text = "安装完成，正在启动 CUST CTF…";
                await Task.Delay(550);
                Close();
                return;
            }

            statusLabel.Text = "安装完成 · 目录：" + target;
            closeButton.Text = "完成";
            closeButton.Enabled = true;
            installButton.Text = "立即启动 CUST CTF";
            installButton.BackColor = Color.FromArgb(18, 138, 96);
            installButton.FlatAppearance.MouseOverBackColor = Color.FromArgb(24, 158, 110);
            installButton.Enabled = true;
        }
        catch (Exception ex)
        {
            bar.SetState(0, false);
            percentLabel.Text = "失败";
            statusLabel.ForeColor = Color.FromArgb(255, 115, 115);
            statusLabel.Text = "安装未能完成，请检查提示后重试。";
            MessageBox.Show(this, ex.Message, "CUST CTF 安装失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            SetInputsEnabled(true);
        }
    }
}
