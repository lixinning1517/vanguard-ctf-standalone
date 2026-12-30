using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;

static class InstallerProgram
{
    [STAThread]
    static int Main(string[] args)
    {
        bool silent = false;
        bool noShortcut = false;
        string dirArg = "";
        foreach (var raw in args)
        {
            string a = raw ?? "";
            if (a.Equals("/S", StringComparison.OrdinalIgnoreCase) || a.Equals("/silent", StringComparison.OrdinalIgnoreCase)) silent = true;
            else if (a.Equals("/NOSHORTCUT", StringComparison.OrdinalIgnoreCase)) noShortcut = true;
            else if (a.StartsWith("/DIR=", StringComparison.OrdinalIgnoreCase)) dirArg = a.Substring(5).Trim('"');
        }
        string defaultTarget = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            "VanguardCTF");
        string target = ResolveInstallDir(string.IsNullOrEmpty(dirArg) ? defaultTarget : dirArg);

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
                        Path.Combine(Path.GetTempPath(), "vanguard-ctf-installer-error.txt"),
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
    /// contains other data, install into a VanguardCTF subfolder instead of touching it.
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
                bool isExistingInstall = File.Exists(Path.Combine(path, "VanguardCTF.exe"))
                    && File.Exists(Path.Combine(path, "resources", "app", "host", "server.mjs"));
                bool namedProduct = Path.GetFileName(path).Equals("VanguardCTF", StringComparison.OrdinalIgnoreCase);
                if (hasEntries && !isExistingInstall && !namedProduct)
                {
                    path = Path.Combine(path, "VanguardCTF");
                }
            }
        }
        catch { }
        return path;
    }

    public static void Install(
        string targetDir,
        bool desktopShortcut,
        bool startMenuShortcut,
        bool launch,
        Action<string, int> progress,
        bool createShortcuts)
    {
        string zipPath = Path.Combine(Path.GetTempPath(), "vanguard-ctf-payload-" + Guid.NewGuid().ToString("N") + ".zip");
        string staging = Path.Combine(Path.GetTempPath(), "vanguard-ctf-stage-" + Guid.NewGuid().ToString("N"));
        try
        {
            // Refuse early when the previously installed program is still running, instead of
            // hitting locked files halfway through the copy.
            string existingExe = Path.Combine(targetDir, "VanguardCTF.exe");
            if (File.Exists(existingExe))
            {
                try
                {
                    using (var check = new FileStream(existingExe, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
                }
                catch (IOException)
                {
                    throw new Exception("检测到 Vanguard CTF 正在运行，请先完全退出程序后再安装。\n不会删除或修改任何已有文件。");
                }
            }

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
                        int percent = total > 0 ? (int)(done * 60 / total) : 100;
                        if (percent != lastPercent)
                        {
                            lastPercent = percent;
                            if (progress != null) progress("正在准备安装文件...", percent);
                        }
                    }
                }
            }

            if (progress != null) progress("正在展开程序文件（约 500 MB，需要一点时间）...", -1);
            Directory.CreateDirectory(staging);
            ZipFile.ExtractToDirectory(zipPath, staging);

            if (progress != null) progress("正在写入安装目录：" + targetDir, 80);
            Directory.CreateDirectory(targetDir);
            // IMPORTANT: never Directory.Delete the target directory. It may be a user-chosen
            // folder containing unrelated data. Only overwrite files that belong to this app.
            CopyDirectory(staging, targetDir);

            try { Directory.Delete(staging, true); } catch { }

            string exe = Path.Combine(targetDir, "VanguardCTF.exe");
            if (!File.Exists(exe)) throw new Exception("安装完成但找不到 VanguardCTF.exe");

            if (createShortcuts)
            {
                if (progress != null) progress("正在创建快捷方式...", 95);
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                if (desktopShortcut) CreateShortcut(Path.Combine(desktop, "Vanguard CTF.lnk"), exe, targetDir);
                if (startMenuShortcut) CreateShortcut(Path.Combine(programs, "Vanguard CTF.lnk"), exe, targetDir);
            }

            if (progress != null) progress("安装完成", 100);
            if (launch)
            {
                try
                {
                    Process.Start(new ProcessStartInfo(exe) { WorkingDirectory = targetDir, UseShellExecute = true });
                }
                catch { }
            }
        }
        finally
        {
            try { if (File.Exists(zipPath)) File.Delete(zipPath); } catch { }
            try { if (Directory.Exists(staging)) Directory.Delete(staging, true); } catch { }
        }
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
                throw new Exception("无法写入 " + file + "\n请确认 Vanguard CTF 已经退出，或更换安装目录。\n" + ex.Message);
            }
        }
        foreach (string dir in Directory.GetDirectories(source))
        {
            CopyDirectory(dir, Path.Combine(destination, Path.GetFileName(dir)));
        }
    }

    static void CreateShortcut(string linkPath, string targetExe, string workDir)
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
                "$s.Description = 'Vanguard CTF'; " +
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

sealed class InstallForm : Form
{
    readonly TextBox pathBox;
    readonly Button browseButton;
    readonly Button installButton;
    readonly Button closeButton;
    readonly CheckBox desktopCheck;
    readonly CheckBox launchCheck;
    readonly ProgressBar bar;
    readonly Label statusLabel;

    public InstallForm(string targetDir)
    {
        Text = "Vanguard CTF 安装程序";
        Width = 580;
        Height = 340;
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        BackColor = Color.FromArgb(20, 23, 29);
        ForeColor = Color.White;

        var title = new Label
        {
            Text = "Vanguard CTF 解题工作台",
            Left = 20, Top = 18, Width = 520, Height = 30,
            Font = new Font("Microsoft YaHei UI", 14, FontStyle.Bold),
            ForeColor = Color.White,
        };
        var subtitle = new Label
        {
            Text = "独立 CTF Agent 工作台 · 安装后可直接双击运行",
            Left = 20, Top = 54, Width = 520, Height = 22,
            ForeColor = Color.FromArgb(150, 160, 180),
        };
        var pathLabel = new Label
        {
            Text = "安装目录",
            Left = 20, Top = 94, Width = 76, Height = 24,
            ForeColor = Color.FromArgb(180, 190, 205),
        };
        pathBox = new TextBox { Left = 100, Top = 90, Width = 340, Text = targetDir };
        browseButton = new Button { Left = 448, Top = 89, Width = 64, Height = 26, Text = "浏览..." };
        browseButton.Click += OnBrowse;
        var hint = new Label
        {
            Left = 100, Top = 118, Width = 480, Height = 20,
            Text = "如果选择的是非空普通文件夹，会自动安装到其下的 VanguardCTF 子目录，不会删除其他文件。",
            ForeColor = Color.FromArgb(130, 140, 160),
        };
        desktopCheck = new CheckBox { Left = 100, Top = 144, Width = 200, Height = 24, Text = "创建桌面快捷方式", Checked = true, ForeColor = Color.White };
        launchCheck = new CheckBox { Left = 320, Top = 144, Width = 200, Height = 24, Text = "安装完成后启动程序", Checked = true, ForeColor = Color.White };
        bar = new ProgressBar { Left = 20, Top = 180, Width = 520, Height = 16 };
        statusLabel = new Label { Left = 20, Top = 204, Width = 520, Height = 24, Text = "准备好后点击安装。", ForeColor = Color.FromArgb(180, 190, 205) };
        installButton = new Button
        {
            Text = "安装", Left = 404, Top = 250, Width = 136, Height = 34,
            BackColor = Color.FromArgb(33, 102, 216), ForeColor = Color.White, FlatStyle = FlatStyle.Flat,
        };
        installButton.Click += OnInstall;
        closeButton = new Button
        {
            Text = "退出", Left = 310, Top = 250, Width = 80, Height = 34,
            BackColor = Color.FromArgb(30, 36, 46), ForeColor = Color.White, FlatStyle = FlatStyle.Flat,
        };
        closeButton.Click += delegate { Close(); };

        Controls.AddRange(new Control[] {
            title, subtitle, pathLabel, pathBox, browseButton, hint, desktopCheck, launchCheck,
            bar, statusLabel, installButton, closeButton,
        });
    }

    void OnBrowse(object sender, EventArgs e)
    {
        using (var dialog = new FolderBrowserDialog())
        {
            dialog.SelectedPath = pathBox.Text;
            if (dialog.ShowDialog(this) == DialogResult.OK) pathBox.Text = dialog.SelectedPath;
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
        if (percent >= 0)
        {
            bar.Style = ProgressBarStyle.Continuous;
            bar.Value = Math.Max(0, Math.Min(100, percent));
        }
        else
        {
            bar.Style = ProgressBarStyle.Marquee;
        }
        statusLabel.Text = message;
    }

    async void OnInstall(object sender, EventArgs e)
    {
        string requested = pathBox.Text.Trim();
        if (string.IsNullOrEmpty(requested))
        {
            MessageBox.Show(this, "请填写有效的安装目录。", "Vanguard CTF");
            return;
        }
        string target = InstallerProgram.ResolveInstallDir(requested);
        pathBox.Text = target;
        installButton.Enabled = false;
        browseButton.Enabled = false;
        closeButton.Enabled = false;
        pathBox.Enabled = false;
        desktopCheck.Enabled = false;
        launchCheck.Enabled = false;
        bar.Style = ProgressBarStyle.Continuous;
        bar.Value = 0;
        statusLabel.Text = "开始安装到：" + target;
        Action<string, int> progress = delegate(string message, int percent) { Report(message, percent); };
        try
        {
            await Task.Run(delegate
            {
                InstallerProgram.Install(
                    target,
                    desktopCheck.Checked,
                    true,
                    launchCheck.Checked,
                    progress,
                    true);
            });
            MessageBox.Show(this, "Vanguard CTF 安装完成。\n安装目录：" + target, "Vanguard CTF");
            Close();
        }
        catch (Exception ex)
        {
            bar.Style = ProgressBarStyle.Continuous;
            bar.Value = 0;
            statusLabel.Text = "安装失败";
            MessageBox.Show(this, ex.Message, "安装失败");
            installButton.Enabled = true;
            browseButton.Enabled = true;
            closeButton.Enabled = true;
            pathBox.Enabled = true;
            desktopCheck.Enabled = true;
            launchCheck.Enabled = true;
        }
    }
}
