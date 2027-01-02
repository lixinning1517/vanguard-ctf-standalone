using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

static class InstallerProgram
{
    public const string ProductName = "CUST CTF";
    public const string ExeName = "CUSTCTF.exe";
    public const string LegacyExeName = "VanguardCTF.exe";
    public const string BrokerExeName = "CustCtfKeyBroker.exe";
    public const string UninstallerExeName = "Uninstall-CUSTCTF.exe";
    public const string ServiceName = "CustCtfKeyBroker";
    public const string ServiceAccountName = "NT SERVICE\\CustCtfKeyBroker";
    public const string FolderName = "CUSTCTF";
    public const string ProductVersion = "0.5.5";

    [STAThread]
    static int Main(string[] args)
    {
        bool silent = false;
        bool noShortcut = false;
        bool installBroker = false;
        bool uninstall = false;
        bool purgeBrokerData = false;
        string dirArg = "";
        string previewPath = "";

        string selfPath = "";
        try { selfPath = Assembly.GetExecutingAssembly().Location; } catch { }
        string selfLeaf = string.IsNullOrEmpty(selfPath) ? "" : Path.GetFileName(selfPath);
        if (selfLeaf.StartsWith("Uninstall", StringComparison.OrdinalIgnoreCase))
        {
            uninstall = true;
            if (!string.IsNullOrEmpty(selfPath))
            {
                dirArg = Path.GetDirectoryName(selfPath);
            }
        }

        if (args != null)
        {
            foreach (var raw in args)
            {
                string a = raw ?? "";
                if (a.Equals("/S", StringComparison.OrdinalIgnoreCase) || a.Equals("/silent", StringComparison.OrdinalIgnoreCase)) silent = true;
                else if (a.Equals("/NOSHORTCUT", StringComparison.OrdinalIgnoreCase)) noShortcut = true;
                else if (a.Equals("/INSTALLBROKER", StringComparison.OrdinalIgnoreCase) || a.Equals("/UPGRADEBROKER", StringComparison.OrdinalIgnoreCase)) installBroker = true;
                else if (a.Equals("/UNINSTALL", StringComparison.OrdinalIgnoreCase)) uninstall = true;
                else if (a.Equals("/PURGEBROKERDATA", StringComparison.OrdinalIgnoreCase)) purgeBrokerData = true;
                else if (a.StartsWith("/DIR=", StringComparison.OrdinalIgnoreCase)) dirArg = a.Substring(5).Trim('"');
                else if (a.StartsWith("/PREVIEW=", StringComparison.OrdinalIgnoreCase)) previewPath = a.Substring(9).Trim('"');
            }
        }

        string perUserDefault = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            FolderName);
        string protectedDefault = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            FolderName);
        string baseDefault = installBroker ? protectedDefault : perUserDefault;
        string target = ResolveInstallDir(string.IsNullOrEmpty(dirArg) ? baseDefault : dirArg);

        if (!string.IsNullOrEmpty(previewPath))
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var form = new InstallForm(perUserDefault, protectedDefault, installBroker))
            {
                form.RenderPreview(previewPath);
            }
            return 0;
        }

        if (uninstall)
        {
            return RunUninstallFlow(target, silent, purgeBrokerData);
        }

        if (silent)
        {
            try
            {
                if (installBroker && !IsAdministrator())
                {
                    throw new Exception("静默安装或升级独立低权限密钥托管服务（/INSTALLBROKER）需要以管理员权限运行安装程序。");
                }
                Install(target, !noShortcut, !noShortcut, false, null, !noShortcut, installBroker);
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
                Console.Error.WriteLine(ex.Message);
                return 1;
            }
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new InstallForm(string.IsNullOrEmpty(dirArg) ? perUserDefault : target, protectedDefault, installBroker));
        return 0;
    }

    public static bool IsAdministrator()
    {
        try
        {
            using (var identity = WindowsIdentity.GetCurrent())
            {
                var principal = new WindowsPrincipal(identity);
                return principal.IsInRole(WindowsBuiltInRole.Administrator);
            }
        }
        catch
        {
            return false;
        }
    }

    public static bool ServiceExists(string serviceName)
    {
        try
        {
            ServiceController[] services = ServiceController.GetServices();
            for (int i = 0; i < services.Length; i++)
            {
                if (string.Equals(services[i].ServiceName, serviceName, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
        }
        catch { }
        return false;
    }

    static int RunUninstallFlow(string targetDir, bool silent, bool purgeBrokerData)
    {
        try
        {
            ValidateInstallation(targetDir);
            bool hasService = IsProtectedTarget(targetDir) && ServiceExists(ServiceName);
            string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            bool inProtectedDir = !string.IsNullOrEmpty(targetDir)
                && !string.IsNullOrEmpty(programFiles)
                && Path.GetFullPath(targetDir).StartsWith(Path.GetFullPath(programFiles), StringComparison.OrdinalIgnoreCase);

            if (!silent)
            {
                Application.EnableVisualStyles();
                string prompt = "确认卸载 CUST CTF 桌面程序？\n"
                    + "目标目录：" + targetDir + "\n"
                    + (hasService ? "• 将同时停止并移除独立密钥托管服务（CustCtfKeyBroker，需要管理员权限）。\n" : "")
                    + "• 不会删除您的比赛工作空间目录与题目文件。";
                if (MessageBox.Show(prompt, "CUST CTF 卸载确认", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
                {
                    return 0;
                }
                if (hasService && !purgeBrokerData)
                {
                    DialogResult clearKeys = MessageBox.Show(
                        "是否一并清除独立密钥托管服务中加密保存的第三方 API Key（%ProgramData%\\CUSTCTF\\KeyBroker）？\n选择「是」彻底清除托管凭据；选择「否」仅移除服务注册与程序文件。",
                        "CUST CTF 托管凭据清理",
                        MessageBoxButtons.YesNo,
                        MessageBoxIcon.Question);
                    purgeBrokerData = (clearKeys == DialogResult.Yes);
                }
                if ((hasService || inProtectedDir) && !IsAdministrator())
                {
                    string self = Assembly.GetExecutingAssembly().Location;
                    var argsList = new StringBuilder("/S /UNINSTALL \"/DIR=" + targetDir + "\"");
                    if (purgeBrokerData) argsList.Append(" /PURGEBROKERDATA");
                    var psi = new ProcessStartInfo(self, argsList.ToString())
                    {
                        Verb = "runas",
                        UseShellExecute = true,
                    };
                    using (var proc = Process.Start(psi))
                    {
                        if (proc != null) proc.WaitForExit();
                        return proc != null ? proc.ExitCode : 0;
                    }
                }
            }
            else if ((hasService || inProtectedDir) && !IsAdministrator())
            {
                throw new Exception("卸载受保护目录或移除 CustCtfKeyBroker 服务需要管理员权限。");
            }

            Uninstall(targetDir, purgeBrokerData);
            if (!silent)
            {
                MessageBox.Show("CUST CTF 已完成卸载。", "CUST CTF 卸载程序", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
            return 0;
        }
        catch (Exception ex)
        {
            if (!silent)
            {
                MessageBox.Show(ex.Message, "CUST CTF 卸载失败", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            else
            {
                Console.Error.WriteLine(ex.Message);
            }
            return 1;
        }
    }

    public static void Uninstall(string targetDir, bool purgeBrokerData)
    {
        EnsureNotRunning(Path.Combine(targetDir, ExeName));
        EnsureNotRunning(Path.Combine(targetDir, LegacyExeName));

        ValidateInstallation(targetDir);
        if (IsProtectedTarget(targetDir))
        {
            CheckServiceOwner(targetDir);
            if (ServiceExists(ServiceName)) StopAndDeleteBrokerService();
            if (purgeBrokerData)
            {
                string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), FolderName);
                string store = Path.Combine(root, "KeyBroker");
                RejectLinks(root);
                if (Directory.Exists(store))
                {
                    foreach (string item in new string[] { "broker-config.json", "master.key.dpapi", "credentials.v1.json", "quota.v1.json", "audit.jsonl" })
                        File.Delete(Path.Combine(store, item));
                    RemoveEmpty(store);
                    RemoveEmpty(root);
                }
            }
        }

        // Treat only entries from the embedded payload as installed files, never enumerate
        // an installation directory for deletion. Extra files belong to the user.
        using (Stream payload = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var zip = new ZipArchive(payload, ZipArchiveMode.Read))
        {
            string root = Path.GetFullPath(targetDir).TrimEnd('\\') + "\\";
            var dirs = new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                string file = Path.GetFullPath(Path.Combine(root, entry.FullName));
                if (!file.StartsWith(root, StringComparison.OrdinalIgnoreCase) || entry.Name.Length == 0) continue;
                File.Delete(file);
                string dir = Path.GetDirectoryName(file);
                while (dir != null && dir.Length >= root.Length && dirs.Add(dir))
                    dir = Path.GetDirectoryName(dir);
            }
            var sorted = new System.Collections.Generic.List<string>(dirs);
            sorted.Sort(delegate(string a, string b) { return b.Length.CompareTo(a.Length); });
            foreach (string d in sorted) RemoveEmpty(d);
        }
        string uninstaller = Path.Combine(targetDir, UninstallerExeName);
        if (!string.Equals(uninstaller, Assembly.GetExecutingAssembly().Location, StringComparison.OrdinalIgnoreCase))
            File.Delete(uninstaller);
        RemoveEmpty(targetDir);
    }

    static void RemoveEmpty(string dir)
    {
        if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length == 0)
            Directory.Delete(dir, false);
    }

    static bool IsProtectedTarget(string target)
    {
        return string.Equals(Path.GetFullPath(target).TrimEnd('\\'),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), FolderName),
            StringComparison.OrdinalIgnoreCase);
    }

    static void RejectLinks(string dir)
    {
        if (!Directory.Exists(dir)) return;
        if ((File.GetAttributes(dir) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("拒绝在重解析点执行安装或清理。");
        foreach (string path in Directory.GetFileSystemEntries(dir))
        {
            FileAttributes attr = File.GetAttributes(path);
            if ((attr & FileAttributes.ReparsePoint) != 0)
                throw new IOException("检测到链接，已停止文件操作。");
            if ((attr & FileAttributes.Directory) != 0) RejectLinks(path);
        }
    }

    static void ValidateInstallation(string dir)
    {
        if (!File.Exists(Path.Combine(dir, ExeName)) || !File.Exists(Path.Combine(dir, UninstallerExeName))
            || !File.Exists(Path.Combine(dir, "resources", "app", "host", "server.mjs")))
            throw new IOException("目录不是本应用的安装目录，已停止卸载。");
        RejectLinks(dir);
    }

    static void CheckServiceOwner(string target)
    {
        if (!ServiceExists(ServiceName)) return;
        string key = @"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services\" + ServiceName;
        string expected = "\"" + Path.Combine(target, BrokerExeName) + "\" --service";
        string actual = Convert.ToString(Microsoft.Win32.Registry.GetValue(key, "ImagePath", ""));
        if (!string.Equals(expected, actual, StringComparison.OrdinalIgnoreCase))
            throw new IOException("已注册的服务属于其他安装，已停止操作。");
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

    static void AssertProtectedTargetEligible(string targetDir)
    {
        if (!IsProtectedTarget(targetDir)) throw new IOException("托管版必须使用默认的 Program Files 安装目录。");
        CheckServiceOwner(targetDir);
        if (Directory.Exists(targetDir) && Directory.GetFileSystemEntries(targetDir).Length != 0)
            ValidateInstallation(targetDir);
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
            throw new Exception("检测到 CUST CTF 正在运行，请先完全退出程序后再继续操作。\n不会删除或修改任何已有文件。");
        }
    }

    public static void Install(
        string targetDir,
        bool desktopShortcut,
        bool startMenuShortcut,
        bool launch,
        Action<string, int> progress,
        bool createShortcuts,
        bool installBroker)
    {
        string zipPath = Path.Combine(Path.GetTempPath(), "cust-ctf-payload-" + Guid.NewGuid().ToString("N") + ".zip");
        string staging = Path.Combine(Path.GetTempPath(), "cust-ctf-stage-" + Guid.NewGuid().ToString("N"));
        try
        {
            if (installBroker)
            {
                if (!IsAdministrator())
                {
                    throw new Exception("配置独立低权限密钥托管服务需要管理员权限。");
                }
                AssertProtectedTargetEligible(targetDir);
            }

            if (!installBroker && IsProtectedTarget(targetDir) && ServiceExists(ServiceName))
                throw new IOException("已启用独立托管，请选择托管版升级。");
            RejectLinks(targetDir);
            EnsureNotRunning(Path.Combine(targetDir, ExeName));
            EnsureNotRunning(Path.Combine(targetDir, LegacyExeName));

            if (installBroker && ServiceExists(ServiceName))
            {
                if (progress != null) progress("正在停止旧版密钥托管服务以准备升级...", 5);
                StopServiceIfRunning(ServiceName);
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
                        int percent = total > 0 ? (int)(done * 54 / total) : 54;
                        if (percent != lastPercent)
                        {
                            lastPercent = percent;
                            if (progress != null) progress("正在校验并准备安装载荷...", percent);
                        }
                    }
                }
            }

            if (progress != null) progress("正在解压桌面运行环境与解题工具组件...", -1);
            Directory.CreateDirectory(staging);
            ZipFile.ExtractToDirectory(zipPath, staging);

            if (progress != null) progress("正在写入目标目录：" + targetDir, 78);
            Directory.CreateDirectory(targetDir);
            // IMPORTANT: never Directory.Delete the target directory. Only overwrite files belonging to this app.
            CopyDirectory(staging, targetDir);

            try
            {
                string selfExe = Assembly.GetExecutingAssembly().Location;
                if (!string.IsNullOrEmpty(selfExe) && File.Exists(selfExe))
                {
                    string uninstallerDest = Path.Combine(targetDir, UninstallerExeName);
                    if (!string.Equals(Path.GetFullPath(selfExe), Path.GetFullPath(uninstallerDest), StringComparison.OrdinalIgnoreCase))
                    {
                        File.Copy(selfExe, uninstallerDest, true);
                    }
                }
            }
            catch (IOException ex) { throw new IOException("无法写入卸载程序。", ex); }

            try { Directory.Delete(staging, true); } catch { }

            string exe = Path.Combine(targetDir, ExeName);
            if (!File.Exists(exe)) throw new Exception("安装完成但未找到主程序 " + ExeName);

            if (installBroker)
            {
                if (progress != null) progress("正在锁定安装目录权限并配置独立低权限密钥托管服务...", 88);
                ProvisionBrokerService(targetDir);
            }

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
            // Security rule: never auto-launch CUSTCTF.exe when running elevated as Administrator.
            if (launch && !IsAdministrator())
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

    static void ProvisionBrokerService(string targetDir)
    {
        string brokerExe = Path.Combine(targetDir, BrokerExeName);
        string clientExe = Path.Combine(targetDir, ExeName);
        if (!File.Exists(brokerExe))
        {
            throw new Exception("安装载荷缺少服务程序 " + BrokerExeName);
        }

        // 1. Lock install directory ACL: SYSTEM & Administrators FullControl; Users ReadAndExecute ONLY.
        HardenInstallDirectoryAcl(targetDir);

        // 2. Register or update CustCtfKeyBroker under dedicated virtual service account NT SERVICE\CustCtfKeyBroker.
        string binArg = "\"" + brokerExe + "\" --service";
        if (!ServiceExists(ServiceName))
        {
            RunSc("create " + ServiceName + " binPath= \"" + binArg.Replace("\"", "\\\"") + "\" start= auto DisplayName= \"CUST CTF Credential Broker\"", true);
        }
        else
        {
            StopServiceIfRunning(ServiceName);
            RunSc("config " + ServiceName + " binPath= \"" + binArg.Replace("\"", "\\\"") + "\" start= auto DisplayName= \"CUST CTF Credential Broker\"", true);
        }
        // Enable unrestricted per-service SID (S-1-5-80-...) BEFORE resolving NT SERVICE\CustCtfKeyBroker and applying store ACLs.
        RunSc("sidtype " + ServiceName + " unrestricted", true);
        RunSc("config " + ServiceName + " obj= \"" + ServiceAccountName + "\"", true);
        RunSc("privs " + ServiceName + " SeChangeNotifyPrivilege", true);
        RunSc("description " + ServiceName + " \"CUST CTF isolated low-privilege API key broker and HTTPS model proxy.\"", false);

        var serviceAcct = new NTAccount(ServiceAccountName);
        var serviceSid = (SecurityIdentifier)serviceAcct.Translate(typeof(SecurityIdentifier));

        // 3. Create & lock %ProgramData%\CUSTCTF\KeyBroker (exclusive to SYSTEM, Administrators, and NT SERVICE\CustCtfKeyBroker).
        string programDataRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "CUSTCTF");
        string storeDir = Path.Combine(programDataRoot, "KeyBroker");
        if (Directory.Exists(programDataRoot))
        {
            var owner = Directory.GetAccessControl(programDataRoot).GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
            if (owner == null || !(owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid) || owner.IsWellKnown(WellKnownSidType.LocalSystemSid)))
                throw new IOException("凭据根目录所有者不可信。");
            RejectLinks(programDataRoot);
        }
        else
        {
            var rootSecurity = new DirectorySecurity();
            rootSecurity.SetAccessRuleProtection(true, false);
            var admins = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
            rootSecurity.SetOwner(admins);
            foreach (SecurityIdentifier sid in new SecurityIdentifier[] { admins, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null) })
                rootSecurity.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            rootSecurity.AddAccessRule(new FileSystemAccessRule(serviceSid, FileSystemRights.ReadAndExecute, AccessControlType.Allow));
            Directory.CreateDirectory(programDataRoot, rootSecurity);
        }
        Directory.CreateDirectory(storeDir);
        HardenBrokerStoreAcl(storeDir, serviceSid);

        // 4. Write admin-protected broker-config.json pinning the verified client & bridge SHA-256 hashes.
        string bridgeSha = ComputeSha256(brokerExe);
        string clientSha = ComputeSha256(clientExe);
        string configJson = "{\n"
            + "  \"allowedBridgeExe\": \"" + EscapeJson(brokerExe) + "\",\n"
            + "  \"allowedBridgeSha256\": \"" + bridgeSha + "\",\n"
            + "  \"allowedClientExe\": \"" + EscapeJson(clientExe) + "\",\n"
            + "  \"allowedClientSha256\": \"" + clientSha + "\",\n"
            + "  \"allowLoopbackHttp\": false\n"
            + "}\n";
        File.WriteAllText(Path.Combine(storeDir, "broker-config.json"), configJson, new UTF8Encoding(false));

        // 5. Start the service and verify it reaches Running state.
        RunSc("start " + ServiceName, true);
        using (var sc = new ServiceController(ServiceName))
        {
            sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(15));
        }
    }

    static void HardenInstallDirectoryAcl(string installDir)
    {
        var systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var adminsSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        var usersSid = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);
        const InheritanceFlags InheritAll = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;

        var ds = new DirectorySecurity();
        ds.SetAccessRuleProtection(true, false);
        ds.AddAccessRule(new FileSystemAccessRule(systemSid, FileSystemRights.FullControl, InheritAll, PropagationFlags.None, AccessControlType.Allow));
        ds.AddAccessRule(new FileSystemAccessRule(adminsSid, FileSystemRights.FullControl, InheritAll, PropagationFlags.None, AccessControlType.Allow));
        ds.AddAccessRule(new FileSystemAccessRule(usersSid, FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize, InheritAll, PropagationFlags.None, AccessControlType.Allow));
        Directory.SetAccessControl(installDir, ds);
        ResetChildAclInheritanceRecursive(installDir);
    }

    static void ResetChildAclInheritanceRecursive(string rootDir)
    {
        foreach (string file in Directory.GetFiles(rootDir))
        {
            var fs = File.GetAccessControl(file, AccessControlSections.Access);
            if (fs.AreAccessRulesProtected)
            {
                fs.SetAccessRuleProtection(false, false);
            }
            AuthorizationRuleCollection explicitRules = fs.GetAccessRules(true, false, typeof(SecurityIdentifier));
            foreach (FileSystemAccessRule rule in explicitRules)
            {
                fs.RemoveAccessRuleSpecific(rule);
            }
            File.SetAccessControl(file, fs);
        }
        foreach (string sub in Directory.GetDirectories(rootDir))
        {
            var subSec = Directory.GetAccessControl(sub, AccessControlSections.Access);
            if (subSec.AreAccessRulesProtected)
            {
                subSec.SetAccessRuleProtection(false, false);
            }
            AuthorizationRuleCollection explicitRules = subSec.GetAccessRules(true, false, typeof(SecurityIdentifier));
            foreach (FileSystemAccessRule rule in explicitRules)
            {
                subSec.RemoveAccessRuleSpecific(rule);
            }
            Directory.SetAccessControl(sub, subSec);
            ResetChildAclInheritanceRecursive(sub);
        }
    }

    static void HardenBrokerStoreAcl(string storeDir, SecurityIdentifier serviceSid)
    {
        var systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
        var adminsSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
        const InheritanceFlags InheritAll = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;

        var ds = new DirectorySecurity();
        ds.SetAccessRuleProtection(true, false);
        ds.AddAccessRule(new FileSystemAccessRule(systemSid, FileSystemRights.FullControl, InheritAll, PropagationFlags.None, AccessControlType.Allow));
        ds.AddAccessRule(new FileSystemAccessRule(adminsSid, FileSystemRights.FullControl, InheritAll, PropagationFlags.None, AccessControlType.Allow));
        ds.AddAccessRule(new FileSystemAccessRule(serviceSid, FileSystemRights.FullControl, InheritAll, PropagationFlags.None, AccessControlType.Allow));
        Directory.SetAccessControl(storeDir, ds);
        ResetChildAclInheritanceRecursive(storeDir);
    }

    static void StopServiceIfRunning(string serviceName)
    {
        try
        {
            using (var sc = new ServiceController(serviceName))
            {
                if (sc.Status != ServiceControllerStatus.Stopped && sc.Status != ServiceControllerStatus.StopPending)
                {
                    sc.Stop();
                }
                sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(15));
            }
            Thread.Sleep(400);
        }
        catch { }
    }

    static void StopAndDeleteBrokerService()
    {
        StopServiceIfRunning(ServiceName);
        RunSc("delete " + ServiceName, true);
    }

    static void RunSc(string arguments, bool throwOnError)
    {
        var psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe"), arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        using (var proc = Process.Start(psi))
        {
            string stdout = proc.StandardOutput.ReadToEnd();
            string stderr = proc.StandardError.ReadToEnd();
            proc.WaitForExit(20000);
            if (throwOnError && proc.ExitCode != 0)
            {
                throw new Exception("系统服务配置命令失败（sc.exe " + arguments + "，退出码 " + proc.ExitCode + "）：\n" + stdout + "\n" + stderr);
            }
        }
    }

    static string ComputeSha256(string filePath)
    {
        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (var sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(stream);
            var sb = new StringBuilder(hash.Length * 2);
            for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2"));
            return sb.ToString();
        }
    }

    static string EscapeJson(string s)
    {
        return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"");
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

            string[] tags = new string[] { "本机授权执行", "27 项专精工具", "可选独立密钥服务" };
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
    readonly System.Windows.Forms.Timer pulseTimer;

    public ModernProgressBar()
    {
        DoubleBuffered = true;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
        Height = 10;
        pulseTimer = new System.Windows.Forms.Timer { Interval = 45 };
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
    readonly string perUserDir;
    readonly string protectedDir;
    readonly TextBox pathBox;
    readonly Button browseButton;
    readonly Button installButton;
    readonly Button closeButton;
    readonly CheckBox desktopCheck;
    readonly CheckBox startMenuCheck;
    readonly CheckBox launchCheck;
    readonly CheckBox brokerCheck;
    readonly Label footerNote;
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

    public InstallForm(string defaultPerUserDir, string defaultProtectedDir, bool initialBrokerChecked)
    {
        perUserDir = defaultPerUserDir;
        protectedDir = defaultProtectedDir;

        DoubleBuffered = true;
        AutoScaleMode = AutoScaleMode.None;
        Text = "CUST CTF 安装程序";
        ClientSize = new Size(640, 480);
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
            Left = 24, Top = 132, Width = 592, Height = 202,
        };

        var pathTitle = new Label
        {
            Text = "安装目录",
            Left = 18, Top = 14, Width = 140, Height = 20,
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold),
            ForeColor = Color.FromArgb(226, 232, 240),
            BackColor = Color.Transparent,
        };

        var inputWrap = new Panel
        {
            Left = 18, Top = 38, Width = 460, Height = 32,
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
            Text = initialBrokerChecked ? protectedDir : perUserDir,
            BorderStyle = BorderStyle.None,
            BackColor = Color.FromArgb(14, 19, 27),
            ForeColor = Color.FromArgb(241, 245, 249),
            Font = new Font("Consolas", 9.8f, FontStyle.Regular),
        };
        inputWrap.Controls.Add(pathBox);

        browseButton = new Button
        {
            Left = 486, Top = 38, Width = 88, Height = 32,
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
            Left = 18, Top = 77, Width = 556, Height = 20,
            Text = "安全保护：若选择非空文件夹，会自动安装到其下 CUSTCTF 子目录，绝不删除或覆盖其他文件。",
            Font = new Font("Microsoft YaHei UI", 8.4f, FontStyle.Regular),
            ForeColor = Color.FromArgb(128, 142, 163),
            BackColor = Color.Transparent,
        };

        var divider = new Panel
        {
            Left = 18, Top = 104, Width = 556, Height = 1,
            BackColor = Color.FromArgb(34, 45, 62),
        };

        desktopCheck = new CheckBox
        {
            Left = 18, Top = 116, Width = 172, Height = 26,
            Text = "创建桌面快捷方式",
            Checked = true,
            ForeColor = Color.FromArgb(215, 224, 236),
            BackColor = Color.Transparent,
            Cursor = Cursors.Hand,
        };
        startMenuCheck = new CheckBox
        {
            Left = 198, Top = 116, Width = 166, Height = 26,
            Text = "添加到开始菜单",
            Checked = true,
            ForeColor = Color.FromArgb(215, 224, 236),
            BackColor = Color.Transparent,
            Cursor = Cursors.Hand,
        };
        launchCheck = new CheckBox
        {
            Left = 372, Top = 116, Width = 206, Height = 26,
            Text = "安装完成后启动 CUST CTF",
            Checked = !InstallerProgram.IsAdministrator(),
            Enabled = !InstallerProgram.IsAdministrator(),
            ForeColor = Color.FromArgb(215, 224, 236),
            BackColor = Color.Transparent,
            Cursor = Cursors.Hand,
        };

        brokerCheck = new CheckBox
        {
            Left = 18, Top = 152, Width = 556, Height = 28,
            Text = "启用独立低权限密钥托管服务（API Key 重启免重输且兼容本机执行 · 需管理员权限）",
            Checked = initialBrokerChecked,
            ForeColor = Color.FromArgb(148, 204, 255),
            BackColor = Color.Transparent,
            Cursor = Cursors.Hand,
        };
        brokerCheck.CheckedChanged += OnBrokerCheckedChanged;

        card.Controls.AddRange(new Control[] {
            pathTitle, inputWrap, browseButton, hint, divider, desktopCheck, startMenuCheck, launchCheck, brokerCheck,
        });

        statusLabel = new Label
        {
            Left = 24, Top = 350, Width = 490, Height = 22,
            Text = "准备就绪，点击「立即安装」开始部署 CUST CTF。",
            ForeColor = Color.FromArgb(160, 174, 194),
        };
        percentLabel = new Label
        {
            Left = 520, Top = 350, Width = 96, Height = 22,
            Text = "待安装",
            TextAlign = ContentAlignment.TopRight,
            Font = new Font("Consolas", 9.5f, FontStyle.Bold),
            ForeColor = Color.FromArgb(96, 174, 255),
        };
        bar = new ModernProgressBar
        {
            Left = 24, Top = 378, Width = 592, Height = 10,
        };

        var footer = new Panel
        {
            Left = 0, Top = 418, Width = 640, Height = 62,
            BackColor = Color.FromArgb(17, 22, 30),
        };
        footer.Paint += delegate(object s, PaintEventArgs pe)
        {
            using (var pen = new Pen(Color.FromArgb(32, 42, 58), 1f))
            {
                pe.Graphics.DrawLine(pen, 0, 0, footer.Width, 0);
            }
        };

        footerNote = new Label
        {
            Left = 24, Top = 21, Width = 330, Height = 22,
            Text = initialBrokerChecked
                ? "需管理员权限（UAC）保护安装目录与服务账户"
                : "默认普通用户安装（无需管理员权限） · 数据独立存储",
            Font = new Font("Microsoft YaHei UI", 8.4f, FontStyle.Regular),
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

    void OnBrokerCheckedChanged(object sender, EventArgs e)
    {
        if (brokerCheck.Checked)
        {
            if (string.Equals(pathBox.Text.Trim(), perUserDir, StringComparison.OrdinalIgnoreCase))
            {
                pathBox.Text = protectedDir;
            }
            footerNote.Text = "需管理员权限（UAC）保护安装目录与服务账户";
            launchCheck.Checked = false;
            launchCheck.Enabled = false;
        }
        else
        {
            if (string.Equals(pathBox.Text.Trim(), protectedDir, StringComparison.OrdinalIgnoreCase))
            {
                pathBox.Text = perUserDir;
            }
            footerNote.Text = "默认普通用户安装（无需管理员权限） · 数据独立存储";
            if (!InstallerProgram.IsAdministrator())
            {
                launchCheck.Enabled = true;
                launchCheck.Checked = true;
            }
        }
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
        brokerCheck.Enabled = enabled;
        launchCheck.Enabled = enabled && !brokerCheck.Checked && !InstallerProgram.IsAdministrator();
    }

    async void OnInstall(object sender, EventArgs e)
    {
        if (finished)
        {
            if (!InstallerProgram.IsAdministrator())
            {
                string exe = Path.Combine(installedTarget, InstallerProgram.ExeName);
                if (File.Exists(exe)) InstallerProgram.LaunchApp(exe, installedTarget);
            }
            Close();
            return;
        }

        string requested = pathBox.Text.Trim();
        if (string.IsNullOrEmpty(requested))
        {
            MessageBox.Show(this, "请填写有效的安装目录。", "CUST CTF 安装程序");
            return;
        }

        bool wantBroker = brokerCheck.Checked;
        string target = wantBroker
            ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), InstallerProgram.FolderName)
            : InstallerProgram.ResolveInstallDir(requested);
        pathBox.Text = target;

        if (wantBroker && !InstallerProgram.IsAdministrator())
        {
            DialogResult confirmElevate = MessageBox.Show(
                this,
                "启用独立低权限密钥托管服务需要 Windows 管理员权限（UAC）：\n\n"
                + "1. 将程序部署至受管理员保护的只读目录（" + target + "），防止同用户进程篡改客户端与服务程序；\n"
                + "2. 注册并启动低权限虚拟服务账户 NT SERVICE\\CustCtfKeyBroker；\n"
                + "3. 创建专属加密凭据目录 %ProgramData%\\CUSTCTF\\KeyBroker 并锁定访问控制列表（ACL）。\n\n"
                + "若不授权管理员权限，也可取消勾选该项以普通用户模式安装（仍支持「仅本次使用」临时密钥）。\n是否现在申请管理员权限继续安装？",
                "CUST CTF 权限说明",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Information);
            if (confirmElevate != DialogResult.Yes) return;

            try
            {
                string selfExe = Assembly.GetExecutingAssembly().Location;
                var args = new StringBuilder("/INSTALLBROKER \"/DIR=" + target + "\"");
                if (!desktopCheck.Checked && !startMenuCheck.Checked) args.Append(" /NOSHORTCUT");
                var psi = new ProcessStartInfo(selfExe, args.ToString())
                {
                    Verb = "runas",
                    UseShellExecute = true,
                };
                Process.Start(psi);
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "未获得管理员权限，已取消安装独立密钥服务：\n" + ex.Message, "CUST CTF 安装提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            return;
        }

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
            bool autoLaunch = launchCheck.Checked && !wantBroker && !InstallerProgram.IsAdministrator();
            await Task.Run(delegate
            {
                InstallerProgram.Install(
                    target,
                    makeDesktop,
                    makeStartMenu,
                    autoLaunch,
                    progress,
                    makeDesktop || makeStartMenu,
                    wantBroker);
            });

            installedTarget = target;
            finished = true;
            bar.SetState(100, true);
            percentLabel.ForeColor = Color.FromArgb(63, 210, 152);
            percentLabel.Text = "100%";
            statusLabel.ForeColor = Color.FromArgb(63, 210, 152);

            if (autoLaunch)
            {
                statusLabel.Text = "安装完成，正在启动 CUST CTF…";
                await Task.Delay(550);
                Close();
                return;
            }

            if (InstallerProgram.IsAdministrator())
            {
                statusLabel.Text = "安装与独立密钥服务就绪 · 请从桌面或开始菜单以普通用户启动 CUST CTF";
                closeButton.Text = "完成";
                closeButton.Enabled = true;
                installButton.Text = "完成并退出";
                installButton.BackColor = Color.FromArgb(18, 138, 96);
                installButton.FlatAppearance.MouseOverBackColor = Color.FromArgb(24, 158, 110);
                installButton.Enabled = true;
            }
            else
            {
                statusLabel.Text = "安装完成 · 目录：" + target;
                closeButton.Text = "完成";
                closeButton.Enabled = true;
                installButton.Text = "立即启动 CUST CTF";
                installButton.BackColor = Color.FromArgb(18, 138, 96);
                installButton.FlatAppearance.MouseOverBackColor = Color.FromArgb(24, 158, 110);
                installButton.Enabled = true;
            }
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
